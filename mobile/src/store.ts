import { create } from 'zustand';
import { backendSawOp, newKey, type PendingOp } from './logic';
import { ApiError, NetworkError } from './transport/ChargingTransport';
import { bleTransport, type BleState } from './transport/ble/BleTransport';
import { transport } from './transport/cloud';
import type { ChargerSummary, ConnectionState, Diagnostics, SessionView, TransactionSummary, TransportEvent } from './types';

export type Mode = 'cloud' | 'ble';

export interface LogEntry {
  id: number;
  at: number;
  text: string;
  level: 'info' | 'warn' | 'error';
}

interface State {
  mode: Mode; // the selected transport: explicit, never switched automatically
  backend: { reachable: boolean | null; lastOkAt: number | null; error: string | null };
  ws: { state: ConnectionState; attempt: number; lastMessageAt: number | null };
  ble: BleState;
  localAuth: { result: string; detail: string; at: number } | null;
  charger: ChargerSummary | null;
  session: SessionView | null; // cloud view
  transactions: TransactionSummary[];
  diagnostics: Diagnostics | null;
  op: (PendingOp & { via: Mode }) | null;
  log: LogEntry[];
  init: () => () => void;
  pause: () => void;
  resume: () => void;
  setMode: (m: Mode) => void;
  connectBle: () => Promise<void>;
  disconnectBle: () => Promise<void>;
  refresh: (reason?: string) => Promise<void>;
  refreshHistory: () => Promise<void>;
  refreshDiagnostics: () => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  retryOp: () => Promise<void>;
  dismissOp: () => void;
}

const MAX_LOG = 60; // bounded in-memory log of meaningful app events
let logSeq = 0;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

