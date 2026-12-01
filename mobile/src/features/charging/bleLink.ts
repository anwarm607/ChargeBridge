import { bleTransport } from '../../transport/ble/BleTransport';
import { logEvent } from './appLog';
import { reconcileUncertainOperation } from './reconciliation';
import { useChargingStore } from './store';

/** Mirrors the BLE transport's state into the store and logs meaningful changes. Returns the unsubscribe function. */
export function watchBleTransport(): () => void {
  let previousPhase = bleTransport.state.phase;
  let previousEvState: string | null = null;

  return bleTransport.subscribe(() => {
    const ble = bleTransport.state;
    useChargingStore.getState().setBleState(ble);

    if (ble.phase !== previousPhase) {
      const isProblem = ble.phase === 'error' || ble.phase === 'reconnecting';
      logEvent(`Bluetooth: ${ble.phase}${ble.error ? ` (${ble.error})` : ''}`, isProblem ? 'warn' : 'info');
      previousPhase = ble.phase;
    }

    const snapshot = ble.observation?.snapshot ?? null;
    if (snapshot && snapshot.evState !== previousEvState) {
      logEvent(`Charger (BLE) state → ${snapshot.evState} (${Math.round(snapshot.energyWh)} Wh)`);
      previousEvState = snapshot.evState;
    }

    reconcileUncertainOperation();
  });
}

export async function connectBle(): Promise<void> {
  logEvent('Bluetooth: scanning for the charger');
  try {
    await bleTransport.connectLocal();
    const { device, identity } = bleTransport.state;
    logEvent(`Bluetooth: connected to ${device?.name ?? device?.id}, identity ${identity?.chargerId} verified`);
  } catch (error) {
    logEvent(`Bluetooth connect failed: ${(error as Error).message}`, 'error');
  }
}

export async function disconnectBle(): Promise<void> {
  await bleTransport.disconnect();
}
