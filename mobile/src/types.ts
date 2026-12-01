// Application API contracts, copied from docs/M3-report.md and the running backend (server/src/types.ts).
// Intentionally an independent copy: the mobile app does not share code with the server package.

export type SessionState =
  | "available"
  | "preparing"
  | "starting"
  | "charging"
  | "stopping"
  | "completed"
  | "faulted"
  | "unknown";
export type Connectivity = "online" | "stale" | "offline" | "unknown";

export interface Freshness {
  connectivity: Connectivity;
  csmsIsOnline: boolean | null;
  lastOcppMessageAt: string | null;
  lastOcppMessageAgeS: number | null;
  lastConnectedAt: string | null;
  staleAfterS: number;
  note: string;
}

export interface ChargerSummary {
  chargerId: string;
  evseId: number;
  name: string;
  vendor: string | null;
  model: string | null;
  protocol: string | null;
  state: SessionState;
  connector: { status: string | null; observedAt: string | null };
  freshness: Freshness;
  observedAt: string | null;
  upstreamReachable: boolean;
}

export interface MeterReading {
  timestamp: string;
  context: string | null;
  energyWh: number | null;
  currentA: number | null;
  voltageV: number | null;
  powerW: number | null;
  conflict: boolean;
}

export type CommandPhase =
  | "sending"
  | "awaiting_evidence"
  | "uncertain"
  | "confirmed"
  | "unconfirmed"
  | "failed";
export interface CommandView {
  requestId: string;
  kind: "start" | "stop";
  phase: CommandPhase;
  remoteStartId: number | null;
  transactionId: string | null;
  sentAt: string;
  deadline: string;
  detail: string | null;
}

export interface Warning {
  code: string;
  message: string;
  transactionId?: string;
}

export type Assessment = "live" | "ended" | "orphaned";
export interface TransactionSummary {
  transactionId: string;
  chargerId: string;
  evseId: number | null;
  csmsIsActive: boolean;
  assessment: Assessment;
  assessmentReason: string;
  chargingState: string | null;
  stoppedReason: string | null;
  startedAt: string | null;
  endedAt: string | null;
  energyKwh: number | null;
  idToken: string | null;
  remoteStartId: number | null;
  lastEventAt: string | null;
  everCharged: boolean;
  eventCount: number;
  duplicateRows: number;
  hasConflicts: boolean;
}

export interface SessionView {
  chargerId: string;
  evseId: number;
  state: SessionState;
  stateReason: string;
  lastKnownState: SessionState | null;
  observedAt: string | null;
  freshness: Freshness;
  source?: 'cloud' | 'ble'; // which transport produced this view (absent on cloud responses from the backend)
  session: {
    transactionId: string | null; // null when unknown (BLE/offline: EVerest's local API does not expose the OCPP transaction id)
    localSessionId?: string | null; // gateway-generated local correlation id (BLE only). NOT an OCPP transaction id.
    remoteStartId: number | null;
    startedAt: string | null;
    chargingState: string | null;
    energyKwh: number | null;
    lastEventAt: string | null;
    idToken: string | null;
    latestMeter: MeterReading | null;
  } | null;
  lastCompleted: TransactionSummary | null;
  localCompleted?: { energyKwh: number; durationS: number; localSessionId: string | null } | null; // BLE: finished session as reported by EVerest
  command: CommandView | null;
  lastCommand: CommandView | null;
  warnings: Warning[];
}

export interface CommandResponse {
  requestId: string;
  remoteStartId?: number;
  transactionId?: string;
  command: CommandView;
  state: SessionState;
  warnings?: Warning[];
  authorization?: { result: 'accepted'; detail: string }; // BLE start: EVerest's local authorization outcome
}

export interface Diagnostics {
  time: string;
  citrineos: {
    apiReachable: boolean;
    apiHealth: string | null;
    apiDetail: string | null;
    dataLayerReachable: boolean;
    dataLayerDetail: string | null;
    lastSuccessfulPollAt: string | null;
    lastPollError: string | null;
  };
  charger: ChargerSummary;
  session: {
    state: SessionState;
    stateReason: string;
    lastKnownState: SessionState | null;
    ocppTransactionId: string | null;
  };
  history: {
    transactionsConsidered: number;
    duplicateEventRowsIgnored: number;
    eventConflicts: Array<{ transactionId: string; key: string }>;
    orphanedTransactions: Array<{ transactionId: string; reason: string }>;
  };
  warnings: Warning[];
  realtime: {
    mode: string;
    note: string;
    pollIntervalMs: number;
    wsClients: number;
  };
}

export interface WsMessage {
  type:
    | "snapshot"
    | "charger.updated"
    | "session.updated"
    | "transaction.event"
    | "command.updated"
    | "warning";
  seq: number;
  at: string;
  source: "poll";
  data: unknown;
}

export type ConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting";
export type TransportEvent =
  | { kind: "connection"; state: ConnectionState; attempt: number }
  | { kind: "message"; message: WsMessage }
  | { kind: "ble" }; // BLE state changed; read bleTransport.state
