# M3 report: minimal application backend

Date: 2026-12-01. **Status: all 11 runtime checks passed on the final runs**, after two real bugs found
and fixed during verification (§6). The backend is `server/` (Fastify 5, TypeScript, zod). The React
Native app, BLE and any local charger gateway are not implemented. Nothing is committed; M2 was
committed as `484e8be` and tagged `m2-verified` (not pushed).

## 1. Design in one paragraph

The backend is a cloud-transport facade. **Commands** go to the CitrineOS REST API
(`POST /ocpp/2.0.1/evdriver/requestStartTransaction` and `requestStopTransaction`, with a dev JWT from
`POST /dev/token` that is cached, renewed 60 s before expiry and retried once on a 401; it is never
returned by any route). **Reads** go to CitrineOS's Hasura GraphQL endpoint (the same data layer CitrineOS's
own operator UI reads): stations, connector status, StatusNotifications history, transactions, events and
meter values. The CitrineOS REST API has no list or lookup endpoints for these, so Hasura is the only
verified read path. The backend never talks to EVerest MQTT. State is **derived** from what CitrineOS
recorded, never from the fact that a command was accepted.

Files: `server/src/{config,citrineos,normalize,charging,routes,index,types}.ts`, 12 unit tests in
`server/test/normalize.test.ts`, and scripts `server/scripts/{smoke.sh,orphan-test.sh,ws-capture.mjs,hang-mock.mjs}`.

## 2. Event interface investigation

CitrineOS offers `POST /ocpprouter/subscription` (webhook: `url`, `onMessage`, `onConnect`, `onClose`,
`messageRegexFilter`, per station; `GET` returns `[]`). I did not use it: CitrineOS runs inside the Colima
VM, so a webhook needs the backend reachable from there, which conflicts with the localhost-only default.
RabbitMQ was not attempted. **Result: the WebSocket carries polled updates** (`source:"poll"` on every
frame). One shared loop polls every 2 s (1 s while a command is pending), independent of the number of
clients. I did not test the webhook endpoint's delivery, only that it exists.

## 3. State derivation rules (what "authoritative evidence" means)

| State | Evidence required |
|---|---|
| `charging` | A live transaction whose `chargingState` is `Charging` |
| `starting` | Start command pending (or a live transaction not yet `Charging`) |
| `stopping` | Stop pending and the transaction is still active |
| `completed` | Last transaction ended while the connector is still Occupied after it, **and** charging was observed |
| `preparing` | Connector Occupied (EV plugged in) with no live transaction; or a live transaction that is not charging |
| `available` | Connector Available and no live transaction |
| `faulted` | Connector Faulted or Unavailable |
| `unknown` | Charger offline or stale (no OCPP message for more than 150 s), or CitrineOS data unreachable. The data still gives `lastKnownState` |

A **live** transaction is a CSMS-active one that no later status contradicts. A transaction CitrineOS flags
active is **orphaned** if, after its last event, the charger reported this EVSE as anything other than
Occupied for more than 10 s (10 s tolerance for the race with the final event). The StatusNotifications
history is used, not just the latest row (see §6, bug 1).

Commands: all start and stop calls run through one per-charger lock. A second start or stop while one is
unresolved gets `409`. A request timeout (no reply from CitrineOS after the request left) is `uncertain`: it
blocks new commands until evidence appears or the deadline passes, then ends as `unconfirmed` and the state
is reconciled from the data. Authentication failure or connection refused means nothing was sent, so the
command is `failed` immediately. `Idempotency-Key` replays the stored response for 10 minutes; **the store is in
memory only and is not a persistent exactly-once guarantee.** Correlation: the backend generates the OCPP
`remoteStartId`, and the `transactionId` is filled in only when CitrineOS stores a transaction with that
`remoteStartId`. The two IDs are never conflated or guessed.

Deduplication: events are unique by `chargerId:transactionId:seqNo`. Identical duplicates are dropped and
counted. Rows with the same identity but different content are kept as the first row, flagged
`conflict:true` and listed in `duplicates.conflicts` (never silently discarded). Meter rows are merged by
timestamp and context; a conflict is flagged only when two non-null values for the same measurand disagree.
The WebSocket never emits the same event identity twice.

## 4. Runtime verification (final runs)

Stack: CitrineOS v2.1.0 and EVerest as left by M2. Backend on `127.0.0.1:4000`.
`./server/scripts/smoke.sh` final run: **ALL PASS**. Excerpts:

