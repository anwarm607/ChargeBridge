import type { CommandView, SessionState, SessionView } from "./types";

export type Tone = "ok" | "warn" | "bad" | "neutral";

export interface PendingOp {
  kind: "start" | "stop";
  key: string; // Idempotency-Key == backend requestId for this logical command
  status: "in_flight" | "uncertain" | "failed";
  message?: string;
}

export function stateInfo(state: SessionState): {
  label: string;
  tone: Tone;
  hint: string;
} {
  switch (state) {
    case "available":
      return {
        label: "Available",
        tone: "neutral",
        hint: "No EV connected. Operator: connect the simulated EV, then start charging.",
      };
    case "preparing":
      return {
        label: "EV connected",
        tone: "ok",
        hint: "EV detected. Ready to start charging.",
      };
    case "starting":
      return {
        label: "Starting…",
        tone: "warn",
        hint: "Start sent. Waiting for the charger to confirm that it is charging.",
      };
    case "charging":
      return {
        label: "Charging",
        tone: "ok",
        hint: "The charger reports an active charging session.",
      };
    case "stopping":
      return {
        label: "Stopping…",
        tone: "warn",
        hint: "Stop sent. Waiting for the session to end.",
      };
    case "completed":
      return {
        label: "Completed",
        tone: "ok",
        hint: "Charging finished. The EV is still connected.",
      };
    case "faulted":
      return {
        label: "Fault",
        tone: "bad",
        hint: "The charger reports a fault or is unavailable.",
      };
    default:
      return {
        label: "Unknown",
        tone: "warn",
        hint: "The charger has not been heard from recently, so its real state is uncertain.",
      };
  }
}

export const isCommandUnresolved = (c: CommandView | null | undefined) =>
  !!c && ["sending", "awaiting_evidence", "uncertain"].includes(c.phase);

export function canStart(
  s: SessionView | null,
  op: PendingOp | null,
  backendOk: boolean,
): { allowed: boolean; reason: string | null } {
  if (!backendOk) return { allowed: false, reason: "Backend unreachable" };
  if (!s) return { allowed: false, reason: "Waiting for charger data" };
  if (op && op.status !== "failed")
    return {
      allowed: false,
      reason:
        op.status === "uncertain"
          ? "Previous request outcome unknown"
          : "Request in progress",
    };
  if (isCommandUnresolved(s.command))
    return { allowed: false, reason: "A command is still being resolved" };
  if (s.state === "preparing" || s.state === "completed")
    return { allowed: true, reason: null };
  if (s.state === "available")
    return { allowed: false, reason: "Connect the EV first" };
  return {
    allowed: false,
    reason: `Not possible while ${stateInfo(s.state).label.toLowerCase()}`,
  };
}

export function canStop(
  s: SessionView | null,
  op: PendingOp | null,
  backendOk: boolean,
): { allowed: boolean; reason: string | null } {
  if (!backendOk) return { allowed: false, reason: "Backend unreachable" };
  if (!s || !s.session) return { allowed: false, reason: "No live session" };
  if (op && op.status !== "failed")
    return {
      allowed: false,
      reason:
        op.status === "uncertain"
          ? "Previous request outcome unknown"
          : "Request in progress",
    };
  if (isCommandUnresolved(s.command) || s.state === "stopping")
    return { allowed: false, reason: "Stop in progress" };
  if (s.state === "unknown")
    return { allowed: false, reason: "Charger state uncertain" };
  return { allowed: true, reason: null };
}

/**
 * After a request error with no response, decide from authoritative backend state whether the backend saw it.
 * The backend uses our Idempotency-Key as the command requestId, so a matching id means it did.
 */
export function backendSawOp(op: PendingOp, s: SessionView): boolean {
  return s.command?.requestId === op.key || s.lastCommand?.requestId === op.key;
}

export function newKey(): string {
  const r = () => Math.random().toString(36).slice(2, 10);
  return `cb-${Date.now().toString(36)}-${r()}${r()}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    sec = s % 60;
  const mm = String(m).padStart(2, "0"),
    ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

export function ago(
  iso: string | number | null | undefined,
  now: number,
): string {
  if (iso === null || iso === undefined) return "—";
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s ago`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
}

export const clockTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
export const shortId = (id: string | null | undefined) =>
  id ? `${id.slice(0, 8)}…${id.slice(-4)}` : null;
