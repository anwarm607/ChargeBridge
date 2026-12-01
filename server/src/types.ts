// Application-facing types. The mobile app implements equivalent contracts independently
// (no shared package), so keep these simple, JSON-only and documented in the README.

export type SessionState =
  | 'available'
  | 'preparing'
  | 'starting'
  | 'charging'
  | 'stopping'
  | 'completed'
  | 'faulted'
  | 'unknown';

export type Connectivity = 'online' | 'stale' | 'offline' | 'unknown';

// ---- raw rows as read from the CitrineOS data layer (Hasura over the CitrineOS Postgres) ----
export interface StationRow {
  ocppConnectionName: string;
  isOnline: boolean;
  protocol: string | null;
  lastConnectedAt: string | null;
  latestOcppMessageTimestamp: string | null;
  chargePointVendor: string | null;
  chargePointModel: string | null;
  chargePointSerialNumber: string | null;
  firmwareVersion: string | null;
}
export interface ConnectorRow {
  evseId: number | null;
  connectorId: number | null;
  status: string | null;
  timestamp: string | null;
  errorCode: string | null;
}
export interface StatusRow {
  connectorStatus: string;
  timestamp: string;
}
export interface EventRow {
  id: number;
  seqNo: number;
  eventType: string;
  triggerReason: string | null;
  offline: boolean | null;
  timestamp: string;
  idTokenValue: string | null;
  transactionInfo: Record<string, unknown> | null;
}
export interface MeterRow {
  id: number;
  timestamp: string;
  sampledValue: Array<{
    value: number;
    context?: string;
    measurand?: string;
    phase?: string;
    unitOfMeasure?: { unit?: string };
  }>;
}
export interface TransactionRow {
  transactionId: string;
  isActive: boolean;
  totalKwh: number | null;
  chargingState: string | null;
  stoppedReason: string | null;
  startTime: string | null;
  endTime: string | null;
  evseId: number | null;
  remoteStartId: number | null;
  updatedAt: string;
  Authorization: { idToken: string } | null;
  TransactionEvents: EventRow[];
}

// ---- normalized application models ----
export interface AppEvent {
  key: string; // `${chargerId}:${transactionId}:${seqNo}`: the identity used for deduplication
  chargerId: string;
  transactionId: string;
  seqNo: number;
  eventType: string;
  triggerReason: string | null;
  offline: boolean;
  timestamp: string;
  idToken: string | null;
  chargingState: string | null;
  stoppedReason: string | null;
  remoteStartId: number | null;
  conflict: boolean; // true when another stored row has the same identity but a different payload
}
export interface EventConflict {
  key: string;
  variants: Array<{ rowIds: number[]; payload: Record<string, unknown> }>;
}
export interface DuplicateInfo {
  duplicateRows: number; // rows discarded because identity AND payload were identical
  conflicts: EventConflict[]; // same identity, different payload: surfaced, never silently dropped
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

export type Assessment = 'live' | 'ended' | 'orphaned';
export interface TransactionSummary {
  transactionId: string;
  chargerId: string;
  evseId: number | null;
  csmsIsActive: boolean; // historical CSMS flag, as stored
  assessment: Assessment; // what we believe given current charger observations
  assessmentReason: string;
  chargingState: string | null;
  stoppedReason: string | null;
  startedAt: string | null;
  endedAt: string | null;
  energyKwh: number | null;
  idToken: string | null;
  remoteStartId: number | null;
  lastEventAt: string | null;
  everCharged: boolean; // a Charging event or energy > 0 was observed
  eventCount: number; // deduplicated
  duplicateRows: number;
  hasConflicts: boolean;
}

export type CommandPhase =
  | 'sending'
  | 'awaiting_evidence'
  | 'uncertain'
  | 'confirmed'
  | 'unconfirmed'
  | 'failed';
export interface CommandView {
  requestId: string;
  kind: 'start' | 'stop';
  phase: CommandPhase;
  remoteStartId: number | null; // OCPP RequestStartTransaction id we generated (correlation, not a transactionId)
  transactionId: string | null; // set only when observed in CitrineOS (start) or targeted (stop)
  sentAt: string;
  deadline: string;
  detail: string | null;
}

export interface Warning {
  code: string;
  message: string;
  transactionId?: string;
}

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
  observedAt: string | null; // when the backend last read CitrineOS successfully
  upstreamReachable: boolean;
}

export interface SessionView {
  chargerId: string;
  evseId: number;
  state: SessionState;
  stateReason: string;
  lastKnownState: SessionState | null; // what the data said, even if connectivity makes it untrustworthy
  observedAt: string | null;
  freshness: Freshness;
  session: {
    transactionId: string; // OCPP transaction id (from CitrineOS)
    remoteStartId: number | null;
    startedAt: string | null;
    chargingState: string | null;
    energyKwh: number | null;
    lastEventAt: string | null;
    idToken: string | null;
    latestMeter: MeterReading | null;
  } | null;
  lastCompleted: TransactionSummary | null;
  command: CommandView | null; // in-flight or uncertain command
  lastCommand: CommandView | null; // most recently settled command
  warnings: Warning[];
}

export interface WsMessage {
  type:
    | 'snapshot'
    | 'charger.updated'
    | 'session.updated'
    | 'transaction.event'
    | 'command.updated'
    | 'warning';
  seq: number;
  at: string;
  source: 'poll'; // all updates are derived from bounded polling of CitrineOS, not upstream push
  data: unknown;
}
