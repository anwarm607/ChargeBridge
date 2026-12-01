import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { type CitrineClient, UncertainOutcomeError, UpstreamRejectedError, type Snapshot } from './citrineos.js';
import type { Config } from './config.js';
import { computeFreshness, deriveState, normalizeMeter, summarize, type Derived } from './normalize.js';
import type {
  AppEvent,
  ChargerSummary,
  CommandPhase,
  CommandView,
  DuplicateInfo,
  MeterReading,
  SessionView,
  TransactionSummary,
  Warning,
  WsMessage,
} from './types.js';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface Pending extends CommandView {
  deadlineMs: number;
  orphansAtStart: string[]; // orphaned CSMS transactions present when the command was issued (context for failures)
}

interface Observation {
  at: number;
  snapshot: Snapshot;
  derived: Derived;
  summaries: TransactionSummary[];
  events: Map<string, AppEvent>; // all normalized events in the snapshot, by identity key
  duplicates: Map<string, DuplicateInfo>; // by transactionId
}

const IDEMPOTENCY_TTL_MS = 10 * 60_000;

export class ChargingService extends EventEmitter {
  private obs: Observation | null = null;
  private upstreamError: string | null = null;
  private lastPollOk: number | null = null;
  private pending: Pending | null = null;
  private lastCommand: CommandView | null = null;
  private commandLock: Promise<unknown> = Promise.resolve(); // serializes start/stop per charger (single charger in this POC)
  private idem = new Map<string, { expires: number; status: number; body: unknown }>(); // in-memory only
  private seq = 0;
  private lastRemoteStartId = 0;
  private timer: NodeJS.Timeout | null = null;
  private seenEventKeys = new Set<string>();
  private seenWarnings = new Set<string>();
  private lastSig = { charger: '', session: '', command: '' };
  private primed = false;
  wsClients = 0;

  constructor(
    private readonly cfg: Config,
    readonly citrine: CitrineClient,
  ) {
    super();
  }

  // ------------------------------------------------------------- polling ---
  /** One shared poll loop for all clients (never one per WebSocket). */
  start(): void {
    const loop = async () => {
      await this.refresh().catch(() => undefined);
      this.timer = setTimeout(
        loop,
        this.pending ? Math.min(1000, this.cfg.POLL_INTERVAL_MS) : this.cfg.POLL_INTERVAL_MS,
      );
    };
    void loop();
  }
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  async refresh(): Promise<void> {
    try {
      const snapshot = await this.citrine.snapshot(10);
      this.upstreamError = null;
      this.lastPollOk = Date.now();
      this.ingest(snapshot);
    } catch (err) {
      this.upstreamError = (err as Error).message;
      this.emitChanges();
    }
  }

  private ingest(snapshot: Snapshot): void {
    const now = Date.now();
    const chargerId = this.cfg.STATION_ID;
    const events = new Map<string, AppEvent>();
    const duplicates = new Map<string, DuplicateInfo>();
    const summaries: TransactionSummary[] = [];
    for (const tx of snapshot.transactions) {
      const s = summarize(chargerId, tx, snapshot.statusHistory, now);
      summaries.push(s.summary);
      duplicates.set(tx.transactionId, s.duplicates);
      for (const e of s.events) events.set(e.key, e);
    }
    this.reconcile(snapshot, summaries, now);
    const freshness = computeFreshness(snapshot.station, now, this.cfg.STALE_AFTER_S);
    const derived = deriveState({
      freshness,
      connector: snapshot.connector,
      summaries,
      pending:
        this.pending && ['sending', 'awaiting_evidence', 'uncertain'].includes(this.pending.phase)
          ? {
              kind: this.pending.kind,
              remoteStartId: this.pending.remoteStartId,
              transactionId: this.pending.transactionId,
            }
          : null,
    });
    this.obs = { at: now, snapshot, derived, summaries, events, duplicates };
    this.emitChanges();
  }

