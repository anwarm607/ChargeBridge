import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiscoveredDevice } from '../src/transport/ble/bleState.ts';
import {
  connectFirstVerified,
  rankCandidates,
  scanForChargers,
  type ScanSource,
} from '../src/transport/ble/discovery.ts';

interface Emission {
  atMs: number;
  id: string;
  rssi: number;
}

function fakeScanSource(emissions: Emission[]): ScanSource & { stopped: boolean } {
  const source = {
    stopped: false,
    startDeviceScan(
      _uuids: string[] | null,
      _options: unknown,
      listener: Parameters<ScanSource['startDeviceScan']>[2],
    ) {
      for (const emission of emissions) {
        setTimeout(() => {
          if (!source.stopped) {
            listener(null, { id: emission.id, localName: `name-${emission.id}`, name: null, rssi: emission.rssi });
          }
        }, emission.atMs);
      }
    },
    stopDeviceScan() {
      source.stopped = true;
    },
  };
  return source;
}

test('scanning does not stop at the first match: peripherals found within the grace period are all returned', async () => {
  const source = fakeScanSource([
    { atMs: 5, id: 'wrong', rssi: -50 },
    { atMs: 25, id: 'right', rssi: -70 },
    { atMs: 250, id: 'too-late', rssi: -40 },
  ]);
  const found = await scanForChargers(source, 'service', { timeoutMs: 500, graceMs: 80 });
  assert.deepEqual(found.map((d) => d.id).sort(), ['right', 'wrong']);
  assert.equal(source.stopped, true);
});

test('scanning ends at the overall timeout when nothing is found', async () => {
  const found = await scanForChargers(fakeScanSource([]), 'service', { timeoutMs: 40, graceMs: 10 });
  assert.deepEqual(found, []);
});

test('candidates are ranked by signal strength and rejected peripherals are skipped', () => {
  const found: DiscoveredDevice[] = [
    { id: 'a', name: null, rssi: -80 },
    { id: 'b', name: null, rssi: -50 },
    { id: 'c', name: null, rssi: null },
  ];
  assert.deepEqual(
    rankCandidates(found, []).map((d) => d.id),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    rankCandidates(found, ['b']).map((d) => d.id),
    ['a', 'c'],
  );
});

test('the intended charger is found among several peripherals advertising the same service', async () => {
  const candidates: DiscoveredDevice[] = [
    { id: 'impostor-cp999', name: null, rssi: -40 },
    { id: 'charger-cp001', name: null, rssi: -70 },
  ];
  const rejected: string[] = [];

  const connected = await connectFirstVerified(
    candidates,
    async (candidate) => {
      if (candidate.id === 'impostor-cp999') {
        throw new Error('charger identity "cp999" does not match expected "cp001"');
      }
      return candidate.id;
    },
    async (candidate) => {
      rejected.push(candidate.id);
    },
  );

  assert.equal(connected, 'charger-cp001');
  assert.deepEqual(rejected, ['impostor-cp999']);
});

test('when no candidate verifies, the error reports why', async () => {
  await assert.rejects(
    connectFirstVerified(
      [{ id: 'x', name: null, rssi: -50 }],
      async () => {
        throw new Error('wrong identity');
      },
      () => undefined,
    ),
    /none was accepted: wrong identity/,
  );
});

test('the rejected peripheral is fully disconnected before the next one is tried', async () => {
  const events: string[] = [];
  await connectFirstVerified(
    [
      { id: 'first', name: null, rssi: -40 },
      { id: 'second', name: null, rssi: -60 },
    ],
    async (candidate) => {
      events.push(`connect ${candidate.id}`);
      if (candidate.id === 'first') throw new Error('wrong identity');
    },
    async (candidate) => {
      events.push(`start cleanup ${candidate.id}`);
      await new Promise((resolve) => setTimeout(resolve, 30)); // a slow disconnect
      events.push(`end cleanup ${candidate.id}`);
    },
  );
  assert.deepEqual(events, ['connect first', 'start cleanup first', 'end cleanup first', 'connect second']);
});
