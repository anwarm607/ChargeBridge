import { bleTransport } from '../../transport/ble/BleTransport';
import { logEvent } from './appLog';
import { resolveBleOperation, resolveCloudOperation, type Operation, type Resolution } from './rules';
import { useChargingStore } from './store';

function resolveWithFreshObservation(operation: Operation): Resolution {
  const state = useChargingStore.getState();

  if (operation.via === 'cloud') {
    if (!state.cloudSession || state.cloudSessionReceivedAt === null) return 'unknown';
    return resolveCloudOperation(operation, state.cloudSession, state.cloudSessionReceivedAt);
  }

  // Only the status of the current link counts; a snapshot cached from an earlier link is cleared on disconnect.
  const observation = bleTransport.state.observation;
  if (!observation) return 'unknown';
  return resolveBleOperation(operation, {
    sessionOpen: observation.snapshot.sessionOpen,
    receivedAt: observation.receivedAt,
  });
}

/**
 * Settles an uncertain command from a fresh observation. Called whenever a new observation arrives on either transport.
 * An uncertain command is never settled by dismissal or by an old snapshot.
 */
export function reconcileUncertainOperation(): void {
  const { operation, setOperation } = useChargingStore.getState();
  if (!operation || operation.status !== 'uncertain') return;

  const resolution = resolveWithFreshObservation(operation);
  if (resolution === 'took_effect') {
    setOperation(null);
    logEvent('A fresh observation shows the earlier request took effect; following the charger');
    return;
  }
  if (resolution === 'no_effect') {
    setOperation({
      ...operation,
      status: 'failed',
      message: 'A fresh status shows the charger did not execute the command.',
    });
    logEvent('A fresh status shows the earlier request was not executed', 'warn');
  }
}
