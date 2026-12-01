import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assessTransaction,
  computeFreshness,
  deriveState,
  normalizeEvents,
  normalizeMeter,
  summarize,
} from '../src/normalize.ts';
import type { ConnectorRow, EventRow, StatusRow, StationRow, TransactionRow } from '../src/types.ts';

const TX = 'c7c3c7d2-1d1a-463c-9bc4-4b771f87f7f8';
const ev = (id: number, seqNo: number, over: Partial<EventRow> = {}): EventRow => ({
  id,
  seqNo,
  eventType: seqNo === 0 ? 'Started' : 'Updated',
  triggerReason: 'Authorized',
  offline: true,
  timestamp: `2026-12-01T00:18:4${seqNo}.000+00:00`,
  idTokenValue: null,
  transactionInfo: { chargingState: 'Charging', transactionId: TX },
  ...over,
});
const tx = (over: Partial<TransactionRow> = {}): TransactionRow => ({
  transactionId: TX,
  isActive: false,
  totalKwh: 0.124,
  chargingState: 'EVConnected',
  stoppedReason: 'Local',
  startTime: '2026-12-01T00:18:48.000+00:00',
  endTime: '2026-12-01T00:19:32.000+00:00',
  evseId: 1,
  remoteStartId: null,
  updatedAt: '2026-12-01T00:20:00.000+00:00',
  Authorization: { idToken: 'CB000001' },
  TransactionEvents: [],
  ...over,
});
const hist = (...e: Array<[string, string]>): StatusRow[] =>
  e.map(([connectorStatus, timestamp]) => ({ connectorStatus, timestamp }));
const conn = (status: string, timestamp: string): ConnectorRow => ({
  evseId: 1,
  connectorId: null,
  status,
  timestamp,
  errorCode: null,
});

test('identical replayed events collapse to one entry and are counted', () => {
  const { events, duplicates } = normalizeEvents('cp001', TX, [
    ev(1, 0),
    ev(2, 1),
    ev(3, 2),
    ev(4, 0),
    ev(5, 1),
    ev(6, 2),
  ]);
  assert.equal(events.length, 3);
  assert.deepEqual(
    events.map((e) => e.seqNo),
    [0, 1, 2],
  );
  assert.equal(duplicates.duplicateRows, 3);
  assert.equal(duplicates.conflicts.length, 0);
});

test('same identity with conflicting payload is surfaced, not discarded', () => {
  const { events, duplicates } = normalizeEvents('cp001', TX, [ev(1, 1), ev(2, 1, { triggerReason: 'Different' })]);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.conflict, true);
  assert.equal(duplicates.conflicts.length, 1);
  assert.equal(duplicates.conflicts[0]!.variants.length, 2);
});

test('meter readings dedupe by timestamp+context', () => {
  const row = (id: number) => ({
    id,
    timestamp: '2026-12-01T00:18:59+00:00',
    sampledValue: [
      { value: 28, context: 'Sample.Clock', measurand: 'Energy.Active.Import.Register', unitOfMeasure: { unit: 'Wh' } },
      { value: 12, phase: 'L1', context: 'Sample.Clock', measurand: 'Energy.Active.Import.Register' },
    ],
  });
  const r = normalizeMeter([row(1), row(2)]);
  assert.equal(r.length, 1);
  assert.equal(r[0]!.energyWh, 28);
  assert.equal(r[0]!.conflict, false);
});

