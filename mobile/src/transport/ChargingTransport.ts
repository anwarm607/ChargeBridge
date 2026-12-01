import type { ChargerSummary, CommandResponse, SessionView, TransportEvent } from '../types';

/**
 * How the app talks to a charger. The cloud transport goes through the ChargeBridge backend and CitrineOS; the BLE
 * transport talks directly to the local gateway.
 */
export interface ChargingTransport {
  readonly kind: 'cloud' | 'ble';
  readonly label: string; // shown in the UI as the current communication transport
  getStatus(): Promise<ChargerSummary>;
  getSession(): Promise<SessionView>;
  /** `requestId` identifies the logical command. It is sent unchanged, so the receiver can correlate or de-duplicate it. */
  start(requestId: string): Promise<CommandResponse>;
  stop(requestId: string): Promise<CommandResponse>;
  subscribe(listener: (event: TransportEvent) => void): () => void;
}

/** The other side answered with an error: the command definitely did not take effect as requested. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** No usable answer (timeout, lost link, ambiguous server error). For a command this means its outcome is UNKNOWN. */
export class NetworkError extends Error {}

/**
 * Backend errors that prove the command was not sent to the charger: the backend decided before sending.
 * Any other 5xx is ambiguous: the failure may have happened after the command was delivered.
 */
const DEFINITE_SERVER_ERROR_CODES = new Set(['start_failed', 'stop_failed', 'upstream_unavailable']);

/** True when an HTTP error response proves that the command had no effect. */
export function isDefiniteRejection(status: number, code: string): boolean {
  const isClientError = status >= 400 && status < 500;
  if (isClientError) return true;
  return DEFINITE_SERVER_ERROR_CODES.has(code);
}
