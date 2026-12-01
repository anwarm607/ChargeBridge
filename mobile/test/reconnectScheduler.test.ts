import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReconnectScheduler } from '../src/transport/ble/reconnectScheduler.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a failed attempt always schedules the next one until an attempt succeeds', async () => {
  const attempts: number[] = [];
  const scheduler = new ReconnectScheduler({
    delaysMs: [5, 5, 5, 5],
    attempt: async (attemptNumber) => {
      attempts.push(attemptNumber);
      if (attemptNumber < 3) throw new Error('still down');
    },
    onExhausted: () => assert.fail('should not give up'),
  });

  scheduler.start();
  await wait(100);
  assert.deepEqual(attempts, [1, 2, 3]); // two failures, then success, then it stops
});

test('it gives up after the last delay', async () => {
  let exhaustedAfter = -1;
  const scheduler = new ReconnectScheduler({
    delaysMs: [5, 5],
    attempt: async () => {
      throw new Error('down');
    },
    onExhausted: (attempts) => {
      exhaustedAfter = attempts;
    },
  });
  scheduler.start();
  await wait(100);
  assert.equal(exhaustedAfter, 2);
});

test('cancel stops further attempts, including one scheduled after a running attempt fails', async () => {
  let attempts = 0;
  const scheduler = new ReconnectScheduler({
    delaysMs: [5, 5, 5],
    attempt: async () => {
      attempts += 1;
      await wait(20);
      throw new Error('down');
    },
    onExhausted: () => undefined,
  });
  scheduler.start();
  await wait(15); // the first attempt is running
  scheduler.cancel();
  await wait(100);
  assert.equal(attempts, 1);
});

test('start does nothing while an attempt is already waiting or running', async () => {
  let attempts = 0;
  const scheduler = new ReconnectScheduler({
    delaysMs: [20],
    attempt: async () => {
      attempts += 1;
    },
    onExhausted: () => undefined,
  });
  scheduler.start();
  scheduler.start();
  await wait(80);
  assert.equal(attempts, 1);
});