  // --------------------------------------------- command evidence reconcile ---
  private reconcile(snapshot: Snapshot, summaries: TransactionSummary[], now: number): void {
    const p = this.pending;
    if (!p || !['awaiting_evidence', 'uncertain'].includes(p.phase)) return;
    if (p.kind === 'start') {
      const tx = summaries.find((s) => s.remoteStartId === p.remoteStartId);
      if (tx) {
        p.transactionId = tx.transactionId; // verified correlation: CitrineOS recorded OUR remoteStartId on this transaction
        if (tx.assessment === 'ended' && !tx.everCharged) {
          return this.settle(
            'failed',
            `transaction ${tx.transactionId} started but ended without charging (stoppedReason=${tx.stoppedReason ?? 'n/a'}); the CSMS may have refused authorization${p.orphansAtStart.length ? ` (an orphaned transaction for the same token was still active in CitrineOS: ${p.orphansAtStart.join(', ')}; CitrineOS answers ConcurrentTx in that case)` : ' (e.g. concurrent transaction)'}`,
          );
        }
        if (tx.chargingState === 'Charging' || tx.everCharged) {
          return this.settle(
            'confirmed',
            tx.assessment === 'ended'
              ? 'charging was observed and the transaction has already ended'
              : 'Charging observed',
          );
        }
      }
    } else if (p.transactionId) {
      const tx = summaries.find((s) => s.transactionId === p.transactionId);
      if (tx && tx.assessment === 'ended') return this.settle('confirmed', 'transaction ended');
    }
    if (now > p.deadlineMs) {
      const stateNow = snapshot.connector?.status ?? 'unknown';
      this.settle(
        'unconfirmed',
        `no ${p.kind === 'start' ? 'Charging' : 'end'} evidence within the deadline (connector ${stateNow}); outcome unknown, state reconciled from observations`,
      );
    }
  }

  private settle(phase: CommandPhase, detail: string): void {
    if (!this.pending) return;
    this.pending.phase = phase;
    this.pending.detail = detail;
    this.lastCommand = this.view(this.pending);
    this.pending = null;
  }

  private view(p: Pending): CommandView {
    const { deadlineMs: _d, orphansAtStart: _o, ...rest } = p;
    return { ...rest };
  }

  // ------------------------------------------------------------ read API ---
  private requireObs(): Observation {
    if (!this.obs) {
      throw new AppError(
        503,
        'upstream_unavailable',
        `CitrineOS data not available yet${this.upstreamError ? `: ${this.upstreamError}` : ''}`,
      );
    }
    return this.obs;
  }

  assertCharger(chargerId: string): void {
    if (chargerId !== this.cfg.STATION_ID) throw new AppError(404, 'charger_not_found', `Unknown charger ${chargerId}`);
  }

  chargerSummary(): ChargerSummary {
    const o = this.obs;
    const st = o?.snapshot.station ?? null;
    const freshness = computeFreshness(st, Date.now(), this.cfg.STALE_AFTER_S);
    return {
      chargerId: this.cfg.STATION_ID,
      evseId: this.cfg.EVSE_ID,
      name: [st?.chargePointVendor, st?.chargePointModel].filter(Boolean).join(' ') || this.cfg.STATION_ID,
      vendor: st?.chargePointVendor ?? null,
      model: st?.chargePointModel ?? null,
      protocol: st?.protocol ?? null,
      state: this.upstreamError || !o ? 'unknown' : o.derived.state,
      connector: {
        status: o?.snapshot.connector?.status ?? null,
        observedAt: o?.snapshot.connector?.timestamp ? new Date(o.snapshot.connector.timestamp).toISOString() : null,
      },
      freshness,
      observedAt: this.lastPollOk ? new Date(this.lastPollOk).toISOString() : null,
      upstreamReachable: this.upstreamError === null && this.obs !== null,
    };
  }

  async sessionView(): Promise<SessionView> {
    const o = this.obs;
    const now = Date.now();
    const freshness = computeFreshness(o?.snapshot.station ?? null, now, this.cfg.STALE_AFTER_S);
    const warnings: Warning[] = [...(o?.derived.warnings ?? [])];
    let state = o?.derived.state ?? 'unknown';
    let reason = o?.derived.reason ?? 'no observation yet';
    if (this.upstreamError) {
      state = 'unknown';
      reason = `CitrineOS data layer unreachable: ${this.upstreamError}`;
      warnings.push({ code: 'upstream_unreachable', message: reason });
    }
    const live = o?.derived.live ?? null;
    let latestMeter: MeterReading | null = null;
    if (live && !this.upstreamError) {
      try {
        const readings = normalizeMeter(await this.citrine.meterValues(live.transactionId));
        latestMeter = [...readings].reverse().find((r) => r.energyWh !== null) ?? null;
      } catch {
        /* meter is best-effort */
      }
    }
    return {
      chargerId: this.cfg.STATION_ID,
      evseId: this.cfg.EVSE_ID,
      state,
      stateReason: reason,
      lastKnownState: o?.derived.observed ?? null,
      observedAt: this.lastPollOk ? new Date(this.lastPollOk).toISOString() : null,
      freshness,
      session: live
        ? {
            transactionId: live.transactionId,
            remoteStartId: live.remoteStartId,
            startedAt: live.startedAt,
            chargingState: live.chargingState,
            energyKwh:
              latestMeter?.energyWh !== null && latestMeter?.energyWh !== undefined
                ? latestMeter.energyWh / 1000
                : live.energyKwh,
            lastEventAt: live.lastEventAt,
            idToken: live.idToken,
            latestMeter,
          }
        : null,
      lastCompleted: o?.derived.lastCompleted ?? null,
      command: this.pending ? this.view(this.pending) : null,
      lastCommand: this.lastCommand,
      warnings,
    };
  }

