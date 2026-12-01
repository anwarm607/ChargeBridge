/** Selectors that depend on which transport the user selected. Pure functions of the store state. */
import { isBleLinkUsable } from '../../transport/ble/bleState';
import { buildBleSessionView } from '../../transport/ble/sessionMapping';
import type { SessionView } from '../../types';
import type { ChargingState } from './store';

type ModeState = Pick<ChargingState, 'mode' | 'cloudSession' | 'ble' | 'backend'>;

/** The session view for the selected transport at time `now`. The Bluetooth view ages with the clock, so `now` is an input. */
export function selectActiveView(state: ModeState, now: number): SessionView | null {
  if (state.mode === 'ble') return buildBleSessionView(state.ble, now);
  return state.cloudSession;
}

/** Whether the selected transport can currently be used to send a command. */
export function selectLinkUsable(state: ModeState): boolean {
  if (state.mode === 'ble') return isBleLinkUsable(state.ble);
  return state.backend.reachable === true;
}
