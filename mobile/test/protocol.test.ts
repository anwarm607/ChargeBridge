import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FrameReassembler,
  base64ToBytes,
  bytesToBase64,
  encodeFrames,
  parseIdentity,
  parseResponse,
  parseSnapshot,
  utf8Decode,
  utf8Encode,
} from '../src/transport/ble/protocol.ts';
import { identity, snapshot } from './fixtures.ts';

test('base64 and utf8 round trip', () => {
  const text = 'ChargeBridge ⚡ cp001 {"a":1}';
  assert.equal(utf8Decode(base64ToBytes(bytesToBase64(utf8Encode(text)))), text);
  assert.equal(bytesToBase64(utf8Encode('abc')), Buffer.from('abc').toString('base64'));
});

test('a message larger than the chunk size is fragmented and reassembled in order', () => {
  const message = { v: 1, id: 'x', cmd: 'GET_STATUS', data: { padding: 'y'.repeat(500) } };
  const chunks = encodeFrames(message, 20);
  assert.ok(chunks.length > 20);
  assert.ok(chunks.every((chunk) => chunk.length <= 20));

  const reassembler = new FrameReassembler();
  const received = chunks.flatMap((chunk) => reassembler.push(chunk));
  assert.deepEqual(received, [message]);
});

test('two frames in one stream parse, and a stalled partial frame is dropped', () => {
  const reassembler = new FrameReassembler();
  const a = encodeFrames({ n: 1 }, 512)[0]!;
  const b = encodeFrames({ n: 2 }, 512)[0]!;
  assert.deepEqual(reassembler.push(Uint8Array.from([...a, ...b]), 1000), [{ n: 1 }, { n: 2 }]);
  reassembler.push(a.slice(0, 3), 2000);
  assert.deepEqual(reassembler.push(b, 9000), [{ n: 2 }]);
});

test('valid payloads are accepted and malformed ones are rejected', () => {
  assert.ok(parseSnapshot(snapshot()));
  assert.equal(parseSnapshot({ ...snapshot(), phase: 'exploding' }), null);
  assert.equal(parseSnapshot({ ...snapshot(), energyWh: 'a lot' }), null);
  assert.equal(parseSnapshot({ ...snapshot(), sessionOpen: undefined }), null);
  assert.equal(parseSnapshot({ ...snapshot(), ageMs: 'old' }), null);
  assert.equal(parseSnapshot(null), null);
  assert.equal(parseSnapshot([]), null);

  assert.ok(parseIdentity(identity));
  assert.equal(parseIdentity({ ...identity, chargerId: 5 }), null);

  assert.ok(parseResponse({ v: 1, id: 'a', cmd: 'GET_STATUS', ok: true }));
  assert.equal(parseResponse({ v: 1, id: 'a', cmd: 'GET_STATUS' }), null);
  assert.equal(parseResponse({ v: 1, id: 'a', cmd: 'GET_STATUS', ok: true, data: 'text' }), null);
});
