import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStartEligibility } from '../src/features/charging/rules.ts';
import { buildBleSessionView, measureBleAges } from '../src/transport/ble/sessionMapping.ts';
import { INITIAL_BLE_STATE } from '../src/transport/ble/bleState.ts';
import { NOW, connectedBleState, observation } from './fixtures.ts';

test('after connecting, the state stays unknown until a status arrives over this link', () => {
  const view = buildBleSessionView(connectedBleState({ observation: null }), NOW);
  assert.equal(view.state, 'unknown');
  assert.match(view.stateReason, /first status/);
});

test('a fresh charging status is shown as charging without inventing a transaction id', () => {
  const view = buildBleSessionView(connectedBleState({ observation: observation(NOW - 1000) }), NOW);
  assert.equal(view.state, 'charging');
  assert.equal(view.session?.transactionId, null);
  assert.equal(view.session?.localSessionId, null);
  assert.equal(view.freshness.connectivity, 'online');
});

test('a silent link and old EVerest data are different kinds of staleness', () => {
  const silentLink = buildBleSessionView(connectedBleState({ observation: observation(NOW - 30_000) }), NOW);
  assert.equal(silentLink.state, 'unknown');
  assert.match(silentLink.freshness.note, /No Bluetooth message/);

  // The message just arrived, but the gateway says EVerest's data was already 20 s old when it sent it.
  const oldTelemetry = buildBleSessionView(
    connectedBleState({ observation: observation(NOW - 1000, { ageMs: 20_000 }) }),
    NOW,
  );
  assert.equal(oldTelemetry.state, 'unknown');
  assert.match(oldTelemetry.freshness.note, /EVerest's data is/);
  assert.deepEqual(measureBleAges(observation(NOW - 1000, { ageMs: 20_000 }), NOW), {
    messageAgeSeconds: 1,
    telemetryAgeSeconds: 21,
  });
});

test('when the link drops the state is unknown but the last known state is kept for display only', () => {
  const dropped = connectedBleState({
    phase: 'reconnecting',
    verified: false,
    observation: null,
    lastKnownObservation: observation(NOW - 5000),
  });
  const view = buildBleSessionView(dropped, NOW);
  assert.equal(view.state, 'unknown');
  assert.equal(view.lastKnownState, 'charging');
  assert.equal(view.freshness.connectivity, 'offline');
});

test('a paused session keeps its session, which blocks starting another one', () => {
  const paused = observation(NOW - 500, { phase: 'paused', evState: 'ChargingPausedEV', sessionOpen: true });
  const view = buildBleSessionView(connectedBleState({ observation: paused }), NOW);
  assert.equal(view.state, 'preparing');
  assert.notEqual(view.session, null);
  assert.equal(checkStartEligibility({ view, operation: null, linkUsable: true }).allowed, false);
});

test('energy from the previous session is not shown as the current session energy', () => {
  const previous = observation(NOW - 500, { energyScope: 'previous' });
  assert.equal(buildBleSessionView(connectedBleState({ observation: previous }), NOW).session?.energyKwh, null);
});

test('a never-connected transport is unknown and offline', () => {
  const view = buildBleSessionView(INITIAL_BLE_STATE, NOW);
  assert.equal(view.state, 'unknown');
  assert.equal(view.freshness.connectivity, 'offline');
});
