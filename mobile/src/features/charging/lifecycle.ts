import { bleTransport } from '../../transport/ble/BleTransport';
import { watchBleTransport } from './bleLink';
import { pauseCloudSync, replanCloudPolling, resumeCloudSync, startCloudSync } from './cloudSync';
import { logEvent } from './appLog';
import type { TransportMode } from './rules';
import { useChargingStore } from './store';

/** Starts cloud sync and BLE state mirroring. Returns a function that stops them. */
export function startChargingApp(): () => void {
  const stopBleWatch = watchBleTransport();
  const stopCloudSync = startCloudSync();
  return () => {
    stopBleWatch();
    stopCloudSync();
  };
}

export function pauseChargingApp(): void {
  pauseCloudSync();
}

export function resumeChargingApp(): void {
  resumeCloudSync();
  bleTransport.resume();
}

/** Explicit user choice. It never replays or converts an unresolved command. */
export function selectTransport(mode: TransportMode): void {
  if (useChargingStore.getState().mode === mode) return;
  useChargingStore.getState().setMode(mode);
  logEvent(`Transport selected: ${mode === 'ble' ? 'Local Bluetooth' : 'Cloud'}`);
  replanCloudPolling();
}
