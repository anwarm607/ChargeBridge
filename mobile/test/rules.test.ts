import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BLE_SETTLE_MS,
  canDismissOperation,
  canRetryOperation,
  checkStartEligibility,
  checkStopEligibility,
  hasActiveSession,
  resolveBleOperation,
  resolveCloudOperation,
  type Operation,
} from '../src/features/charging/rules.ts';
import { liveSession, sessionView } from './fixtures.ts';

const operation = (overrides: Partial<Operation> = {}): Operation => ({
  kind: 'start',
  requestId: 'cb-1',
  via: 'cloud',
  status: 'in_flight',
  sentAt: 1000,
  ...overrides,
});
const start = (view: ReturnType<typeof sessionView> | null, op: Operation | null = null, linkUsable = true) =>
  checkStartEligibility({ view, operation: op, linkUsable });
const stop = (view: ReturnType<typeof sessionView> | null, op: Operation | null = null, linkUsable = true) =>
  checkStopEligibility({ view, operation: op, linkUsable });

test('start is allowed only with an EV connected and nothing in the way', () => {
  assert.equal(start(sessionView({ state: 'preparing' })).allowed, true);
  assert.equal(start(sessionView({ state: 'completed' })).allowed, true);
  assert.equal(start(sessionView({ state: 'available' })).reason, 'Connect the EV first');
  assert.equal(start(sessionView({ state: 'unknown' })).allowed, false);
  assert.equal(start(sessionView({ state: 'faulted' })).allowed, false);
  assert.equal(start(null).allowed, false);
  assert.equal(start(sessionView(), null, false).allowed, false);
});

test('a paused session that is still active blocks a second start', () => {
  // A paused EVerest session maps to state "preparing" but still has a session. It must not look startable.
  const paused = sessionView({ state: 'preparing', session: liveSession });
  assert.equal(hasActiveSession(paused), true);
  assert.equal(start(paused).allowed, false);
  assert.equal(hasActiveSession(sessionView({ state: 'preparing' })), false);
  assert.equal(hasActiveSession(sessionView({ state: 'starting' })), true);
});

test('an unresolved operation blocks start and stop; a failed one does not', () => {
  const live = sessionView({ state: 'charging', session: liveSession });
  assert.equal(start(sessionView(), operation({ status: 'in_flight' })).allowed, false);
  assert.equal(start(sessionView(), operation({ status: 'uncertain' })).allowed, false);
  assert.equal(start(sessionView(), operation({ status: 'failed' })).allowed, true);
  assert.equal(stop(live, operation({ kind: 'stop', status: 'uncertain' })).allowed, false);
  assert.equal(stop(live, operation({ kind: 'stop', status: 'failed' })).allowed, true);
});

test('a command the backend is still resolving blocks start and stop', () => {
  const command = {
    requestId: 'x',
    kind: 'start',
    phase: 'awaiting_evidence',
    remoteStartId: 1,
    transactionId: null,
    sentAt: '',
    deadline: '',
    detail: null,
  } as const;
  assert.equal(start(sessionView({ command })).allowed, false);
  assert.equal(stop(sessionView({ state: 'charging', session: liveSession, command })).allowed, false);
});

test('stop needs a live session, a usable link and a certain state', () => {
  assert.equal(stop(sessionView()).allowed, false);
  assert.equal(stop(sessionView({ state: 'charging', session: liveSession })).allowed, true);
  assert.equal(stop(sessionView({ state: 'stopping', session: liveSession })).allowed, false);
  assert.equal(stop(sessionView({ state: 'unknown', session: liveSession })).allowed, false);
  assert.equal(stop(sessionView({ state: 'charging', session: liveSession }), null, false).allowed, false);
});

test('only cloud commands may be retried, and only a failed command may be dismissed', () => {
  assert.equal(canRetryOperation(operation({ status: 'uncertain', via: 'cloud' })), true);
  assert.equal(canRetryOperation(operation({ status: 'uncertain', via: 'ble' })), false);
  assert.equal(canRetryOperation(operation({ status: 'failed', via: 'cloud' })), false);
  assert.equal(canDismissOperation(operation({ status: 'failed' })), true);
  assert.equal(canDismissOperation(operation({ status: 'uncertain' })), false);
  assert.equal(canDismissOperation(operation({ status: 'in_flight' })), false);
});

test('cloud reconciliation ignores observations from before the command', () => {
  const op = operation({ sentAt: 5000 });
  const sawIt = sessionView({
    lastCommand: {
      requestId: 'cb-1',
      kind: 'start',
      phase: 'confirmed',
      remoteStartId: 1,
      transactionId: null,
      sentAt: '',
      deadline: '',
      detail: null,
    },
  });
  assert.equal(resolveCloudOperation(op, sawIt, 4000), 'unknown'); // old cached view
  assert.equal(resolveCloudOperation(op, sawIt, 6000), 'took_effect');
  assert.equal(resolveCloudOperation(op, sessionView(), 6000), 'unknown'); // fresh view without our command
});

test('BLE reconciliation needs a fresh status and treats only a settled absence as "no effect"', () => {
  const startOp = operation({ via: 'ble', status: 'uncertain', sentAt: 10_000 });
  assert.equal(resolveBleOperation(startOp, { sessionOpen: true, receivedAt: 9_000 }), 'unknown'); // stale snapshot
  assert.equal(resolveBleOperation(startOp, { sessionOpen: true, receivedAt: 11_000 }), 'took_effect');
  assert.equal(resolveBleOperation(startOp, { sessionOpen: false, receivedAt: 11_000 }), 'unknown'); // too early to conclude
  assert.equal(resolveBleOperation(startOp, { sessionOpen: false, receivedAt: 10_000 + BLE_SETTLE_MS }), 'no_effect');

  const stopOp = operation({ kind: 'stop', via: 'ble', status: 'uncertain', sentAt: 10_000 });
  assert.equal(resolveBleOperation(stopOp, { sessionOpen: false, receivedAt: 11_000 }), 'took_effect');
  assert.equal(resolveBleOperation(stopOp, { sessionOpen: true, receivedAt: 10_000 + BLE_SETTLE_MS }), 'no_effect');
});
