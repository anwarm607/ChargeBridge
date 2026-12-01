# BLE protocol (v1)

The contract between the mobile app and the BLE gateway. The phone is the BLE **central** (it scans and connects). The
macOS gateway is the BLE **peripheral** (it advertises and serves data) and stands in for the Bluetooth interface of a
charger. The gateway holds no charging logic: it forwards commands to EVerest's MQTT API and reports what EVerest
publishes. Where this fits in the system is described in [ARCHITECTURE.md](ARCHITECTURE.md).

## GATT layout

GATT (Generic Attribute Profile) organizes a peripheral's data as a service containing characteristics that can be read,
written or subscribed to.

```mermaid
flowchart LR
    Phone["Android phone<br/>BLE central<br/>react-native-ble-plx"]

    subgraph gateway["macOS gateway"]
        direction TB
        subgraph service["GATT service 6E5A0001"]
            Id["Identity 6E5A0002<br/>read"]
            Cmd["Command 6E5A0003<br/>write with response"]
            Resp["Response 6E5A0004<br/>notify"]
            Stat["Status 6E5A0005<br/>read, notify"]
        end
    end

    Phone -->|"read once after connect"| Id
    Phone -->|"framed JSON command"| Cmd
    Resp -->|"framed reply, same id"| Phone
    Stat -->|"telemetry on change,<br/>at least every 2 s"| Phone

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    class Phone app
    class Id,Cmd,Resp,Stat local
    style gateway fill:none,stroke:#94a3b8
    style service fill:none,stroke:#0f766e
```

The phone starts every read and write. The gateway sends notifications on its own once the phone has subscribed. A
**Response** answers one specific command and carries that command's `id`. A **Status** notification is unrequested
telemetry: EVerest's current state, sent whenever it changes and at least every 2 s whether or not a command was made.

| Item | UUID | Properties |
|---|---|---|
| Service | `6E5A0001-5C1B-4B7E-9D2A-0CB1D6E0F001` | Primary, advertised with local name `CB-<chargerId>` |
| Identity | `6E5A0002-5C1B-4B7E-9D2A-0CB1D6E0F001` | Read |
| Command | `6E5A0003-5C1B-4B7E-9D2A-0CB1D6E0F001` | Write with response |
| Response | `6E5A0004-5C1B-4B7E-9D2A-0CB1D6E0F001` | Notify |
| Status | `6E5A0005-5C1B-4B7E-9D2A-0CB1D6E0F001` | Read, notify |

## Discovery and identity verification

```mermaid
flowchart TB
    Scan["Scan for the service UUID, up to 12 s<br/>(1.5 s more after the first match)<br/>no advertiser: error, no charger found"] --> Rank["Rank by signal strength<br/>skip peripherals already rejected"]
    Rank --> Next["Take the next candidate"]
    Next -->|"none left"| NoneOk["Error: none accepted,<br/>last reason reported"]
    Next --> Conn["Connect, 10 s timeout<br/>request MTU 247"]
    Conn --> Disc["Discover services"]
    Disc --> Read["Read Identity"]
    Read --> Check{"Valid identity,<br/>protocol 1, chargerId cp001?"}
    Check -->|"yes"| Accept["Accept: subscribe to<br/>Response and Status"]
    Conn -->|"connection failure"| Reject
    Disc -->|"service discovery failure"| Reject
    Read -->|"identity read failure"| Reject
    Check -->|"invalid identity response"| Reject
    Check -->|"protocol version mismatch"| Reject
    Check -->|"charger ID mismatch"| Reject
    Reject["Reject candidate:<br/>remember its id, disconnect"] --> Next

    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    classDef fail fill:#fee2e2,stroke:#b91c1c,color:#0f172a
    class Scan,Rank,Next,Conn,Disc,Read,Check local
    class Accept ok
    class Reject,NoneOk fail
```

Several peripherals can advertise the same service UUID, so the app does not take the first one it sees. Only one
peripheral is connected at a time: a failure at any stage disconnects that candidate, remembers its id so later scans skip
it, and only then tries the next. If every candidate fails, the app reports how many it found and the last reason.

A Bluetooth address is not a stable identity: Android may randomize it, iOS never exposes it, and anyone can advertise any
name. The app therefore decides on the identity the peripheral reports. **This is identity verification, not
authentication.** Any device can advertise this service and claim to be `cp001`; proving it would need a cryptographic
check, which is not implemented.

