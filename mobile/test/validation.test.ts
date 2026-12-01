import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseChargerSummary,
  parseCommandResponse,
  parseDiagnostics,
  parseSessionView,
  parseTransactions,
} from '../src/transport/cloud/validation.ts';
import { sessionView } from './fixtures.ts';

const commandView = { requestId: 'r', kind: 'start', phase: 'awaiting_evidence', sentAt: '2026-01-01T00:00:00Z' };

test('a valid session view is accepted and empty or malformed bodies are rejected', () => {
  assert.ok(parseSessionView(sessionView()));
  assert.equal(parseSessionView(null), null); // empty body
  assert.equal(parseSessionView({}), null);
  assert.equal(parseSessionView('<html>bad gateway</html>'), null);
  assert.equal(parseSessionView({ ...sessionView(), state: 'exploding' }), null);
  assert.equal(parseSessionView({ ...sessionView(), warnings: 'none' }), null);
  assert.equal(parseSessionView({ ...sessionView(), command: { requestId: 'r' } }), null);
});

test('a start response is a success only if it carries a recognisable command', () => {
  const valid = { requestId: 'r', command: commandView, state: 'starting' };
  assert.ok(parseCommandResponse(valid));
  assert.equal(parseCommandResponse(null), null);
  assert.equal(parseCommandResponse({}), null);
  assert.equal(parseCommandResponse({ ...valid, command: { ...commandView, phase: 'nonsense' } }), null);
});

test('charger summary, transactions and diagnostics need their essential fields', () => {
  const freshness = { connectivity: 'online', note: '' };
  const summary = { chargerId: 'cp001', evseId: 1, state: 'available', connector: {}, freshness };
  assert.ok(parseChargerSummary(summary));
  assert.equal(parseChargerSummary({ ...summary, evseId: '1' }), null);

  const transaction = { transactionId: 't', assessment: 'ended', everCharged: true, endedAt: null, startedAt: null };
  assert.equal(parseTransactions({ transactions: [transaction] })?.length, 1);
  assert.equal(parseTransactions({ transactions: [{ ...transaction, assessment: 'weird' }] }), null);
  assert.equal(parseTransactions({}), null);

  const diagnostics = {
    citrineos: { apiReachable: true, dataLayerReachable: true },
    history: { duplicateEventRowsIgnored: 0, orphanedTransactions: [] },
    warnings: [],
    realtime: { pollIntervalMs: 2000 },
  };
  assert.ok(parseDiagnostics(diagnostics));
  assert.equal(parseDiagnostics({ ...diagnostics, realtime: {} }), null);
});
