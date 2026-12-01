/** Presentation text for session states. */
import type { SessionState } from '../../types';

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

export interface StateInfo {
  label: string;
  tone: Tone;
  hint: string;
}

const STATE_INFO: Record<SessionState, StateInfo> = {
  available: {
    label: 'Available',
    tone: 'neutral',
    hint: 'No EV connected. Operator: connect the simulated EV, then start charging.',
  },
  preparing: {
    label: 'EV connected',
    tone: 'ok',
    hint: 'EV detected. Ready to start charging.',
  },
  starting: {
    label: 'Starting…',
    tone: 'warn',
    hint: 'Start sent. Waiting for the charger to confirm that it is charging.',
  },
  charging: {
    label: 'Charging',
    tone: 'ok',
    hint: 'The charger reports an active charging session.',
  },
  stopping: {
    label: 'Stopping…',
    tone: 'warn',
    hint: 'Stop sent. Waiting for the session to end.',
  },
  completed: {
    label: 'Completed',
    tone: 'ok',
    hint: 'Charging finished. The EV is still connected.',
  },
  faulted: {
    label: 'Fault',
    tone: 'bad',
    hint: 'The charger reports a fault or is unavailable.',
  },
  unknown: {
    label: 'Unknown',
    tone: 'warn',
    hint: 'The charger has not been heard from recently, so its real state is uncertain.',
  },
};

export function stateInfo(state: SessionState): StateInfo {
  return STATE_INFO[state];
}