| # | Check | Observed |
|---|---|---|
| 1 | Health | `GET /health` `status: ok` |
| 2 | Discovery | `GET /chargers` returned `cp001` (EVerestVendor EVerestModel, ocpp2.0.1) |
| 3 | Status | `state=available connector=Available connectivity=online age=6s` |
| 4 | Start reaches CitrineOS and EVerest | `POST /start` returned `202`, `phase: awaiting_evidence`, `state: starting`. CitrineOS recorded `TransactionEvent Started` with `triggerReason: RemoteStart` and `remoteStartId 1796086675`, so the command reached the charger and EVerest acted on it |
| 5 | Actual charging | State stayed `starting` until the transaction showed `chargingState=Charging`, then `charging`. Command phase `confirmed` |
| 6 | Transaction and meter values | `session.transactionId=0b37c4db-d2e5-457e-aaa8-8a4353ff3aa7`, `remoteStartId` equals the one we sent, `energyKwh=0.349`, `latestMeter: 349 Wh, 16.02 A, 222.3 V, 10689 W` |
| 7 | Stop | `POST /stop` returned `202`, state `stopping`, then `completed` |
| 8 | Completed transaction | `assessment=ended csmsIsActive=False stoppedReason=Remote kWh=0.353`, events seqNo 0 to 3 `Started, Updated, Updated, Ended`, 6 deduplicated meter readings from `Transaction.Begin 0 Wh` to `Transaction.End 353 Wh` |
| 9 | WebSocket | 24 frames (`session.updated` 8, `charger.updated` 6, `command.updated` 5, `transaction.event` 4, `snapshot` 1), all `source:"poll"`. Session states seen: `available -> preparing -> starting -> charging -> stopping -> completed -> available`. The 4 `transaction.event` keys were unique |
| 10 | Orphan | See below |
| 11 | Duplicates | Transaction `c7c3c7d2-1d1a-463c-9bc4-4b771f87f7f8` (the M2 replay): `GET /transactions/…` returned 3 events with unique seqNo, `duplicateRows: 3`. The WebSocket pushed each event identity at most once (4 keys, 4 unique) |

Also verified: a second start while one was pending got `409 command_in_progress`; the same
`Idempotency-Key` returned the identical body with `idempotent-replay: true`; a stop with nothing live got
`409 no_live_session`; diagnostics contain no JWT (`grep eyJ` returns 0).