  transactions(limit: number): TransactionSummary[] {
    return this.requireObs().summaries.slice(0, limit);
  }

  async transactionDetail(transactionId: string): Promise<{
    transaction: TransactionSummary;
    events: AppEvent[];
    duplicates: DuplicateInfo;
    meter: MeterReading[];
  }> {
    const o = this.requireObs();
    const tx = await this.citrine.transaction(transactionId);
    if (!tx) throw new AppError(404, 'transaction_not_found', `Unknown transaction ${transactionId}`);
    const s = summarize(this.cfg.STATION_ID, tx, o.snapshot.statusHistory);
    const meter = normalizeMeter(await this.citrine.meterValues(transactionId));
    return { transaction: s.summary, events: s.events, duplicates: s.duplicates, meter };
  }

  // -------------------------------------------------------- command API ---
  private nextRemoteStartId(): number {
    // OCPP remoteStartId is a 32-bit int. Epoch seconds are unique across restarts and monotonic here.
    this.lastRemoteStartId = Math.max(this.lastRemoteStartId + 1, Math.floor(Date.now() / 1000));
    return this.lastRemoteStartId;
  }

  /**
   * Serialize commands and apply the lightweight idempotency key. NOTE: the key store is in-memory and
   * per-process; it protects against client retries within 10 minutes of this server's life only. It is not
   * a persistent exactly-once guarantee.
   */
  private async guarded(
    key: string | undefined,
    fn: () => Promise<{ status: number; body: unknown }>,
  ): Promise<{ status: number; body: unknown; replay: boolean }> {
    const now = Date.now();
    for (const [k, v] of this.idem) if (v.expires < now) this.idem.delete(k);
    if (key) {
      const hit = this.idem.get(key);
      if (hit) return { status: hit.status, body: hit.body, replay: true };
    }
    const run = this.commandLock.then(async () => {
      if (key) {
        const hit = this.idem.get(key); // a concurrent request with the same key may have completed while we waited
        if (hit) return { status: hit.status, body: hit.body, replay: true };
      }
      const res = await fn();
      if (key && res.status < 500) this.idem.set(key, { expires: Date.now() + IDEMPOTENCY_TTL_MS, ...res });
      return { ...res, replay: false };
    });
    this.commandLock = run.catch(() => undefined);
    return run;
  }

  async startCharging(idempotencyKey?: string) {
    return this.guarded(idempotencyKey, async () => {
      await this.refresh(); // reconcile with reality before deciding
      const o = this.requireObs();
      if (this.upstreamError) throw new AppError(503, 'upstream_unavailable', this.upstreamError);
      if (this.pending) {
        const code = this.pending.phase === 'uncertain' ? 'outcome_uncertain' : 'command_in_progress';
        throw new AppError(
          409,
          code,
          `A ${this.pending.kind} command is still unresolved (${this.pending.phase}); wait for evidence or its deadline (${this.pending.deadline}).`,
          this.view(this.pending),
        );
      }
      const state = this.sessionStateNow(o);
      if (!['available', 'preparing', 'completed'].includes(state)) {
        throw new AppError(409, 'invalid_state', `Cannot start while state is "${state}": ${o.derived.reason}`, {
          state,
        });
      }
      const requestId = idempotencyKey ?? randomUUID();
      const orphans = o.summaries.filter((x) => x.assessment === 'orphaned').map((x) => x.transactionId);
      const remoteStartId = this.nextRemoteStartId();
      const p: Pending = {
        requestId,
        kind: 'start',
        phase: 'sending',
        remoteStartId,
        transactionId: null,
        sentAt: new Date().toISOString(),
        deadline: new Date(Date.now() + this.cfg.START_TIMEOUT_S * 1000).toISOString(),
        deadlineMs: Date.now() + this.cfg.START_TIMEOUT_S * 1000,
        detail: null,
        orphansAtStart: orphans,
      };
      this.pending = p;
      try {
        await this.citrine.requestStart(remoteStartId);
        p.phase = 'awaiting_evidence';
        p.detail = 'CitrineOS sent RequestStartTransaction; the charger has not been observed charging yet';
      } catch (err) {
        if (err instanceof UncertainOutcomeError) {
          p.phase = 'uncertain';
          p.detail = `${err.message}; the charger may or may not have received the command`;
        } else {
          this.settle('failed', (err as Error).message);
          this.emitChanges();
          throw new AppError(err instanceof UpstreamRejectedError ? 502 : 500, 'start_failed', (err as Error).message);
        }
      }
      this.emitChanges();
      const warnings = orphans.length
        ? [
            {
              code: 'orphaned_transaction_may_block_start',
              message: `Orphaned transaction(s) ${orphans.join(', ')} are still active in CitrineOS for this token. CitrineOS may refuse this start (ConcurrentTx); a retry after it closes the orphan can succeed.`,
            },
          ]
        : [];
      return { status: 202, body: { requestId, remoteStartId, command: this.view(p), state: 'starting', warnings } };
    });
  }

