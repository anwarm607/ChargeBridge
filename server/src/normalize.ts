import type {
  AppEvent,
  Assessment,
  ConnectorRow,
  DuplicateInfo,
  EventConflict,
  EventRow,
  MeterReading,
  MeterRow,
  SessionState,
  StationRow,
  StatusRow,
  TransactionRow,
  TransactionSummary,
  Freshness,
  Connectivity,
  Warning,
} from './types.js';

const iso = (s: string | null | undefined): string | null => (s ? new Date(s).toISOString() : null);
const ms = (s: string | null | undefined): number | null => (s ? new Date(s).getTime() : null);

// ---------------------------------------------------------------- events ---

/**
 * Deduplicate events by identity `chargerId:transactionId:seqNo`.
 * Rows with the same identity and identical payload are counted as duplicates and dropped.
 * Rows with the same identity but a different payload are a conflict: the first row is kept,
 * the event is flagged `conflict`, and every variant is reported (nothing is silently discarded).
 */
export function normalizeEvents(
  chargerId: string,
  transactionId: string,
  rows: EventRow[],
): { events: AppEvent[]; duplicates: DuplicateInfo } {
  const byKey = new Map<
    string,
    { first: EventRow; variants: Map<string, { rowIds: number[]; payload: Record<string, unknown> }> }
  >();
  let duplicateRows = 0;
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    const key = `${chargerId}:${transactionId}:${row.seqNo}`;
    const payload = comparablePayload(row);
    const sig = JSON.stringify(payload);
    const entry = byKey.get(key);
    if (!entry) {
      byKey.set(key, { first: row, variants: new Map([[sig, { rowIds: [row.id], payload }]]) });
      continue;
    }
    const variant = entry.variants.get(sig);
    if (variant) {
      variant.rowIds.push(row.id);
      duplicateRows++;
    } else {
      entry.variants.set(sig, { rowIds: [row.id], payload });
    }
  }
  const conflicts: EventConflict[] = [];
  const events: AppEvent[] = [];
  for (const [key, { first, variants }] of byKey) {
    const conflict = variants.size > 1;
    if (conflict) conflicts.push({ key, variants: [...variants.values()] });
    const info = first.transactionInfo ?? {};
    events.push({
      key,
      chargerId,
      transactionId,
      seqNo: first.seqNo,
      eventType: first.eventType,
      triggerReason: first.triggerReason,
      offline: first.offline === true,
      timestamp: iso(first.timestamp)!,
      idToken: first.idTokenValue,
      chargingState: typeof info.chargingState === 'string' ? info.chargingState : null,
      stoppedReason: typeof info.stoppedReason === 'string' ? info.stoppedReason : null,
      remoteStartId: typeof info.remoteStartId === 'number' ? info.remoteStartId : null,
      conflict,
    });
  }
  events.sort((a, b) => a.seqNo - b.seqNo);
  return { events, duplicates: { duplicateRows, conflicts } };
}

function comparablePayload(r: EventRow): Record<string, unknown> {
  return {
    eventType: r.eventType,
    triggerReason: r.triggerReason,
    offline: r.offline === true,
    timestamp: iso(r.timestamp),
    idToken: r.idTokenValue,
    transactionInfo: r.transactionInfo ?? {},
  };
}

// ----------------------------------------------------------------- meter ---

