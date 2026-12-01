import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ago,
  backendSawOp,
  canStart,
  canStop,
  formatDuration,
  newKey,
  type PendingOp,
} from "../src/logic.ts";
import type { SessionView } from "../src/types.ts";

const fresh = {
  connectivity: "online",
  csmsIsOnline: true,
  lastOcppMessageAt: null,
  lastOcppMessageAgeS: 3,
  lastConnectedAt: null,
  staleAfterS: 150,
  note: "",
} as const;
const view = (over: Partial<SessionView> = {}): SessionView => ({
  chargerId: "cp001",
  evseId: 1,
  state: "preparing",
  stateReason: "",
  lastKnownState: "preparing",
  observedAt: null,
  freshness: fresh,
  session: null,
  lastCompleted: null,
  command: null,
  lastCommand: null,
  warnings: [],
  ...over,
});
const live = {
  transactionId: "t",
  remoteStartId: 1,
  startedAt: null,
  chargingState: "Charging",
  energyKwh: 0.1,
  lastEventAt: null,
  idToken: null,
  latestMeter: null,
};

test("start allowed only when EV connected (preparing/completed) and nothing unresolved", () => {
  assert.equal(canStart(view(), null, true).allowed, true);
  assert.equal(
    canStart(view({ state: "available" }), null, true).allowed,
    false,
  );
  assert.equal(
    canStart(view({ state: "charging", session: live }), null, true).allowed,
    false,
  );
  assert.equal(canStart(view({ state: "unknown" }), null, true).allowed, false);
  assert.equal(canStart(view(), null, false).allowed, false);
});

test("duplicate taps: an unresolved op or backend command disables start and stop", () => {
  const op: PendingOp = { kind: "start", key: "k", status: "in_flight" };
  assert.equal(canStart(view(), op, true).allowed, false);
  assert.equal(
    canStart(
      view({
        command: {
          requestId: "x",
          kind: "start",
          phase: "awaiting_evidence",
          remoteStartId: 1,
          transactionId: null,
          sentAt: "",
          deadline: "",
          detail: null,
        },
      }),
      null,
      true,
    ).allowed,
    false,
  );
  assert.equal(
    canStop(
      view({ state: "charging", session: live }),
      { ...op, kind: "stop", status: "uncertain" },
      true,
    ).allowed,
    false,
  );
  assert.equal(
    canStop(
      view({ state: "charging", session: live }),
      { ...op, status: "failed" },
      true,
    ).allowed,
    true,
  );
});

test("stop needs a live session and certain state", () => {
  assert.equal(canStop(view(), null, true).allowed, false);
  assert.equal(
    canStop(view({ state: "charging", session: live }), null, true).allowed,
    true,
  );
  assert.equal(
    canStop(view({ state: "stopping", session: live }), null, true).allowed,
    false,
  );
  assert.equal(
    canStop(view({ state: "unknown", session: live }), null, true).allowed,
    false,
  );
});

test("backend sees our op when its requestId matches the idempotency key", () => {
  const op: PendingOp = { kind: "start", key: "cb-1", status: "uncertain" };
  const cmd = {
    requestId: "cb-1",
    kind: "start",
    phase: "confirmed",
    remoteStartId: 1,
    transactionId: null,
    sentAt: "",
    deadline: "",
    detail: null,
  } as const;
  assert.equal(backendSawOp(op, view()), false);
  assert.equal(backendSawOp(op, view({ lastCommand: cmd })), true);
});

test("formatting helpers", () => {
  assert.equal(formatDuration(65_000), "1:05");
  assert.equal(formatDuration(3_725_000), "1:02:05");
  assert.equal(ago(null, 0), "—");
  assert.equal(ago(1000, 31_000), "30s ago");
  assert.ok(newKey().length >= 8 && newKey() !== newKey());
});
