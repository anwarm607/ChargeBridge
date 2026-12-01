/** Pure mapping from the gateway's EVerest snapshot to the app's session view. */
import { FRESHNESS_LIMIT_SECONDS } from '../../freshnessPolicy';
import { CHARGER_ID } from '../../appConstants';
import type { Freshness, SessionState, SessionView } from '../../types';
import type { BleObservation, BleState } from './bleState';
import { isBleLinkUsable } from './bleState';
import type { BleSnapshot } from './protocol';

interface MappedPhase {
  state: SessionState;
  reason: string;
}

export function mapSnapshotPhase(snapshot: BleSnapshot): MappedPhase {
  switch (snapshot.phase) {
    case 'available':
      return { state: 'available', reason: 'EVerest: no EV connected' };
    case 'ready':
      return {
        state: 'preparing',
        reason: 'EVerest: EV connected, waiting for authorization',
      };
    case 'starting':
      return { state: 'starting', reason: `EVerest: ${snapshot.evState}` };
    case 'charging':
      return { state: 'charging', reason: 'EVerest reports Charging' };
    // A paused session is still a session: the view keeps `session` set (see buildBleSessionView), which blocks a second start.
    case 'paused':
      return {
        state: 'preparing',
        reason: 'EVerest: charging paused by the EV',
      };
    case 'ended':
      return {
        state: 'completed',
        reason: `EVerest: session ended (${snapshot.evState})`,
      };
    case 'faulted':
      return { state: 'faulted', reason: `EVerest: ${snapshot.evState}` };
    case 'gateway_offline':
      return { state: 'unknown', reason: 'The gateway has no link to EVerest' };
    default:
      return { state: 'unknown', reason: `EVerest state ${snapshot.evState}` };
  }
}

export interface BleAges {
  /** Seconds since the last BLE message arrived on this link. Says the link is alive. */
  messageAgeSeconds: number | null;
  /** Seconds since EVerest last published the telemetry in that message. Says the data is current. */
  telemetryAgeSeconds: number | null;
}

/**
 * A silent link and a live link that carries old EVerest data are different failures, so they are measured separately.
 * Telemetry age counts from when EVerest produced the data, not from when the message arrived.
 */
export function measureBleAges(observation: BleObservation | null, now: number): BleAges {
  if (!observation) return { messageAgeSeconds: null, telemetryAgeSeconds: null };
  const messageAgeSeconds = Math.max(0, Math.round((now - observation.receivedAt) / 1000));
  const telemetryAgeSeconds =
    observation.telemetryAt === null ? null : Math.max(0, Math.round((now - observation.telemetryAt) / 1000));
  return { messageAgeSeconds, telemetryAgeSeconds };
}

export function bleFreshness(state: BleState, now: number): Freshness {
  const { messageAgeSeconds, telemetryAgeSeconds } = measureBleAges(state.observation, now);
  const ocppLink = state.observation?.snapshot.ocpp ?? 'unknown';

  const base = {
    csmsIsOnline: state.observation ? state.observation.snapshot.ocpp === 'connected' : null,
    lastOcppMessageAt: null,
    lastOcppMessageAgeS: messageAgeSeconds,
    lastConnectedAt: null,
    staleAfterS: FRESHNESS_LIMIT_SECONDS,
  };

  if (!isBleLinkUsable(state)) {
    return {
      ...base,
      connectivity: 'offline',
      note: 'No verified Bluetooth link to the charger.',
    };
  }
  if (messageAgeSeconds === null) {
    return {
      ...base,
      connectivity: 'stale',
      note: 'Connected, but no status received over this link yet.',
    };
  }
  if (messageAgeSeconds > FRESHNESS_LIMIT_SECONDS) {
    return {
      ...base,
      connectivity: 'stale',
      note: `No Bluetooth message for ${messageAgeSeconds}s.`,
    };
  }
  if (telemetryAgeSeconds === null) {
    return {
      ...base,
      connectivity: 'stale',
      note: 'Bluetooth is alive, but the gateway has no EVerest telemetry yet.',
    };
  }
  if (telemetryAgeSeconds > FRESHNESS_LIMIT_SECONDS) {
    return {
      ...base,
      connectivity: 'stale',
      note: `Bluetooth is alive, but EVerest's data is ${telemetryAgeSeconds}s old.`,
    };
  }
  return {
    ...base,
    connectivity: 'online',
    note: `Local BLE link to the gateway. EVerest's OCPP link to CitrineOS: ${ocppLink}.`,
  };
}

const toIso = (time: number | null | undefined): string | null => (time ? new Date(time).toISOString() : null);

/** The session view for the Bluetooth transport at time `now`. */
export function buildBleSessionView(state: BleState, now: number): SessionView {
  const freshness = bleFreshness(state, now);
  const current = state.observation;
  const lastKnown = state.lastKnownObservation ?? current;
  const lastKnownState = lastKnown ? mapSnapshotPhase(lastKnown.snapshot).state : null;

  const view: SessionView = {
    source: 'ble',
    chargerId: state.identity?.chargerId ?? CHARGER_ID,
    evseId: state.identity?.evseId ?? 1,
    state: 'unknown',
    stateReason: '',
    lastKnownState,
    observedAt: toIso(current?.receivedAt),
    freshness,
    session: null,
    lastCompleted: null,
    localCompleted: null,
    command: null,
    lastCommand: null,
    warnings: [],
  };

  // Decisions use only a fresh observation from the current link. After a reconnect the state stays unknown until one arrives.
  if (!current) {
    view.stateReason = isBleLinkUsable(state)
      ? 'Waiting for the first status after connecting'
      : `Bluetooth ${state.phase}${state.error ? `: ${state.error}` : ''}`;
    return view;
  }
  if (freshness.connectivity !== 'online') {
    view.stateReason = freshness.note;
    return view;
  }

  const { snapshot } = current;
  const mapped = mapSnapshotPhase(snapshot);
  const energyIsFromThisSession = snapshot.energyScope === 'current';

  view.state = mapped.state;
  view.stateReason = mapped.reason;

  if (snapshot.sessionOpen) {
    view.session = {
      transactionId: null, // EVerest's local API does not expose the OCPP transaction id
      localSessionId: snapshot.localSessionId ?? null,
      remoteStartId: null,
      startedAt: toIso(snapshot.localSessionStartedAt),
      chargingState: snapshot.evState,
      energyKwh: energyIsFromThisSession ? snapshot.energyWh / 1000 : null,
      lastEventAt: toIso(current.receivedAt),
      idToken: null,
      latestMeter: {
        timestamp: new Date(current.receivedAt).toISOString(),
        context: 'local',
        energyWh: energyIsFromThisSession ? snapshot.energyWh : null,
        currentA: null,
        voltageV: null,
        powerW: snapshot.powerW,
        conflict: false,
      },
    };
  }

  if (snapshot.phase === 'ended' && energyIsFromThisSession) {
    view.localCompleted = {
      energyKwh: snapshot.energyWh / 1000,
      durationS: snapshot.durationS,
      localSessionId: snapshot.localSessionId ?? null,
    };
  }
  return view;
}