test('meter rows with the same timestamp but different measurand subsets merge without conflict; real disagreement flags', () => {
  const sv = (measurand: string, value: number) => ({
    value,
    context: 'Sample.Periodic',
    measurand,
    unitOfMeasure: { unit: 'x' },
  });
  const ts = '2026-12-01T00:59:55+00:00';
  const merged = normalizeMeter([
    { id: 1, timestamp: ts, sampledValue: [sv('Energy.Active.Import.Register', 349), sv('Voltage', 222)] },
    {
      id: 2,
      timestamp: ts,
      sampledValue: [sv('Energy.Active.Import.Register', 349), sv('Power.Active.Import', 10689)],
    },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(
    [merged[0]!.energyWh, merged[0]!.voltageV, merged[0]!.powerW, merged[0]!.conflict],
    [349, 222, 10689, false],
  );
  const bad = normalizeMeter([
    { id: 1, timestamp: ts, sampledValue: [sv('Energy.Active.Import.Register', 349)] },
    { id: 2, timestamp: ts, sampledValue: [sv('Energy.Active.Import.Register', 350)] },
  ]);
  assert.equal(bad[0]!.conflict, true);
});

test('CSMS-active transaction is orphaned when the connector went Available after its last event', () => {
  const t = tx({ isActive: true, endTime: null, TransactionEvents: [ev(1, 0), ev(2, 1)] });
  const { events } = normalizeEvents('cp001', TX, t.TransactionEvents);
  assert.equal(
    assessTransaction(
      t,
      events,
      hist(['Available', '2026-12-01T00:26:32.000+00:00'], ['Occupied', '2026-12-01T00:18:40.000+00:00']),
    ).assessment,
    'orphaned',
  );
  assert.equal(assessTransaction(t, events, hist(['Occupied', '2026-12-01T00:18:40.000+00:00'])).assessment, 'live');
});

test('orphan stays orphaned after a NEW EV plugs in (connector Occupied again)', () => {
  const t = tx({ isActive: true, endTime: null, TransactionEvents: [ev(1, 0), ev(2, 1)] });
  const { events } = normalizeEvents('cp001', TX, t.TransactionEvents);
  const h = hist(
    ['Occupied', '2026-12-01T00:38:03.000+00:00'],
    ['Available', '2026-12-01T00:26:32.000+00:00'],
    ['Occupied', '2026-12-01T00:18:40.000+00:00'],
  );
  assert.equal(assessTransaction(t, events, h).assessment, 'orphaned');
});

test('a status change within the grace window (race with the Ended event) does not orphan', () => {
  const t = tx({ isActive: true, endTime: null, TransactionEvents: [ev(1, 0)] });
  const { events } = normalizeEvents('cp001', TX, t.TransactionEvents);
  const now = Date.parse('2026-12-01T00:18:50.000Z');
  assert.equal(
    assessTransaction(t, events, hist(['Available', '2026-12-01T00:18:46.000+00:00']), now).assessment,
    'live',
  );
});

const station = (over: Partial<StationRow> = {}): StationRow => ({
  ocppConnectionName: 'cp001',
  isOnline: true,
  protocol: 'ocpp2.0.1',
  lastConnectedAt: null,
  latestOcppMessageTimestamp: new Date().toISOString(),
  chargePointVendor: 'V',
  chargePointModel: 'M',
  chargePointSerialNumber: null,
  firmwareVersion: null,
  ...over,
});

test('orphan never yields a charging state; state is available', () => {
  const t = tx({ isActive: true, endTime: null, chargingState: 'Charging', TransactionEvents: [ev(1, 0), ev(2, 1)] });
  const c = conn('Available', '2026-12-01T00:26:32.000+00:00');
  const s = summarize('cp001', t, hist(['Available', '2026-12-01T00:26:32.000+00:00'])).summary;
  const d = deriveState({
    freshness: computeFreshness(station(), Date.now(), 150),
    connector: c,
    summaries: [s],
    pending: null,
  });
  assert.equal(d.state, 'available');
  assert.equal(d.live, null);
  assert.ok(d.warnings.some((w) => w.code === 'orphaned_transaction'));
});

test('live Charging transaction => charging; pending start without Charging evidence => starting', () => {
  const c = conn('Occupied', '2026-12-01T00:18:40.000+00:00');
  const charging = summarize(
    'cp001',
    tx({ isActive: true, endTime: null, chargingState: 'Charging', remoteStartId: 55, TransactionEvents: [ev(1, 0)] }),
    hist(['Occupied', '2026-12-01T00:18:40.000+00:00']),
  ).summary;
  assert.equal(
    deriveState({
      freshness: computeFreshness(station(), Date.now(), 150),
      connector: c,
      summaries: [charging],
      pending: null,
    }).state,
    'charging',
  );
  const notYet = summarize(
    'cp001',
    tx({
      isActive: true,
      endTime: null,
      chargingState: 'EVConnected',
      remoteStartId: 55,
      TransactionEvents: [ev(1, 0)],
    }),
    hist(['Occupied', '2026-12-01T00:18:40.000+00:00']),
  ).summary;
  assert.equal(
    deriveState({
      freshness: computeFreshness(station(), Date.now(), 150),
      connector: c,
      summaries: [notYet],
      pending: { kind: 'start', remoteStartId: 55, transactionId: null },
    }).state,
    'starting',
  );
  assert.equal(
    deriveState({
      freshness: computeFreshness(station(), Date.now(), 150),
      connector: conn('Available', '2026-12-01T00:00:00Z'),
      summaries: [],
      pending: { kind: 'start', remoteStartId: 9, transactionId: null },
    }).state,
    'starting',
  );
});

test('stale or offline charger yields unknown but keeps the last known state', () => {
  const c = conn('Available', '2026-12-01T00:00:00Z');
  const old = new Date(Date.now() - 600_000).toISOString();
  const d = deriveState({
    freshness: computeFreshness(station({ latestOcppMessageTimestamp: old }), Date.now(), 150),
    connector: c,
    summaries: [],
    pending: null,
  });
  assert.equal(d.state, 'unknown');
  assert.equal(d.observed, 'available');
  const off = deriveState({
    freshness: computeFreshness(station({ isOnline: false }), Date.now(), 150),
    connector: c,
    summaries: [],
    pending: null,
  });
  assert.equal(off.state, 'unknown');
});

test('completed while EV still plugged in after the transaction ended', () => {
  const c = conn('Occupied', '2026-12-01T00:18:40.000+00:00');
  const ended = summarize('cp001', tx({ TransactionEvents: [ev(1, 0)] }), []).summary;
  assert.equal(ended.everCharged, true);
  assert.equal(
    deriveState({
      freshness: computeFreshness(station(), Date.now(), 150),
      connector: c,
      summaries: [ended],
      pending: null,
    }).state,
    'completed',
  );
});

test('a transaction that ended without ever charging is not "completed"', () => {
  const c = conn('Occupied', '2026-12-01T00:18:40.000+00:00');
  const t = tx({
    totalKwh: 0,
    stoppedReason: 'DeAuthorized',
    TransactionEvents: [ev(1, 0, { transactionInfo: { chargingState: 'EVConnected', transactionId: TX } })],
  });
  const s = summarize('cp001', t, []).summary;
  assert.equal(s.everCharged, false);
  const d = deriveState({
    freshness: computeFreshness(station(), Date.now(), 150),
    connector: c,
    summaries: [s],
    pending: null,
  });
  assert.equal(d.state, 'preparing');
});