Identity read result:

```json
{"v":1,"protocol":1,"chargerId":"cp001","evseId":1,"name":"ChargeBridge cp001 (macOS gateway)","gateway":"0.5.0","instance":"<uuid, new per gateway start>","auth":"none (POC: no BLE pairing, no device authentication)"}
```

## Framing and fragmentation

Messages are UTF-8 JSON. On the Command, Response and Status notifications, each message is framed as a two-byte big-endian
length followed by the JSON bytes, then split into chunks that fit one BLE write or notification. Reads of Identity and
Status return the raw JSON with no length prefix.

Example with a 600-byte JSON message and 244-byte chunks:

```mermaid
flowchart TB
    Json["UTF-8 JSON payload<br/>600 bytes"] --> Prefix["Add 2-byte big-endian length prefix 0x0258<br/>framed message: 602 bytes"]
    Prefix --> Frag["Fragment into chunks of at most 244 bytes<br/>244 + 244 + 114"]
    Frag --> W1["Write chunk 1 (244 bytes)<br/>wait for the write to complete"]
    W1 --> W2["Write chunk 2 (244 bytes)<br/>wait for the write to complete"]
    W2 --> W3["Write chunk 3 (114 bytes)<br/>wait for the write to complete"]
    W3 --> Re["Receiver reassembles<br/>until 602 bytes have arrived"]
    Re --> Parse["Parse the JSON<br/>match the response to its request id"]

    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    class Json,Prefix,Frag,W1,W2,W3,Re local
    class Parse ok
```

600 is `0x0258`, so the prefix is `0x02 0x58`. 2 + 600 = 602 bytes, split as 244 + 244 + 114. The chunks are sent one
after another, never in parallel. `GattChannel` serializes writes, so the chunks of one message finish before the next
message's chunks start, and chunks from two messages are never interleaved.

- **Chunk size.** The app writes at most `MTU - 3` bytes per chunk (3 bytes are the ATT header), and never less than
  20. It requests an MTU of 247; the test phone negotiated 247, giving 244-byte chunks. Other phones may negotiate a
  smaller MTU, and the chunk size follows. The gateway uses the size the central allows for notifications
  (`maximumUpdateValueLength`, 244 in testing).
- **Reassembly.** The receiver reads the length, waits until that many bytes have arrived, then parses the JSON. A partial
  frame that stalls for 3 s is dropped. A length of 0 or more than 4096 is treated as corrupt and the buffer is cleared.
- **Why the app needs `GattChannel` and `FrameReassembler`.** If two requests wrote chunks at the same time, the gateway
  would interleave them and reassemble garbage. `GattChannel` writes one message at a time, matches each Response to the
  waiting request by `id`, and applies one deadline to the whole request (queue time, every write and the reply). When the
  link closes, every waiting request fails at once. `FrameReassembler` rebuilds whole messages from notification chunks.

## Commands

Write a request to Command; the reply arrives on Response.

Request: `{"v":1,"id":"<unique id>","cmd":"<COMMAND>","token":"<optional hex>"}`

Response: `{"v":1,"id","cmd","ok":true|false,"error"?,"detail"?,"data"?}`

| `cmd` | Effect | Response |
|---|---|---|
| `GET_DEVICE_INFO` | None | `data` is the identity |
| `GET_STATUS` | None | `data` is a status snapshot |
| `GET_ACTIVE_SESSION` | None | `data` is a status snapshot plus `active` |
| `START_CHARGING` | Publishes the token to `everest_api/dummy_token_provider/cmd/provide` as `{"id_token":{"value":"CB000001","type":"ISO14443"},"authorization_type":"RFID","connectors":[1]}` | `ok` only if EVerest leaves `AuthRequired` within 7 s, meaning it accepted the token. Otherwise `NOT_AUTHORIZED`. **Not** proof of charging |
| `STOP_CHARGING` | Publishes an empty message to `everest_api/evse_manager_1/cmd/stop_charging` | `ok` when EVerest leaves the active states within 8 s, otherwise `NOT_CONFIRMED` |

The app waits up to 15 s for a start or stop reply and 12 s for other requests.

**Request ids correlate; they do not de-duplicate.** The gateway copies the request `id` into the response and does not
store it. Its only protection against repeated commands is based on command kind, time and session state:

