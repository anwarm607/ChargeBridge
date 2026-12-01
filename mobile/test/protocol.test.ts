import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameReassembler, base64ToBytes, bytesToBase64, encodeFrames, utf8Decode, utf8Encode } from '../src/transport/ble/protocol.ts';

test('base64 and utf8 round trip', () => {
  const s = 'ChargeBridge ⚡ cp001 {"a":1}';
  const b = utf8Encode(s);
  assert.equal(utf8Decode(base64ToBytes(bytesToBase64(b))), s);
  assert.equal(bytesToBase64(utf8Encode('abc')), Buffer.from('abc').toString('base64'));
});

test('a message larger than the chunk size is fragmented and reassembled in order', () => {
  const msg = { v: 1, id: 'x', cmd: 'GET_STATUS', data: { pad: 'y'.repeat(500) } };
  const chunks = encodeFrames(msg, 20);
  assert.ok(chunks.length > 20);
  assert.ok(chunks.every((c) => c.length <= 20));
  const rx = new FrameReassembler();
  const out: unknown[] = [];
  for (const c of chunks) out.push(...rx.push(c));
  assert.deepEqual(out, [msg]);
});

test('two frames in one chunk stream, and a stalled partial frame is dropped', () => {
  const rx = new FrameReassembler();
  const a = encodeFrames({ n: 1 }, 512)[0]!;
  const b = encodeFrames({ n: 2 }, 512)[0]!;
  assert.deepEqual(rx.push(Uint8Array.from([...a, ...b]), 1000), [{ n: 1 }, { n: 2 }]);
  rx.push(a.slice(0, 3), 2000); // partial
  assert.deepEqual(rx.push(b, 9000), [{ n: 2 }]); // >3 s later: partial discarded, new frame parses
});
