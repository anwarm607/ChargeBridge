import type {
  ChargerSummary,
  CommandResponse,
  SessionView,
  TransportEvent,
} from "../types";

/**
 * The integration boundary for how the app talks to a charger. M4 implements only the cloud transport
 * (app -> ChargeBridge backend -> CitrineOS). M5 adds a BLE transport implementing the same interface.
 * No BLE (or fake BLE) code exists yet; the "Local connection" entry point in the UI is explicitly unavailable.
 */
export interface ChargingTransport {
  readonly kind: "cloud" | "ble";
  readonly label: string; // shown in the UI as the current communication transport
  getStatus(): Promise<ChargerSummary>;
  getSession(): Promise<SessionView>;
  /** `idempotencyKey` identifies the logical command; reuse it only to retry the same command. */
  start(idempotencyKey: string): Promise<CommandResponse>;
  stop(idempotencyKey: string): Promise<CommandResponse>;
  /** Subscribe to connection-state and change notifications. Returns an unsubscribe function. */
  subscribe(listener: (event: TransportEvent) => void): () => void;
}

/** The server answered with an error. The command definitely did not (or could not) take effect as requested. */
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

/** No usable response (timeout, connection lost, backend down). For commands this means the outcome is UNKNOWN. */
export class NetworkError extends Error {}