**Orphan (check 10), two live situations.**
1. The M2 orphan `55bd9778-3978-404e-a069-978723082c58` (CSMS `isActive=true`): while it existed,
   `GET /chargers/cp001/session` returned `state: available`, `session: null` and a warning
   `orphaned_transaction` ("charger reported the connector Available at 00:26:32, after the last transaction
   event (00:25:18)"). `/diagnostics` listed it under `orphanedTransactions`.
2. `./server/scripts/orphan-test.sh` (all PASS) recreates the case: a real session started through the API, the charger
   container restarted mid-session. Afterwards CSMS flag `True`, assessment `orphaned`, `session: null`,
   state `available`. It then plugged in a **new EV** (connector Occupied again), and the state became
   `preparing`, not `charging`, with the orphan still flagged; `stop` returned `409`.

**Stale and offline charger (live, `isolate.sh on`).** The charger's last message was already 59 s old when
isolated. The app reported `available/online` until `t+91s`, then `unknown/stale` at `t+96s` (age 155 s),
then `unknown/offline` at `t+116s` when CitrineOS finally set `isOnline=false`. The session view said
`unknown`, `lastKnownState: available`, warning `charger_offline`. After restore it returned to
`available/online` within 36 s. So the app does not claim immediate disconnect detection: it reports
`unknown` about 150 s after the last OCPP message, and the freshness fields are exposed.

**Timeout handling (live, mock).** A fake CitrineOS (`hang-mock.mjs`) issued a JWT but never answered the
command, with a second backend on port 4001. `POST /start` returned `202` with `phase: uncertain`, state
`starting`; a second start got `409 outcome_uncertain`; after the 10 s deadline the command ended
`unconfirmed`, the state returned to `preparing`, and a new start was allowed. The real stack was not
touched. This is a test fixture, not part of the product.

## 5. Findings about CitrineOS behavior

1. **An orphaned transaction blocks the same token.** With the M2 orphan active, a new start with
   `CB000001` was answered by CitrineOS with `TransactionEvent` reply `idTokenInfo.status: ConcurrentTx`, and
   the charger ended the new transaction at once (`stoppedReason: DeAuthorized`, 0 kWh). This reproduced twice
   (transactions `e67c38d8` and `cd5187f8`). CitrineOS then set the orphan `isActive=false` by itself
   (no `Ended` event, no `endTime`, no `stoppedReason`), and the retry worked. The app: warns in the start
   response (`orphaned_transaction_may_block_start`), reports the first attempt as `failed` with the reason
   (a plain `completed` would have been wrong; `completed` now requires that charging was observed), and
   the retry succeeded (checked in `orphan-test.sh` step 5). I never closed or edited the orphan.
2. `success: true` from the CitrineOS command API means only that the OCPP call was sent. Whether the
   charger answered `Accepted` is visible in `OCPPMessages`, which Hasura does not expose, so the backend
   relies on transaction evidence instead.
3. Meter data reaches CitrineOS only when the charger reports it. The charger is configured with
   `SampledDataCtrlr.TxUpdatedInterval=120` and `AlignedDataCtrlr.Interval=900`, so for the first ~2 minutes of
   a session the cloud only has the initial 0 Wh reading. The smoke test waits up to 170 s for the first
   non-zero reading (two failed runs before I understood this). I did not change the charger configuration.
4. After a restart, boot-time `StatusNotification Available` is what proves an orphan; the data has no
   other signal.

## 6. Bugs found while verifying (both fixed, with unit tests)

1. **Orphan reappeared as "charging" when a new EV plugged in.** The first rule compared only the latest
   connector row. After the new plug-in the connector was `Occupied` again, so the orphan was assessed live,
   the state showed `charging`, and a stop went to the charger (answered `Rejected`). Found by the first
   smoke run. Fix: use the StatusNotification history (§3).
2. **Meter conflict false positive.** Two rows with the same timestamp and different measurand subsets were
   flagged as a conflict. Fixed by merging and flagging only real disagreement.

Other test-run issues: a failed start that ended with `DeAuthorized` was first settled as `confirmed` and the
state `completed` (fixed, §5.1); a simulator plug-in right after an unplug was sometimes ignored
(`orphan-test.sh` retries once); the smoke script's meter check needed to wait for the 120 s interval.

## 7. How the checks are run

| Command | What it covers |
|---|---|
| `cd server && npm test` | 12 unit tests (dedupe and conflict, meter merge, orphan rules, state derivation, stale and offline) |
| `./server/scripts/smoke.sh` | Checks 1 to 11 (about 4 min). Last result: ALL PASS |
| `./server/scripts/orphan-test.sh` | Disruptive: restarts the charger. Last result: ALL PASS |

## 8. Unresolved issues and limitations

1. **No authentication** on the application API, and Hasura has no admin secret (dev stack, localhost only).
   The dev JWT endpoint is development-only, so the backend does not work against a production CitrineOS.
2. The one-charger, one-EVSE, one-token setup is fixed by configuration. There is no user model.
3. Idempotency is in memory only. A backend restart loses the keys and any pending command, though the
   state is reconciled from CitrineOS on the next poll.
4. A start can legitimately take as long as the EV needs to plug in. After 150 s with no evidence it ends
   `unconfirmed`, but the charger may still have a pending authorization. The next start then sends a new
   command.
5. The cloud view is delayed by polling (2 s), CitrineOS ingestion and the charger's reporting interval
   (2 minutes for meter updates). During a charger outage or while offline charging, the app can only say `unknown`.
6. Orphans are detected only from a contradicting status after the last event. An orphan whose charger
   never reports a later status stays `live` until something else does.
7. WebSocket messages are not buffered or replayed, and there is no WebSocket authentication.
8. `completed` lasts until the EV is unplugged or a new transaction starts.
9. Only the 10 most recent transactions are considered for state and the list (`limit` up to 50 applies to
   the returned list, not to the polled window), and `GET /transactions/:id` reads from CitrineOS on each call.
10. The simulator's EV and the offline path (BLE, local MQTT) are not part of this backend. The backend
    does not know about sessions that were started and completed offline until the charger syncs them.
11. The verification runs created several ended test transactions in CitrineOS (they remain as history). None
    is open; the M2 orphan was closed by CitrineOS itself (finding 1).

## 9. Final state

Backend running on `127.0.0.1:4000` (started with `npm run dev`). CitrineOS and EVerest are up, charger
`connected`, EV unplugged, state `available`, no open transactions. Nothing committed. `server/node_modules`
and `.env` are git-ignored.

## 10. Recommended next step (M4)

Before the mobile app: decide whether the app talks to this backend over the LAN for the cloud path and what
protects it (a shared secret header is enough for the POC). Then build the Expo app against §4's contracts
(discovery, `session`, start, stop, history and the WebSocket), with a polling fallback, before adding BLE.