- A second `START_CHARGING` or `STOP_CHARGING` within 12 s of one of the same kind is refused with `COMMAND_IN_PROGRESS`.
- A start while a session is open is refused with `ALREADY_ACTIVE`; a stop with no open session with `NO_ACTIVE_SESSION`.

A late duplicate outside those rules could act again. For that reason the app never re-sends a BLE command whose outcome
is unknown.

The optional `token` must be 8 or 14 hex characters; without it the gateway uses its configured token. EVerest, not the
gateway, decides whether the token is authorized.

| Error | Meaning |
|---|---|
| `INVALID_REQUEST` | The message is not `{v:1,id,cmd}` |
| `UNSUPPORTED_COMMAND` | Unknown `cmd` |
| `CHARGER_UNAVAILABLE` | The gateway has no MQTT link to EVerest |
| `NO_EV_READY` | EVerest is not in `AuthRequired` (no vehicle waiting for authorization) |
| `ALREADY_ACTIVE` | A session is already open |
| `COMMAND_IN_PROGRESS` | A command of the same kind was sent less than 12 s ago |
| `INVALID_TOKEN` | The token is not 8 or 14 hex characters |
| `NOT_AUTHORIZED` | EVerest stayed in `AuthRequired` for 7 s. Inferred from its state, because the MQTT API publishes no explicit result |
| `NO_ACTIVE_SESSION` | Stop with no open session |
| `NOT_CONFIRMED` | EVerest still reported an active state 8 s after stop |

## Status snapshot

Returned by a Status read, sent as Status notifications, and used as `data` in the `GET_*` responses.

```json
{"v":1,"chargerId":"cp001","t":1796090217123,"phase":"charging","evState":"Charging","ocpp":"disconnected","mqtt":true,
 "energyWh":138,"powerW":10690,"durationS":48,"energyScope":"current","sessionOpen":true,"ageMs":420,
 "localSessionId":"L-1796090217-4efa","localSessionStartedAt":1796090217000}
```

| EVerest `session_info.state` | `phase` |
|---|---|
| `Unplugged` | `available` |
| `AuthRequired` | `ready` |
| `Preparing`, `WaitingForEnergy` | `starting` |
| `Charging` | `charging` |
| `ChargingPausedEV` | `paused` |
| `FinishedEVSE`, `FinishedEV`, `ChargingPausedEVSE` | `ended` |
| `Faulted`, `Disabled` | `faulted` |
| No MQTT link | `gateway_offline` |
| Anything else | `unknown` |

- `energyScope` is `previous` before a new session starts, because EVerest still reports the last session's energy.
- `ocpp` mirrors `everest_api/ocpp/var/connection_status`. `mqtt` says whether the gateway is connected to the broker.
- `ageMs` is the age of the last `session_info` message, so the app can tell a live link carrying old data from fresh data.
- `localSessionId` is generated by the gateway when it sees a session start. It is a local correlation id held in memory,
  not the OCPP transaction id, which the MQTT API does not expose. A gateway restart loses it.

The app checks every identity, response and snapshot at runtime and ignores messages with missing or wrongly typed fields.

## MQTT mapping

Subscribed: `everest_api/evse_manager_1/var/session_info`, `everest_api/evse_manager_1/var/powermeter`,
`everest_api/ocpp/var/connection_status`.

Published: `everest_api/dummy_token_provider/cmd/provide`, `everest_api/evse_manager_1/cmd/stop_charging`.

Payloads are listed in [ARCHITECTURE.md](ARCHITECTURE.md#everest-local-mqtt-interface).

## Disconnects

Charging belongs to EVerest, so a BLE disconnect does not stop it. The gateway logs the unsubscribe and keeps its MQTT link.
On reconnect the app verifies the identity again and calls `GET_ACTIVE_SESSION` to recover the state. The recovery sequence
is in [ARCHITECTURE.md](ARCHITECTURE.md#session-recovery-after-the-app-closes-or-the-ble-link-drops).

## Security limitations

Not implemented: BLE pairing or encryption, device or user authentication, replay protection, rate limiting. Any BLE
device in range can read the status and send start or stop. Bluetooth addresses and the gateway `instance` value are not
stable identities. A production design would need authenticated, encrypted links (for example LE Secure Connections or an
application-level signed challenge), protected credentials and replay protection.
