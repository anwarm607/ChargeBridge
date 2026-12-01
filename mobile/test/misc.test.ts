import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyTransaction } from '../src/features/diagnostics/classifyTransaction.ts';
import { nextCloudPollDelayMs } from '../src/features/charging/pollPolicy.ts';
import { isDefiniteRejection } from '../src/transport/ChargingTransport.ts';
import type { TransactionSummary } from '../src/types.ts';
import { ago, formatDuration, shortId } from '../src/utils/format.ts';
import { createRequestId } from '../src/utils/ids.ts';
import { createLatestWinsGuard } from '../src/utils/latestWins.ts';
import { classifyTransactionOutcome } from '../src/features/charging/transactionOutcome.ts';

test('an older cloud response never overwrites a newer one', () => {
  const guard = createLatestWinsGuard();
  const slowOld = guard.begin();
  const fastNew = guard.begin();
  assert.equal(guard.shouldApply(fastNew), true); // the newer request answers first
  assert.equal(guard.shouldApply(slowOld), false); // the older one arrives late and is dropped
});

test('responses that arrive in order are all applied', () => {
  const guard = createLatestWinsGuard();
  const first = guard.begin();
  assert.equal(guard.shouldApply(first), true);
  const second = guard.begin();
  assert.equal(guard.shouldApply(second), true);
});

test('cloud polling pauses in the background, backs off on failures and slows down during local use', () => {
  const active = { appIsActive: true, usingLocalTransport: false, consecutiveFailures: 0 };
  assert.equal(nextCloudPollDelayMs({ ...active, appIsActive: false }), null);
  assert.equal(nextCloudPollDelayMs(active), 5_000);
  assert.equal(nextCloudPollDelayMs({ ...active, usingLocalTransport: true }), 30_000);
  assert.equal(nextCloudPollDelayMs({ ...active, consecutiveFailures: 1 }), 10_000);
  assert.equal(nextCloudPollDelayMs({ ...active, consecutiveFailures: 2 }), 20_000);
  assert.equal(nextCloudPollDelayMs({ ...active, consecutiveFailures: 10 }), 60_000);
});

test('HTTP errors prove a command was rejected only when the backend decided it', () => {
  assert.equal(isDefiniteRejection(409, 'invalid_state'), true);
  assert.equal(isDefiniteRejection(400, 'invalid_request'), true);
  assert.equal(isDefiniteRejection(502, 'start_failed'), true);
  assert.equal(isDefiniteRejection(503, 'upstream_unavailable'), true);
  assert.equal(isDefiniteRejection(500, 'internal_error'), false); // may have failed after the command was delivered
  assert.equal(isDefiniteRejection(502, 'http_error'), false); // for example a proxy error page
  assert.equal(isDefiniteRejection(504, 'http_error'), false);
});

const transaction = (overrides: Partial<TransactionSummary>): TransactionSummary => ({
  transactionId: 't',
  chargerId: 'cp001',
  evseId: 1,
  csmsIsActive: false,
  assessment: 'ended',
  assessmentReason: '',
  chargingState: null,
  stoppedReason: null,
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:01:00Z',
  energyKwh: 0.1,
  idToken: null,
  remoteStartId: null,
  lastEventAt: null,
  everCharged: true,
  eventCount: 3,
  duplicateRows: 0,
  hasConflicts: false,
  ...overrides,
});

test('transactions are classified for the history list', () => {
  assert.equal(classifyTransaction(transaction({})).label, 'Completed');
  assert.equal(classifyTransaction(transaction({ everCharged: false })).label, 'No charge');
  assert.equal(classifyTransaction(transaction({ assessment: 'live', endedAt: null })).label, 'In progress');
  assert.equal(classifyTransaction(transaction({ assessment: 'orphaned', endedAt: null })).tone, 'warn');
  const closedByCsms = classifyTransaction(transaction({ endedAt: null }));
  assert.equal(closedByCsms.label, 'Closed by CSMS');
  assert.ok(closedByCsms.note);
});

test('formatting helpers', () => {
  assert.equal(formatDuration(65_000), '1:05');
  assert.equal(formatDuration(3_725_000), '1:02:05');
  assert.equal(ago(null, 0), '—');
  assert.equal(ago(1000, 31_000), '30s ago');
  assert.equal(shortId('79a14d59-0000-0000-0000-000000009738'), '79a14d59…9738');
  assert.equal(shortId(null), null);
  assert.notEqual(createRequestId(), createRequestId());
  assert.ok(createRequestId().length >= 8);
});

test('the outcome of a transaction is decided in one place', () => {
  const base = { assessment: 'ended', endedAt: '2026-01-01T00:01:00Z', everCharged: true } as const;
  assert.equal(classifyTransactionOutcome(base), 'completed');
  assert.equal(classifyTransactionOutcome({ ...base, everCharged: false }), 'no_charge');
  assert.equal(classifyTransactionOutcome({ ...base, endedAt: null }), 'closed_by_csms');
  assert.equal(classifyTransactionOutcome({ ...base, assessment: 'orphaned', endedAt: null }), 'orphaned');
  assert.equal(classifyTransactionOutcome({ ...base, assessment: 'live', endedAt: null }), 'live');
});
