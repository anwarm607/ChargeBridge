/** BLE link state shared by the transport (writer) and the app (reader). Types only, so it is safe to import anywhere. */
import type { BleCommand, BleIdentity, BleSnapshot } from './protocol';

export type BlePhase =
  'idle' | 'permission' | 'scanning' | 'connecting' | 'verifying' | 'connected' | 'reconnecting' | 'error';

export interface DiscoveredDevice {
  id: string;
  name: string | null;
  rssi: number | null;
}

/** A status received over BLE, stamped with the phone's clock when it arrived. */
export interface BleObservation {
  snapshot: BleSnapshot;
  receivedAt: number;
  /**
   * When EVerest produced the telemetry in this snapshot, on the phone's clock: the arrival time minus the age the gateway
   * reported. A message can arrive just now and still carry old data, so decisions use this, not `receivedAt`.
   * Null when the gateway has no telemetry yet.
   */
  telemetryAt: number | null;
}

export function createObservation(snapshot: BleSnapshot, receivedAt: number): BleObservation {
  const telemetryAt = snapshot.ageMs === undefined ? null : receivedAt - snapshot.ageMs;
  return { snapshot, receivedAt, telemetryAt };
}

export interface BleState {
  adapter: string;
  phase: BlePhase;
  error: string | null;
  discovered: DiscoveredDevice[];
  rejected: { id: string; reason: string }[];
  device: DiscoveredDevice | null; // the connected, identity-verified peripheral
  identity: BleIdentity | null;
  verified: boolean;
  mtu: number | null;
  /** Status received over the CURRENT link. Cleared whenever the link drops, so old data cannot be mistaken for fresh data. */
  observation: BleObservation | null;
  /** The last status before the link dropped. For display only, never for decisions. */
  lastKnownObservation: BleObservation | null;
  lastCommand: {
    command: BleCommand;
    ok: boolean;
    error?: string;
    at: number;
  } | null;
  reconnectAttempt: number;
}

export const INITIAL_BLE_STATE: BleState = {
  adapter: 'Unknown',
  phase: 'idle',
  error: null,
  discovered: [],
  rejected: [],
  device: null,
  identity: null,
  verified: false,
  mtu: null,
  observation: null,
  lastKnownObservation: null,
  lastCommand: null,
  reconnectAttempt: 0,
};

export function isBleLinkUsable(state: BleState): boolean {
  return state.phase === 'connected' && state.verified;
}
