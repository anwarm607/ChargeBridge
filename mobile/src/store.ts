import { create } from "zustand";
import { backendSawOp, newKey, type PendingOp } from "./logic";
import { ApiError, NetworkError } from "./transport/ChargingTransport";
import { transport } from "./transport/cloud";
import type {
  ChargerSummary,
  ConnectionState,
  Diagnostics,
  SessionView,
  TransactionSummary,
  TransportEvent,
} from "./types";

export interface LogEntry {
  id: number;
  at: number;
  text: string;
  level: "info" | "warn" | "error";
}

interface State {
  backend: {
    reachable: boolean | null;
    lastOkAt: number | null;
    error: string | null;
  };
  ws: { state: ConnectionState; attempt: number; lastMessageAt: number | null };
  charger: ChargerSummary | null;
  session: SessionView | null;
  transactions: TransactionSummary[];
  diagnostics: Diagnostics | null;
  op: PendingOp | null;
  log: LogEntry[];
  init: () => () => void;
  pause: () => void;
  resume: () => void;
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
  const log = (text: string, level: LogEntry["level"] = "info") =>
    set((s) => ({
      log: [{ id: ++logSeq, at: Date.now(), text, level }, ...s.log].slice(
        0,
        MAX_LOG,
      ),
    }));

  const runOp = async (kind: "start" | "stop", key: string) => {
    set({ op: { kind, key, status: "in_flight" } }); // set synchronously: this is what blocks duplicate taps
    log(
      `${kind === "start" ? "Start" : "Stop"} requested (request ${key.slice(-6)})`,
    );
    try {
      const r = await (kind === "start"
        ? transport.start(key)
        : transport.stop(key));
      set({ op: null });
      log(
        `${kind === "start" ? "Start" : "Stop"} accepted by backend: command ${r.command.phase}`,
      );
      for (const w of r.warnings ?? []) log(w.message, "warn");
    } catch (e) {
      if (e instanceof ApiError) {
        set({ op: { kind, key, status: "failed", message: e.message } });
        log(`${kind} rejected (${e.status} ${e.code}): ${e.message}`, "error");
      } else {
        // No response: the command may or may not have been delivered. Never auto-retry; reconcile instead.
        set({
          op: {
            kind,
            key,
            status: "uncertain",
            message: (e as NetworkError).message,
          },
        });
        log(`${kind} outcome unknown: ${(e as Error).message}`, "warn");
      }
    }
    await get().refresh("after command");
  };

  return {
    backend: { reachable: null, lastOkAt: null, error: null },
    ws: { state: "idle", attempt: 0, lastMessageAt: null },
    charger: null,
    session: null,
    transactions: [],
    diagnostics: null,
    op: null,
    log: [],

    // Authoritative state always comes from REST. The WebSocket only tells us that something changed.
    async refresh(reason) {
      try {
        const [charger, session] = await Promise.all([
          transport.getStatus(),
          transport.getSession(),
        ]);
        const wasDown = get().backend.reachable === false;
        set({
          charger,
          session,
          backend: { reachable: true, lastOkAt: Date.now(), error: null },
        });
        if (wasDown) log("Backend reachable again; state refreshed");
        const op = get().op;
        if (op && op.status === "uncertain" && backendSawOp(op, session)) {
          set({ op: null });
          log(
            "Backend confirms it received the earlier request; following its state",
          );
        }
        if (reason === "foreground" || reason === "reconnected")
          log(`State refreshed (${reason}): ${session.state}`);
      } catch (e) {
        const prev = get().backend;
        set({
          backend: {
            reachable: false,
            lastOkAt: prev.lastOkAt,
            error: (e as Error).message,
          },
        });
        if (prev.reachable !== false)
          log(`Backend unreachable: ${(e as Error).message}`, "error");
      }
    },

    async refreshHistory() {
      try {
        set({ transactions: await transport.getTransactions(10) });
      } catch {
        /* keep the previous list; backend status is tracked by refresh() */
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
        if (e.kind === "connection") {
          const prev = get().ws.state;
          set((s) => ({ ws: { ...s.ws, state: e.state, attempt: e.attempt } }));
          if (e.state !== prev) {
            if (e.state === "connected") {
              log("WebSocket connected");
              void get().refresh("reconnected"); // refresh authoritative state after every (re)connect
            } else if (e.state === "reconnecting" && prev === "connected")
              log("WebSocket lost; reconnecting with backoff", "warn");
          }
          return;
        }
        const m = e.message;
        set((s) => ({ ws: { ...s.ws, lastMessageAt: Date.now() } }));
        if (m.type === "snapshot") return;
        if (m.type === "session.updated") {
          const st = (m.data as { state?: string }).state ?? null;
          if (st && st !== lastSessionState) log(`Session state → ${st}`);
          lastSessionState = st;
        } else if (m.type === "warning")
          log(
            `Warning: ${(m.data as { message?: string }).message ?? "see diagnostics"}`,
            "warn",
          );
        else if (m.type === "transaction.event") {
          const d = m.data as { eventType?: string; seqNo?: number };
          log(`Transaction event ${d.eventType} #${d.seqNo}`);
        }
        // Coalesce bursts of change notifications into one authoritative REST refresh.
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
          void get().refresh();
          void get().refreshHistory();
        }, 250);
      });
      // Bounded fallback poll: keeps the UI honest if the socket is down or silently stalled.
      void get().refresh("startup");
      void get().refreshHistory();
      pollTimer = setInterval(() => void get().refresh(), 5000);
      return () => {
        unsub();
        if (pollTimer) clearInterval(pollTimer);
        if (refreshTimer) clearTimeout(refreshTimer);
      };
    },

    pause() {
      transport.pause();
    },
    resume() {
      transport.resume();
      void get().refresh("foreground");
      void get().refreshHistory();
    },

    start: () =>
      get().op && get().op!.status !== "failed"
        ? Promise.resolve()
        : runOp("start", newKey()),
    stop: () =>
      get().op && get().op!.status !== "failed"
        ? Promise.resolve()
        : runOp("stop", newKey()),

    // Explicit user action only: re-send the SAME logical command with the SAME key (the backend replays or dedupes it).
    async retryOp() {
      const op = get().op;
      if (!op || op.status === "in_flight") return;
      log(`Retrying ${op.kind} with the same request id`, "warn");
      await runOp(op.kind, op.key);
    },
    dismissOp: () => set({ op: null }),
  };
});