  async stopCharging(idempotencyKey?: string) {
    return this.guarded(idempotencyKey, async () => {
      await this.refresh();
      const o = this.requireObs();
      if (this.upstreamError) throw new AppError(503, 'upstream_unavailable', this.upstreamError);
      if (this.pending) {
        throw new AppError(
          409,
          this.pending.phase === 'uncertain' ? 'outcome_uncertain' : 'command_in_progress',
          `A ${this.pending.kind} command is still unresolved (${this.pending.phase}).`,
          this.view(this.pending),
        );
      }
      const live = o.derived.live;
      if (!live || o.derived.state === 'unknown') {
        throw new AppError(
          409,
          'no_live_session',
          `No live charging session to stop (state "${o.derived.state}"). Orphaned CSMS transactions are not stoppable.`,
          {
            state: o.derived.state,
            orphaned: o.summaries.filter((s) => s.assessment === 'orphaned').map((s) => s.transactionId),
          },
        );
      }
      const requestId = idempotencyKey ?? randomUUID();
      const p: Pending = {
        requestId,
        kind: 'stop',
        phase: 'sending',
        remoteStartId: null,
        transactionId: live.transactionId,
        sentAt: new Date().toISOString(),
        deadline: new Date(Date.now() + this.cfg.STOP_TIMEOUT_S * 1000).toISOString(),
        deadlineMs: Date.now() + this.cfg.STOP_TIMEOUT_S * 1000,
        detail: null,
        orphansAtStart: [],
      };
      this.pending = p;
      try {
        await this.citrine.requestStop(live.transactionId);
        p.phase = 'awaiting_evidence';
        p.detail = 'CitrineOS sent RequestStopTransaction; waiting for the transaction to end';
      } catch (err) {
        if (err instanceof UncertainOutcomeError) {
          p.phase = 'uncertain';
          p.detail = `${err.message}; the charger may or may not have received the command`;
        } else {
          this.settle('failed', (err as Error).message);
          this.emitChanges();
          throw new AppError(502, 'stop_failed', (err as Error).message);
        }
      }
      this.emitChanges();
      return {
        status: 202,
        body: { requestId, transactionId: live.transactionId, command: this.view(p), state: 'stopping' },
      };
    });
  }

  private sessionStateNow(o: Observation): string {
    return o.derived.state;
  }

