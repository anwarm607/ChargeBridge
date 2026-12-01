import type { DiscoveredDevice } from './bleState';

/** The subset of react-native-ble-plx's BleManager that scanning uses. Structural, so tests can fake it. */
export interface ScanSource {
  startDeviceScan(
    serviceUuids: string[] | null,
    options: { allowDuplicates?: boolean } | null,
    listener: (
      error: Error | null,
      device: { id: string; localName: string | null; name: string | null; rssi: number | null } | null,
    ) => void,
  ): unknown;
  stopDeviceScan(): unknown;
}

export interface ScanOptions {
  timeoutMs: number; // upper bound for the whole scan
  graceMs: number; // after the first match, keep listening this long to find other peripherals with the same service
  onDiscovered?: (devices: DiscoveredDevice[]) => void;
}

/**
 * Collects every peripheral advertising the service. Several peripherals may advertise the same service UUID, so the
 * scan does not stop at the first one: the right charger is chosen only after its identity is verified.
 */
export function scanForChargers(
  source: ScanSource,
  serviceUuid: string,
  options: ScanOptions,
): Promise<DiscoveredDevice[]> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, DiscoveredDevice>();
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      clearTimeout(overallTimer);
      clearTimeout(graceTimer);
      source.stopDeviceScan();
      resolve([...found.values()]);
    };
    const overallTimer = setTimeout(finish, options.timeoutMs);

    source.startDeviceScan([serviceUuid], { allowDuplicates: false }, (error, device) => {
      if (error) {
        clearTimeout(overallTimer);
        clearTimeout(graceTimer);
        source.stopDeviceScan();
        reject(error);
        return;
      }
      if (!device) return;

      found.set(device.id, { id: device.id, name: device.localName ?? device.name, rssi: device.rssi });
      options.onDiscovered?.([...found.values()]);
      if (found.size === 1) graceTimer = setTimeout(finish, options.graceMs);
    });
  });
}

/** Strongest signal first, skipping peripherals that already failed identity verification. */
export function rankCandidates(found: DiscoveredDevice[], rejectedIds: string[]): DiscoveredDevice[] {
  const signal = (device: DiscoveredDevice) => device.rssi ?? Number.NEGATIVE_INFINITY;
  return found.filter((device) => !rejectedIds.includes(device.id)).sort((a, b) => signal(b) - signal(a));
}

/**
 * Tries each candidate until one is connected and identity-verified.
 * `tryConnect` must throw to reject a candidate. The rejection callback (which disconnects the rejected peripheral) is awaited
 * before the next candidate is tried, so two peripherals are never connected at the same time.
 */
export async function connectFirstVerified<T>(
  candidates: DiscoveredDevice[],
  tryConnect: (candidate: DiscoveredDevice) => Promise<T>,
  onRejected: (candidate: DiscoveredDevice, reason: string) => void | Promise<void>,
): Promise<T> {
  let lastReason = 'no candidates';
  for (const candidate of candidates) {
    try {
      return await tryConnect(candidate);
    } catch (error) {
      lastReason = (error as Error).message;
      await onRejected(candidate, lastReason);
    }
  }
  throw new Error(`Found ${candidates.length} charger(s) but none was accepted: ${lastReason}`);
}
