import { CHARGER_ID, HTTP_TIMEOUT_MS } from '../../appConstants';
import { API_BASE, WS_URL } from '../../config';
import type { ConnectionState, TransportEvent, WsMessage } from '../../types';
import { ApiError, NetworkError, isDefiniteRejection, type ChargingTransport } from '../ChargingTransport';
import {
  parseChargerSummary,
  parseCommandResponse,
  parseDiagnostics,
  parseSessionView,
  parseTransactions,
} from './validation';

type Listener = (event: TransportEvent) => void;

interface ErrorBody {
  error?: { code?: string; message?: string; details?: unknown };
}

const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
const MAX_JITTER_FRACTION = 0.25;

/** Cloud transport: REST for authoritative state and commands, the application WebSocket for change notifications. */
export class CloudTransport implements ChargingTransport {
  readonly kind = 'cloud' as const;
  readonly label = 'Cloud (CitrineOS via ChargeBridge backend)';

  private readonly listeners = new Set<Listener>();
  private socket: WebSocket | null = null;
  private connectionState: ConnectionState = 'idle';
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;

  // ---------------------------------------------------------------- REST ---

  /**
   * One HTTP call. The timeout covers the whole exchange, including reading the response body.
   * - An error response to a command that does not prove the command was rejected is an uncertain outcome.
   * - A 2xx response is accepted only if `parse` recognises its body. A malformed or empty body is an invalid response
   *   (for a command: an uncertain outcome, because the backend may have acted before the reply was damaged).
   */
  private async http<T>(
    method: 'GET' | 'POST',
    path: string,
    parse: (body: unknown) => T | null,
    options: { headers?: Record<string, string>; isCommand?: boolean } = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(`${API_BASE}${path}`, {
        method,
        headers: { accept: 'application/json', ...options.headers },
        signal: controller.signal,
      });
      const body = await readJsonBody(response);
      if (!response.ok) throw this.toHttpError(response.status, body as ErrorBody | null, options.isCommand ?? false);

      const parsed = parse(body);
      if (parsed === null) {
        throw new NetworkError(`The backend returned an unexpected response (HTTP ${response.status})`);
      }
      return parsed;
    } catch (error) {
      if (error instanceof ApiError || error instanceof NetworkError) throw error;
      const reason = controller.signal.aborted
        ? `Backend did not answer within ${HTTP_TIMEOUT_MS / 1000}s`
        : `Cannot reach the backend (${(error as Error).message})`;
      throw new NetworkError(reason);
    } finally {
      clearTimeout(timeout);
    }
  }

  private toHttpError(status: number, body: ErrorBody | null, isCommand: boolean): Error {
    const code = body?.error?.code ?? 'http_error';
    const message = body?.error?.message ?? `HTTP ${status}`;
    if (isCommand && !isDefiniteRejection(status, code)) {
      return new NetworkError(`Backend error (HTTP ${status}); the command may or may not have been executed`);
    }
    return new ApiError(status, code, message, body?.error?.details);
  }

  getStatus = () => this.http('GET', `/chargers/${CHARGER_ID}`, parseChargerSummary);
  getSession = () => this.http('GET', `/chargers/${CHARGER_ID}/session`, parseSessionView);
  start = (requestId: string) =>
    this.http('POST', `/chargers/${CHARGER_ID}/start`, parseCommandResponse, {
      headers: { 'Idempotency-Key': requestId },
      isCommand: true,
    });
  stop = (requestId: string) =>
    this.http('POST', `/chargers/${CHARGER_ID}/stop`, parseCommandResponse, {
      headers: { 'Idempotency-Key': requestId },
      isCommand: true,
    });
  getTransactions = (limit = 10) => this.http('GET', `/transactions?limit=${limit}`, parseTransactions);
  getDiagnostics = () => this.http('GET', '/diagnostics', parseDiagnostics);

  // ----------------------------------------------------------- WebSocket ---

  /** Opens the socket for the first subscriber and closes it when the last one leaves. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener({ kind: 'connection', state: this.connectionState, attempt: this.reconnectAttempt });
    if (this.listeners.size === 1) this.connect();

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.closeSocket('idle');
    };
  }

  private emit(event: TransportEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setConnectionState(state: ConnectionState): void {
    this.connectionState = state;
    this.emit({ kind: 'connection', state, attempt: this.reconnectAttempt });
  }

  private connect(): void {
    const nothingToDo = this.paused || this.listeners.size === 0 || this.socket !== null;
    if (nothingToDo) return;

    this.setConnectionState(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(WS_URL);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.setConnectionState('connected');
    };
    socket.onmessage = (event) => this.handleSocketMessage(String(event.data));
    socket.onclose = () => {
      if (this.socket === socket) this.socket = null;
      const shouldReconnect = !this.paused && this.listeners.size > 0;
      if (shouldReconnect) this.scheduleReconnect();
    };
  }

  private handleSocketMessage(raw: string): void {
    try {
      this.emit({ kind: 'message', message: JSON.parse(raw) as WsMessage });
    } catch {
      // A malformed frame carries no usable change signal; the next REST refresh is authoritative anyway.
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    const baseDelay = RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)] ?? 15000;
    const jitteredDelay = baseDelay * (1 + Math.random() * MAX_JITTER_FRACTION);
    this.reconnectAttempt += 1;
    this.setConnectionState('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, jitteredDelay);
  }

  private closeSocket(finalState: ConnectionState): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
    this.setConnectionState(finalState);
  }

  /** App went to the background: drop the socket (the OS would kill it anyway). */
  pause(): void {
    this.paused = true;
    this.closeSocket('idle');
  }

  /** App is foreground again: reconnect immediately, without waiting for the backoff. */
  resume(): void {
    this.paused = false;
    this.reconnectAttempt = 0;
    this.connect();
  }
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null; // a non-JSON body (for example a proxy error page) is handled by the status code
  }
}

export const cloudTransport = new CloudTransport();