/** Collapse MeterValues rows (CitrineOS stores one copy per duplicated event) into unique readings. */
export function normalizeMeter(rows: MeterRow[]): MeterReading[] {
  const byKey = new Map<string, MeterReading>();
  for (const row of rows) {
    const ts = iso(row.timestamp)!;
    const byContext = new Map<string | null, Partial<MeterReading>>();
    for (const sv of row.sampledValue) {
      if (sv.phase) continue; // totals only; per-phase values are not needed by the POC
      const ctx = sv.context ?? null;
      const r = byContext.get(ctx) ?? {};
      switch (sv.measurand) {
        case 'Energy.Active.Import.Register':
          r.energyWh = sv.unitOfMeasure?.unit === 'kWh' ? sv.value * 1000 : sv.value;
          break;
        case 'Current.Import':
          r.currentA = sv.value;
          break;
        case 'Voltage':
          r.voltageV = sv.value;
          break;
        case 'Power.Active.Import':
          r.powerW = sv.unitOfMeasure?.unit === 'kW' ? sv.value * 1000 : sv.value;
          break;
      }
      byContext.set(ctx, r);
    }
    for (const [ctx, r] of byContext) {
      const key = `${ts}|${ctx}`;
      const next: MeterReading = {
        timestamp: ts,
        context: ctx,
        energyWh: r.energyWh ?? null,
        currentA: r.currentA ?? null,
        voltageV: r.voltageV ?? null,
        powerW: r.powerW ?? null,
        conflict: false,
      };
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, next);
        continue;
      }
      // Same timestamp+context can arrive in several events (and as replayed copies) carrying different measurand
      // subsets: merge them, and flag a conflict only when two non-null values for the same measurand disagree.
      for (const f of ['energyWh', 'currentA', 'voltageV', 'powerW'] as const) {
        if (prev[f] === null) prev[f] = next[f];
        else if (next[f] !== null && next[f] !== prev[f]) prev.conflict = true;
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

// ------------------------------------------------------------- freshness ---

export function computeFreshness(station: StationRow | null, now: number, staleAfterS: number): Freshness {
  if (!station) {
    return {
      connectivity: 'unknown',
      csmsIsOnline: null,
      lastOcppMessageAt: null,
      lastOcppMessageAgeS: null,
      lastConnectedAt: null,
      staleAfterS,
      note: 'Charger not known to CitrineOS',
    };
  }
  const last = ms(station.latestOcppMessageTimestamp);
  const age = last === null ? null : Math.max(0, Math.round((now - last) / 1000));
  let connectivity: Connectivity;
  let note: string;
  if (!station.isOnline) {
    connectivity = 'offline';
    note = 'CitrineOS marks the charger offline.';
  } else if (age === null || age > staleAfterS) {
    connectivity = 'stale';
    note = `CitrineOS says online but the last OCPP message is ${age === null ? 'unknown' : `${age}s`} old.`;
  } else {
    connectivity = 'online';
    note =
      'Cloud view only: CitrineOS can take minutes to notice a dropped charger, so "online" means "recently heard from", not "reachable now".';
  }
  return {
    connectivity,
    csmsIsOnline: station.isOnline,
    lastOcppMessageAt: iso(station.latestOcppMessageTimestamp),
    lastOcppMessageAgeS: age,
    lastConnectedAt: iso(station.lastConnectedAt),
    staleAfterS,
    note,
  };
}

// ------------------------------------------------------------ assessment ---

export interface TxAssessment {
  assessment: Assessment;
  reason: string;
}

/**
 * Decide whether a CSMS-active transaction is a live session or an orphan.
 * A transaction the CSMS still flags active is an orphan if, after its last event, the charger reported
 * this EVSE as anything other than Occupied (Available, Unavailable, Faulted...) for longer than a short
 * grace period. A live session cannot coexist with such a status; the only legitimate cause is the
 * ms-wide race between the final TransactionEvent and the status change. This is the M2
 * "charger restarted during a session" case, and it stays detected even after a NEW EV plugs in
 * (connector Occupied again) because the StatusNotification history is consulted, not just the latest row.
 */
export function assessTransaction(
  tx: TransactionRow,
  events: AppEvent[],
  history: StatusRow[],
  now = Date.now(),
  graceMs = 10_000,
): TxAssessment {
  if (!tx.isActive) {
    const hasEnd = events.some((e) => e.eventType === 'Ended');
    return {
      assessment: 'ended',
      reason: hasEnd
        ? 'CSMS marks the transaction ended'
        : 'CSMS marks the transaction inactive without an Ended event (closed implicitly by CitrineOS)',
    };
  }
  const lastEvent = Math.max(ms(tx.startTime) ?? 0, ...events.map((e) => ms(e.timestamp) ?? 0));
  const contradicting = history
    .filter(
      (h) =>
        h.connectorStatus !== 'Occupied' &&
        (ms(h.timestamp) ?? 0) > lastEvent &&
        now - (ms(h.timestamp) ?? 0) > graceMs,
    )
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))[0];
  if (contradicting) {
    return {
      assessment: 'orphaned',
      reason: `CSMS flags it active, but the charger reported the connector ${contradicting.connectorStatus} at ${iso(contradicting.timestamp)}, after the last transaction event (${new Date(lastEvent).toISOString()}). No further events were received, so the session cannot still be running.`,
    };
  }
  return { assessment: 'live', reason: 'CSMS active and no later status contradicts it' };
}

export function summarize(
  chargerId: string,
  tx: TransactionRow,
  history: StatusRow[],
  now = Date.now(),
): { summary: TransactionSummary; events: AppEvent[]; duplicates: DuplicateInfo } {
  const { events, duplicates } = normalizeEvents(chargerId, tx.transactionId, tx.TransactionEvents ?? []);
  const a = assessTransaction(tx, events, history, now);
  const lastEventAt = events.length ? events[events.length - 1]!.timestamp : null;
  return {
    events,
    duplicates,
    summary: {
      transactionId: tx.transactionId,
      chargerId,
      evseId: tx.evseId,
      csmsIsActive: tx.isActive,
      assessment: a.assessment,
      assessmentReason: a.reason,
      chargingState: tx.chargingState,
      stoppedReason: tx.stoppedReason,
      startedAt: iso(tx.startTime),
      endedAt: iso(tx.endTime),
      energyKwh: tx.totalKwh === null ? null : Math.round(tx.totalKwh * 1000) / 1000,
      idToken: tx.Authorization?.idToken ?? events.find((e) => e.idToken)?.idToken ?? null,
      remoteStartId: tx.remoteStartId ?? events.find((e) => e.remoteStartId !== null)?.remoteStartId ?? null,
      lastEventAt,
      everCharged: events.some((e) => e.chargingState === 'Charging') || (tx.totalKwh ?? 0) > 0,
      eventCount: events.length,
      duplicateRows: duplicates.duplicateRows,
      hasConflicts: duplicates.conflicts.length > 0,
    },
  };
}

