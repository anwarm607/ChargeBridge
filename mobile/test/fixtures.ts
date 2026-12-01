import type { BleObservation, BleState } from '../src/transport/ble/bleState.ts';
import { createObservation, INITIAL_BLE_STATE } from '../src/transport/ble/bleState.ts';
import type { BleIdentity, BleSnapshot } from '../src/transport/ble/protocol.ts';
import type { Freshness, SessionView } from '../src/types.ts';

export const NOW = 1_800_000_000_000;

export const onlineFreshness: Freshness = {
  connectivity: 'online',
  csmsIsOnline: true,
  lastOcppMessageAt: null,
  lastOcppMessageAgeS: 1,
  lastConnectedAt: null,
  staleAfterS: 10,
  note: '',
};

export function sessionView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    chargerId: 'cp001',
    evseId: 1,
    state: 'preparing',
    stateReason: '',
    lastKnownState: 'preparing',
    observedAt: null,
    freshness: onlineFreshness,
    session: null,
    lastCompleted: null,
    command: null,
    lastCommand: null,
    warnings: [],
    ...overrides,
  };
}

export const liveSession: NonNullable<SessionView['session']> = {
  transactionId: null,
  localSessionId: 'L-1',
  remoteStartId: null,
  startedAt: null,
  chargingState: 'Charging',
  energyKwh: 0.1,
  lastEventAt: null,
  idToken: null,
  latestMeter: null,
};

export function snapshot(overrides: Partial<BleSnapshot> = {}): BleSnapshot {
  return {
    v: 1,
    chargerId: 'cp001',
    t: NOW,
    phase: 'charging',
    evState: 'Charging',
    ocpp: 'disconnected',
    mqtt: true,
    energyWh: 120,
    powerW: 10_000,
    durationS: 30,
    energyScope: 'current',
    sessionOpen: true,
    ageMs: 500,
    ...overrides,
  };
}

export const identity: BleIdentity = {
  v: 1,
  protocol: 1,
  chargerId: 'cp001',
  evseId: 1,
  name: 'test',
  gateway: '0',
  instance: 'abc',
  auth: 'none',
};

export function observation(receivedAt: number, overrides: Partial<BleSnapshot> = {}): BleObservation {
  return createObservation(snapshot(overrides), receivedAt);
}

export function connectedBleState(overrides: Partial<BleState> = {}): BleState {
  return { ...INITIAL_BLE_STATE, phase: 'connected', verified: true, identity, ...overrides };
}