  // ------------------------------------------------------- diagnostics ---
  async diagnostics() {
    const [api, data] = await Promise.all([this.citrine.apiHealth(), this.citrine.dataLayerHealth()]);
    const o = this.obs;
    const sv = await this.sessionView();
    let duplicateRows = 0;
    const conflicts: Array<{ transactionId: string; key: string }> = [];
    for (const [tx, d] of o?.duplicates ?? []) {
      duplicateRows += d.duplicateRows;
      for (const c of d.conflicts) conflicts.push({ transactionId: tx, key: c.key });
    }
    const orphaned = o?.summaries.filter((s) => s.assessment === 'orphaned') ?? [];
    return {
      time: new Date().toISOString(),
      citrineos: {
        apiReachable: api.reachable,
        apiHealth: api.status,
        apiDetail: api.detail ?? null,
        dataLayerReachable: data.reachable,
        dataLayerDetail: data.detail ?? null,
        jwtValidUntil: this.citrine.jwtExpiresAt,
        lastSuccessfulPollAt: this.lastPollOk ? new Date(this.lastPollOk).toISOString() : null,
        lastPollError: this.upstreamError,
      },
      charger: this.chargerSummary(),
      connector: o?.snapshot.connector ?? null,
      session: {
        state: sv.state,
        stateReason: sv.stateReason,
        lastKnownState: sv.lastKnownState,
        ocppTransactionId: sv.session?.transactionId ?? null,
        command: sv.command,
        lastCommand: sv.lastCommand,
      },
      history: {
        transactionsConsidered: o?.summaries.length ?? 0,
        duplicateEventRowsIgnored: duplicateRows,
        eventConflicts: conflicts,
        orphanedTransactions: orphaned.map((s) => ({ transactionId: s.transactionId, reason: s.assessmentReason })),
      },
      warnings: sv.warnings,
      realtime: {
        mode: 'polling',
        note: 'WebSocket updates are derived from a single shared poll of CitrineOS; no upstream push is used.',
        pollIntervalMs: this.cfg.POLL_INTERVAL_MS,
        wsClients: this.wsClients,
      },
      idempotency: { storedKeys: this.idem.size, persistence: 'in-memory only, lost on restart' },
    };
  }

  // ------------------------------------------------------------ push out ---
  snapshotMessage(): WsMessage {
    return this.msg('snapshot', { charger: this.chargerSummary(), session: this.cachedSessionForWs() });
  }

  private cachedSessionForWs() {
    // Synchronous, meter-free session projection for WebSocket frames.
    const o = this.obs;
    const live = o?.derived.live ?? null;
    return {
      chargerId: this.cfg.STATION_ID,
      state: this.upstreamError ? 'unknown' : (o?.derived.state ?? 'unknown'),
      stateReason: this.upstreamError
        ? `CitrineOS data layer unreachable: ${this.upstreamError}`
        : (o?.derived.reason ?? 'no observation yet'),
      transactionId: live?.transactionId ?? null,
      chargingState: live?.chargingState ?? null,
      energyKwh: live?.energyKwh ?? null,
      lastEventAt: live?.lastEventAt ?? null,
      connectivity: computeFreshness(o?.snapshot.station ?? null, Date.now(), this.cfg.STALE_AFTER_S).connectivity,
      command: this.pending ? this.view(this.pending) : null,
      lastCommand: this.lastCommand,
      warnings: o?.derived.warnings.map((w) => w.code) ?? [],
    };
  }

  private msg(type: WsMessage['type'], data: unknown): WsMessage {
    return { type, seq: ++this.seq, at: new Date().toISOString(), source: 'poll', data };
  }

  private emitChanges(): void {
    const out: WsMessage[] = [];
    const charger = this.chargerSummary();
    const chargerSig = JSON.stringify({
      s: charger.state,
      c: charger.connector,
      f: charger.freshness.connectivity,
      u: charger.upstreamReachable,
    });
    if (chargerSig !== this.lastSig.charger) {
      this.lastSig.charger = chargerSig;
      if (this.primed) out.push(this.msg('charger.updated', charger));
    }
    const session = this.cachedSessionForWs();
    const { command: _c, lastCommand: _l, ...sessionCore } = session;
    const sessionSig = JSON.stringify(sessionCore);
    if (sessionSig !== this.lastSig.session) {
      this.lastSig.session = sessionSig;
      if (this.primed) out.push(this.msg('session.updated', session));
    }
    const cmdSig = JSON.stringify([this.pending && this.view(this.pending), this.lastCommand]);
    if (cmdSig !== this.lastSig.command) {
      this.lastSig.command = cmdSig;
      if (this.primed) {
        out.push(
          this.msg('command.updated', {
            command: this.pending ? this.view(this.pending) : null,
            lastCommand: this.lastCommand,
          }),
        );
      }
    }
    if (this.obs) {
      for (const e of this.obs.events.values()) {
        if (this.seenEventKeys.has(e.key)) continue;
        this.seenEventKeys.add(e.key);
        if (this.primed) out.push(this.msg('transaction.event', e)); // never emitted twice for the same identity
      }
      for (const w of this.obs.derived.warnings) {
        const k = `${w.code}:${w.transactionId ?? ''}`;
        if (this.seenWarnings.has(k)) continue;
        this.seenWarnings.add(k);
        if (this.primed) out.push(this.msg('warning', w));
      }
      this.primed = true; // first successful observation seeds state silently (clients get a snapshot on connect)
    }
    for (const m of out) this.emit('message', m);
  }
}