// ----------------------------------------------------------------- state ---

export interface DeriveInput {
  freshness: Freshness;
  connector: ConnectorRow | null;
  summaries: TransactionSummary[]; // newest first
  pending: { kind: 'start' | 'stop'; remoteStartId: number | null; transactionId: string | null } | null;
}
export interface Derived {
  state: SessionState;
  observed: SessionState; // ignoring connectivity
  reason: string;
  live: TransactionSummary | null;
  lastCompleted: TransactionSummary | null;
  warnings: Warning[];
}

export function deriveState(i: DeriveInput): Derived {
  const warnings: Warning[] = [];
  for (const s of i.summaries) {
    if (s.assessment === 'orphaned') {
      warnings.push({ code: 'orphaned_transaction', transactionId: s.transactionId, message: s.assessmentReason });
    }
    if (s.duplicateRows > 0) {
      warnings.push({
        code: 'duplicate_events',
        transactionId: s.transactionId,
        message: `${s.duplicateRows} duplicate event row(s) ignored for this transaction`,
      });
    }
    if (s.hasConflicts) {
      warnings.push({
        code: 'conflicting_events',
        transactionId: s.transactionId,
        message: 'Events with the same identity but different content were stored; see transaction detail',
      });
    }
  }
  const live = i.summaries.find((s) => s.assessment === 'live') ?? null;
  const lastCompleted = i.summaries.find((s) => s.assessment === 'ended') ?? null;
  const status = i.connector?.status ?? null;

  let observed: SessionState;
  let reason: string;
  if (status === 'Faulted' || status === 'Unavailable') {
    observed = 'faulted';
    reason = `connector status ${status}`;
  } else if (live) {
    const startPending =
      i.pending?.kind === 'start' &&
      (i.pending.remoteStartId === live.remoteStartId || i.pending.transactionId === live.transactionId);
    if (i.pending?.kind === 'stop' && i.pending.transactionId === live.transactionId) {
      observed = 'stopping';
      reason = 'stop requested; transaction still active in CitrineOS';
    } else if (live.chargingState === 'Charging') {
      observed = 'charging';
      reason = 'transaction active with chargingState=Charging';
    } else if (startPending) {
      observed = 'starting';
      reason = `transaction started (chargingState=${live.chargingState}) but no Charging evidence yet`;
    } else {
      observed = 'preparing';
      reason = `transaction active but chargingState=${live.chargingState}`;
    }
  } else if (i.pending?.kind === 'start') {
    observed = 'starting';
    reason = 'start command sent; waiting for a transaction to appear';
  } else if (status === 'Available') {
    observed = 'available';
    reason = 'connector Available, no live transaction';
  } else if (status === 'Occupied') {
    const connTs = ms(i.connector?.timestamp);
    const endedAt = ms(lastCompleted?.endedAt);
    if (lastCompleted && connTs !== null && endedAt !== null && endedAt >= connTs) {
      if (lastCompleted.everCharged) {
        observed = 'completed';
        reason = 'last transaction ended while the EV is still plugged in';
      } else {
        observed = 'preparing';
        reason = `EV plugged in; the last transaction ended without charging (stoppedReason=${lastCompleted.stoppedReason ?? 'unknown'})`;
      }
    } else {
      observed = 'preparing';
      reason = 'connector Occupied (EV plugged in), no transaction';
    }
  } else {
    observed = 'unknown';
    reason = status ? `unrecognised connector status ${status}` : 'no connector status known';
  }

  if (i.freshness.connectivity === 'online') {
    return { state: observed, observed, reason, live, lastCompleted, warnings };
  }
  if (i.freshness.connectivity === 'unknown') {
    return { state: 'unknown', observed, reason: 'charger not known to CitrineOS', live, lastCompleted, warnings };
  }
  warnings.push({ code: `charger_${i.freshness.connectivity}`, message: i.freshness.note });
  return {
    state: 'unknown',
    observed,
    reason: `charger ${i.freshness.connectivity}: cloud data may be outdated (last known: ${observed}, ${reason})`,
    live,
    lastCompleted,
    warnings,
  };
}
