import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GattChannel, type GattWritePort } from '../src/transport/ble/gattChannel.ts';
import { FrameReassembler, encodeFrames } from '../src/transport/ble/protocol.ts';
import { ApiError, NetworkError } from '../src/transport/ChargingTransport.ts';

class FakePort implements GattWritePort {
  readonly writes: Uint8Array[] = [];
  constructor(
    readonly maxWriteBytes: number,
    private readonly writeDelayMs = 0,
  ) {}
  async writeCommandChunk(chunk: Uint8Array): Promise<void> {
    if (this.writeDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.writeDelayMs));
    this.writes.push(chunk);
  }
}

const respondTo = (channel: GattChannel, id: string) => {
  const [frame] = encodeFrames({ v: 1, id, cmd: 'GET_STATUS', ok: true }, 512);
  channel.receiveResponseChunk(frame!);
};
const longMessage = (id: string) => ({ id, cmd: 'START_CHARGING' as const, padding: 'x'.repeat(120) });

test('chunks of concurrent requests are never interleaved', async () => {
  const port = new FakePort(20, 2);
  const channel = new GattChannel(port);

  const first = channel.request(longMessage('a'), 1000);
  const second = channel.request(longMessage('b'), 1000);
  await new Promise((resolve) => setTimeout(resolve, 150));
  respondTo(channel, 'a');
  respondTo(channel, 'b');
  await Promise.all([first, second]);

  // Reassembling the writes in the order they were sent must give two intact messages, a then b.
  const reassembler = new FrameReassembler();
  const messages = port.writes.flatMap((chunk) => reassembler.push(chunk)) as { id: string }[];
  assert.deepEqual(
    messages.map((m) => m.id),
    ['a', 'b'],
  );
  assert.ok(port.writes.length > 8, 'both messages were fragmented');
});

test('the logical request id is preserved on the wire and used to match the response', async () => {
  const port = new FakePort(512);
  const channel = new GattChannel(port);

  const pending = channel.request({ id: 'cb-logical-42', cmd: 'START_CHARGING' }, 1000);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const [sent] = new FrameReassembler().push(port.writes[0]!) as { id: string; cmd: string }[];
  assert.equal(sent?.id, 'cb-logical-42');

  respondTo(channel, 'someone-else'); // a response with another id must not resolve it
  respondTo(channel, 'cb-logical-42');
  assert.equal((await pending).id, 'cb-logical-42');
});

test('a second request with the same id is refused while the first is in flight', async () => {
  const channel = new GattChannel(new FakePort(512));
  const first = channel.request({ id: 'dup', cmd: 'GET_STATUS' }, 1000);
  await assert.rejects(
    channel.request({ id: 'dup', cmd: 'GET_STATUS' }, 1000),
    (error: unknown) => error instanceof ApiError && error.code === 'duplicate_request_id',
  );
  respondTo(channel, 'dup');
  await first;
});

test('closing the channel fails queued and in-flight requests and refuses new ones', async () => {
  const channel = new GattChannel(new FakePort(20, 20));
  const inFlight = channel.request(longMessage('one'), 5000);
  const queued = channel.request(longMessage('two'), 5000);
  const settled = Promise.allSettled([inFlight, queued]);

  await new Promise((resolve) => setTimeout(resolve, 30));
  channel.close(new NetworkError('link lost'));

  const results = await settled;
  assert.ok(results.every((result) => result.status === 'rejected'));
  await assert.rejects(channel.request({ id: 'three', cmd: 'GET_STATUS' }, 1000), /link lost/);
});

test('a missing response is reported as an uncertain outcome after the timeout', async () => {
  const channel = new GattChannel(new FakePort(512));
  await assert.rejects(
    channel.request({ id: 'slow', cmd: 'GET_STATUS' }, 30),
    (error: unknown) => error instanceof NetworkError,
  );
});

test('a failed write is reported as uncertain and does not block later requests', async () => {
  let failNext = true;
  const writes: number[] = [];
  const channel = new GattChannel({
    maxWriteBytes: 512,
    async writeCommandChunk(chunk) {
      if (failNext) {
        failNext = false;
        throw new Error('gatt error');
      }
      writes.push(chunk.length);
    },
  });
  await assert.rejects(
    channel.request({ id: 'bad', cmd: 'GET_STATUS' }, 1000),
    (error: unknown) => error instanceof NetworkError,
  );
  const next = channel.request({ id: 'good', cmd: 'GET_STATUS' }, 1000);
  await new Promise((resolve) => setTimeout(resolve, 10));
  respondTo(channel, 'good');
  await next;
  assert.equal(writes.length, 1);
});

test('one deadline covers queued writes: a request stuck behind a slow write is cancelled and never writes', async () => {
  const port = new FakePort(20, 40); // each chunk takes 40 ms
  const channel = new GattChannel(port);
  const slow = channel.request(longMessage('slow'), 5000); // ~7 chunks, about 280 ms of writing
  const waiting = channel.request({ id: 'waiting', cmd: 'GET_STATUS' }, 100);

  // It never reached the wire, so the command definitely did not run.
  await assert.rejects(waiting, (error: unknown) => error instanceof ApiError && error.code === 'write_not_started');
  respondTo(channel, 'slow');
  await slow;
  await new Promise((resolve) => setTimeout(resolve, 400)); // let the slow message finish writing

  const reassembler = new FrameReassembler();
  const sent = port.writes.flatMap((chunk) => reassembler.push(chunk)) as { id: string }[];
  assert.deepEqual(
    sent.map((message) => message.id),
    ['slow'],
  ); // the cancelled request was never written
});

test('a deadline that passes mid-message stops the remaining writes and reports an uncertain outcome', async () => {
  const port = new FakePort(20, 40);
  const channel = new GattChannel(port);

  await assert.rejects(channel.request(longMessage('partial'), 100), (error: unknown) => error instanceof NetworkError);
  const writtenAtTimeout = port.writes.length;
  await new Promise((resolve) => setTimeout(resolve, 200));
  // The one native write that was already in flight may still complete, but no further chunk is started.
  assert.ok(port.writes.length <= writtenAtTimeout + 1, 'no obsolete writes after the request was cancelled');
  assert.ok(port.writes.length >= 1 && port.writes.length < 8);
});