export const useStore = create<State>((set, get) => {
  const log = (text: string, level: LogEntry['level'] = 'info') => {
    set((s) => ({ log: [{ id: ++logSeq, at: Date.now(), text, level }, ...s.log].slice(0, MAX_LOG) }));
    console.log(`[CB] ${level} ${text}`); // also to logcat, so a USB-disconnected run can be audited afterwards
  };

  const runOp = async (kind: 'start' | 'stop', key: string, via: Mode) => {
    set({ op: { kind, key, status: 'in_flight', via } }); // set synchronously: this is what blocks duplicate taps
    log(`${kind === 'start' ? 'Start' : 'Stop'} requested via ${via === 'ble' ? 'Bluetooth' : 'cloud'} (request ${key.slice(-6)})`);
    const t = via === 'ble' ? bleTransport : transport;
    try {
      const r = await (kind === 'start' ? t.start(key) : t.stop(key));
      set({ op: null });
      if (r.authorization) {
        set({ localAuth: { result: r.authorization.result, detail: r.authorization.detail, at: Date.now() } });
        log(`Local authorization: ${r.authorization.detail}`);
      }
      log(`${kind === 'start' ? 'Start' : 'Stop'} accepted: ${r.command.detail ?? r.command.phase}`);
      for (const w of r.warnings ?? []) log(w.message, 'warn');
    } catch (e) {
      if (e instanceof ApiError) {
        set({ op: { kind, key, status: 'failed', message: e.message, via } });
        if (via === 'ble' && kind === 'start') set({ localAuth: { result: e.code, detail: e.message, at: Date.now() } });
        log(`${kind} rejected (${e.code}): ${e.message}`, 'error');
      } else {
        // No answer: the command may or may not have been delivered. Never auto-retry; reconcile instead.
        set({ op: { kind, key, status: 'uncertain', message: (e as NetworkError).message, via } });
        log(`${kind} outcome unknown: ${(e as Error).message}`, 'warn');
      }
    }
    await (via === 'ble' ? reconcileBle() : get().refresh('after command'));
  };

  /** After a BLE command, ask the charger for its real state; clear an uncertain op only on matching evidence. */
  const reconcileBle = async () => {
    try {
      await bleTransport.refresh();
    } catch {
      /* link may be down; the op stays uncertain */
    }
    const op = get().op;
    const snap = bleTransport.state.snapshot;
    if (op && op.via === 'ble' && op.status === 'uncertain' && snap) {
      const effect = op.kind === 'start' ? snap.sessionOpen : !snap.sessionOpen;
      if (effect) {
        set({ op: null });
        log('Charger state shows the earlier request took effect; following the charger');
      }
    }
  };

  return {
    mode: 'cloud',
    backend: { reachable: null, lastOkAt: null, error: null },
    ws: { state: 'idle', attempt: 0, lastMessageAt: null },
    ble: bleTransport.state,
    localAuth: null,
    charger: null,
    session: null,
    transactions: [],
    diagnostics: null,
    op: null,
    log: [],

    // Authoritative cloud state always comes from REST. The WebSocket only tells us that something changed.
    async refresh(reason) {
      try {
        const [charger, session] = await Promise.all([transport.getStatus(), transport.getSession()]);
        const wasDown = get().backend.reachable === false;
        set({ charger, session, backend: { reachable: true, lastOkAt: Date.now(), error: null } });
        if (wasDown) log('Backend reachable again; state refreshed');
        const op = get().op;
        if (op && op.via === 'cloud' && op.status === 'uncertain' && backendSawOp(op, session)) {
          set({ op: null });
          log('Backend confirms it received the earlier request; following its state');
        }
        if (reason === 'foreground' || reason === 'reconnected') log(`State refreshed (${reason}): ${session.state}`);
      } catch (e) {
        const prev = get().backend;
        set({ backend: { reachable: false, lastOkAt: prev.lastOkAt, error: (e as Error).message } });
        if (prev.reachable !== false) log(`Backend unreachable: ${(e as Error).message}`, 'error');
      }
    },

    async refreshHistory() {
      try {
        set({ transactions: await transport.getTransactions(10) });
      } catch {
        /* keep the previous list */
      }
    },

    async refreshDiagnostics() {
      try {
        set({ diagnostics: await transport.getDiagnostics() });
      } catch {
        set({ diagnostics: null });
      }
    },

    init() {
      let lastSessionState: string | null = null;
      const unsub = transport.subscribe((e: TransportEvent) => {
        if (e.kind === 'connection') {
          const prev = get().ws.state;
          set((s) => ({ ws: { ...s.ws, state: e.state, attempt: e.attempt } }));
          if (e.state !== prev) {
            if (e.state === 'connected') {
              log('WebSocket connected');
              void get().refresh('reconnected');
            } else if (e.state === 'reconnecting' && prev === 'connected') log('WebSocket lost; reconnecting with backoff', 'warn');
          }
          return;
        }
        if (e.kind !== 'message') return;
        const m = e.message;
        set((s) => ({ ws: { ...s.ws, lastMessageAt: Date.now() } }));
        if (m.type === 'snapshot') return;
        if (m.type === 'session.updated') {
          const st = (m.data as { state?: string }).state ?? null;
          if (st && st !== lastSessionState) log(`Cloud session state → ${st}`);
          lastSessionState = st;
        } else if (m.type === 'warning') log(`Warning: ${(m.data as { message?: string }).message ?? 'see diagnostics'}`, 'warn');
        else if (m.type === 'transaction.event') {
          const d = m.data as { eventType?: string; seqNo?: number };
          log(`Transaction event ${d.eventType} #${d.seqNo}`);
        }
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
          void get().refresh();
          void get().refreshHistory();
        }, 250);
      });

      // BLE: mirror transport state into the store and log meaningful changes.
      let lastPhase = bleTransport.state.phase;
      let lastEv: string | null = null;
      const unsubBle = bleTransport.subscribe(() => {
        const b = bleTransport.state;
        set({ ble: b });
        if (b.phase !== lastPhase) {
          log(`Bluetooth: ${b.phase}${b.error ? ` (${b.error})` : ''}`, b.phase === 'error' || b.phase === 'reconnecting' ? 'warn' : 'info');
          lastPhase = b.phase;
        }
        const ev = b.snapshot?.evState ?? null;
        if (ev && ev !== lastEv) { log(`Charger (BLE) state → ${ev}${b.snapshot ? ` (${Math.round(b.snapshot.energyWh)} Wh)` : ''}`); lastEv = ev; }
      });

      void get().refresh('startup');
      void get().refreshHistory();
      pollTimer = setInterval(() => void get().refresh(), 5000);
      return () => {
        unsub();
        unsubBle();
        if (pollTimer) clearInterval(pollTimer);
        if (refreshTimer) clearTimeout(refreshTimer);
      };
    },

    pause() {
      transport.pause();
    },
    resume() {
      transport.resume();
      bleTransport.resume();
      void get().refresh('foreground');
      void get().refreshHistory();
    },

    // Explicit user choice only. Switching never replays or converts an unresolved command.
    setMode(m) {
      if (m === get().mode) return;
      set({ mode: m });
      log(`Transport selected: ${m === 'ble' ? 'Local Bluetooth' : 'Cloud'}`);
    },
    async connectBle() {
      log('Bluetooth: scanning for the charger');
      try {
        await bleTransport.connectLocal();
        const b = bleTransport.state;
        log(`Bluetooth: connected to ${b.device?.name ?? b.device?.id}, identity ${b.identity?.chargerId} verified`);
      } catch (e) {
        log(`Bluetooth connect failed: ${(e as Error).message}`, 'error');
      }
    },
    async disconnectBle() {
      await bleTransport.disconnect();
    },

    start() {
      const { op, mode } = get();
      if (op && op.status !== 'failed') return Promise.resolve();
      return runOp('start', newKey(), mode);
    },
    stop() {
      const { op, mode } = get();
      if (op && op.status !== 'failed') return Promise.resolve();
      return runOp('stop', newKey(), mode);
    },

    // Explicit user action only: re-send the SAME logical command on the SAME transport with the SAME key.
    async retryOp() {
      const op = get().op;
      if (!op || op.status === 'in_flight') return;
      log(`Retrying ${op.kind} with the same request id`, 'warn');
      await runOp(op.kind, op.key, op.via);
    },
    dismissOp: () => set({ op: null }),
  };
});

/** The session view for the selected transport. */
export function useActiveView(): SessionView | null {
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.session);
  useStore((s) => s.ble); // re-render on BLE changes
  return mode === 'ble' ? bleTransport.sessionFromState() : session;
}

/** Whether the selected transport can currently be used to send commands. */
export function useLinkOk(): boolean {
  const mode = useStore((s) => s.mode);
  const backend = useStore((s) => s.backend);
  const ble = useStore((s) => s.ble);
  return mode === 'ble' ? ble.phase === 'connected' && ble.verified : backend.reachable === true;
}
