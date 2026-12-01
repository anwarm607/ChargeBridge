import { API_BASE, CHARGER_ID, HTTP_TIMEOUT_MS, WS_URL } from "../config";
import type {
  ChargerSummary,
  CommandResponse,
  ConnectionState,
  Diagnostics,
  SessionView,
  TransactionSummary,
  TransportEvent,
  WsMessage,
} from "../types";
import {
  ApiError,
  NetworkError,
  type ChargingTransport,
} from "./ChargingTransport";

type Listener = (e: TransportEvent) => void;

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000]; // bounded exponential backoff, plus up to 25% jitter

/** Cloud transport: REST for authoritative state and commands, application WebSocket for change notifications. */
export class CloudTransport implements ChargingTransport {
  readonly kind = "cloud" as const;
  readonly label = "Cloud (CitrineOS via ChargeBridge backend)";
  private listeners = new Set<Listener>();
  private ws: WebSocket | null = null;
  private state: ConnectionState = "idle";
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;

  // ---------------------------------------------------------------- REST ---
  private async http<T>(
    method: "GET" | "POST",
    path: string,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers: { accept: "application/json", ...headers },
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new NetworkError(
        ctrl.signal.aborted
          ? `Backend did not answer within ${HTTP_TIMEOUT_MS / 1000}s`
          : `Cannot reach the backend (${(e as Error).message})`,
      );
    } finally {
      clearTimeout(t);
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* non-JSON body */
    }
    if (!res.ok) {
      const err = (
        body as {
          error?: { code?: string; message?: string; details?: unknown };
        } | null
      )?.error;
      throw new ApiError(
        res.status,
        err?.code ?? "http_error",
        err?.message ?? `HTTP ${res.status}`,
        err?.details,
      );
    }
    return body as T;
  }

  getStatus = () => this.http<ChargerSummary>("GET", `/chargers/${CHARGER_ID}`);
  getSession = () =>
    this.http<SessionView>("GET", `/chargers/${CHARGER_ID}/session`);
  start = (key: string) =>
    this.http<CommandResponse>("POST", `/chargers/${CHARGER_ID}/start`, {
      "Idempotency-Key": key,
    });
  stop = (key: string) =>
    this.http<CommandResponse>("POST", `/chargers/${CHARGER_ID}/stop`, {
      "Idempotency-Key": key,
    });
  getTransactions = (limit = 10) =>
    this.http<{ transactions: TransactionSummary[] }>(
      "GET",
      `/transactions?limit=${limit}`,
    ).then((r) => r.transactions);
  getDiagnostics = () => this.http<Diagnostics>("GET", "/diagnostics");

  // ----------------------------------------------------------- WebSocket ---
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener({ kind: "connection", state: this.state, attempt: this.attempt });
    if (this.listeners.size === 1) this.connect();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.close("idle");
    };
  }

  private emit(e: TransportEvent) {
    for (const l of this.listeners) l(e);
  }
  private setState(s: ConnectionState) {
    this.state = s;
    this.emit({ kind: "connection", state: s, attempt: this.attempt });
  }

  private connect() {
    if (this.paused || this.listeners.size === 0 || this.ws) return;
    this.setState(this.attempt === 0 ? "connecting" : "reconnecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch {
      return this.scheduleReconnect();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setState("connected");
    };
    ws.onmessage = (ev) => {
      try {
        this.emit({
          kind: "message",
          message: JSON.parse(String(ev.data)) as WsMessage,
        });
      } catch {
        /* ignore malformed frame */
      }
    };
    ws.onerror = () => {
      /* onclose follows */
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (!this.paused && this.listeners.size > 0) this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.timer) clearTimeout(this.timer);
    const base =
      BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)] ?? 15000;
    this.attempt++;
    this.setState("reconnecting");
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.connect();
      },
      base * (1 + Math.random() * 0.25),
    );
  }

  private close(final: ConnectionState) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.setState(final);
  }

  /** App went to the background: drop the socket (the OS would kill it anyway). */
  pause() {
    this.paused = true;
    this.close("idle");
  }
  /** App is foreground again: reconnect immediately (no backoff wait). */
  resume() {
    this.paused = false;
    this.attempt = 0;
    this.connect();
  }
}

export const transport = new CloudTransport();
