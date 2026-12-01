// BLE protocol shared with the macOS gateway (see docs/BLE-PROTOCOL.md). Messages are JSON, framed as
// [u16 big-endian length][UTF-8 payload] and split into chunks that fit the negotiated MTU.

export const PROTOCOL_VERSION = 1;
export const SERVICE_UUID = '6e5a0001-5c1b-4b7e-9d2a-0cb1d6e0f001';
export const IDENTITY_UUID = '6e5a0002-5c1b-4b7e-9d2a-0cb1d6e0f001'; // read
export const COMMAND_UUID = '6e5a0003-5c1b-4b7e-9d2a-0cb1d6e0f001'; // write with response
export const RESPONSE_UUID = '6e5a0004-5c1b-4b7e-9d2a-0cb1d6e0f001'; // notify
export const STATUS_UUID = '6e5a0005-5c1b-4b7e-9d2a-0cb1d6e0f001'; // read + notify

export type BleCommand = 'GET_DEVICE_INFO' | 'GET_STATUS' | 'GET_ACTIVE_SESSION' | 'START_CHARGING' | 'STOP_CHARGING';

export interface BleIdentity {
  v: number;
  protocol: number;
  chargerId: string;
  evseId: number;
  name: string;
  gateway: string;
  instance: string;
  auth: string;
}

export interface BleSnapshot {
  v: number;
  chargerId: string;
  t: number;
  phase:
    'available' | 'ready' | 'starting' | 'charging' | 'paused' | 'ended' | 'faulted' | 'gateway_offline' | 'unknown';
  evState: string;
  ocpp: string;
  mqtt: boolean;
  energyWh: number;
  powerW: number;
  durationS: number;
  energyScope: 'current' | 'previous';
  sessionOpen: boolean;
  ageMs?: number;
  localSessionId?: string;
  localSessionStartedAt?: number;
  active?: boolean;
}

export interface BleResponse {
  v: number;
  id: string;
  cmd: string;
  ok: boolean;
  error?: string;
  detail?: string;
  data?: Record<string, unknown>;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Hermes and the React Native runtime do not provide Buffer, so the few conversions BLE needs are written out here.
export function bytesToBase64(bytes: Uint8Array): string {
  let encoded = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const threeBytes = (bytes[index]! << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const hasSecondByte = index + 1 < bytes.length;
    const hasThirdByte = index + 2 < bytes.length;
    encoded +=
      BASE64_ALPHABET[(threeBytes >> 18) & 63]! +
      BASE64_ALPHABET[(threeBytes >> 12) & 63]! +
      (hasSecondByte ? BASE64_ALPHABET[(threeBytes >> 6) & 63]! : '=') +
      (hasThirdByte ? BASE64_ALPHABET[threeBytes & 63]! : '=');
  }
  return encoded;
}

export function base64ToBytes(encoded: string): Uint8Array {
  const withoutPadding = encoded.replace(/=+$/, '');
  const bytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  for (const character of withoutPadding) {
    const sextet = BASE64_ALPHABET.indexOf(character);
    if (sextet < 0) continue;
    bitBuffer = (bitBuffer << 6) | sextet;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((bitBuffer >> bitCount) & 255);
    }
  }
  return new Uint8Array(bytes);
}

export function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of unescape(encodeURIComponent(text))) bytes.push(character.charCodeAt(0));
  return new Uint8Array(bytes);
}

export function utf8Decode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  try {
    return decodeURIComponent(escape(binary));
  } catch {
    return binary;
  }
}

/** Frame a message and split it into chunks of at most `chunkSize` bytes. */
export function encodeFrames(message: unknown, chunkSize: number): Uint8Array[] {
  const body = utf8Encode(JSON.stringify(message));
  const framed = new Uint8Array(2 + body.length);
  framed[0] = body.length >> 8;
  framed[1] = body.length & 255;
  framed.set(body, 2);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < framed.length; offset += chunkSize) {
    chunks.push(framed.slice(offset, offset + chunkSize));
  }
  return chunks;
}

/** Reassembles framed messages from a stream of notification chunks. Drops stale partial data. */
export class FrameReassembler {
  private buf: number[] = [];
  private lastAt = 0;
  push(chunk: Uint8Array, now = Date.now()): unknown[] {
    if (this.buf.length > 0 && now - this.lastAt > 3000) this.buf = []; // resync after a stalled partial frame
    this.lastAt = now;
    for (const x of chunk) this.buf.push(x);
    const out: unknown[] = [];
    while (this.buf.length >= 2) {
      const len = (this.buf[0]! << 8) | this.buf[1]!;
      if (len === 0 || len > 4096) {
        this.buf = [];
        break;
      }
      if (this.buf.length < 2 + len) break;
      const body = Uint8Array.from(this.buf.slice(2, 2 + len));
      this.buf = this.buf.slice(2 + len);
      try {
        out.push(JSON.parse(utf8Decode(body)));
      } catch {
        /* skip malformed frame */
      }
    }
    return out;
  }
}

// ------------------------------------------------------------ runtime validation ---
// Data from a BLE peripheral is untrusted input: check the fields the app relies on before using them.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isOptional = (value: unknown, check: (v: unknown) => boolean): boolean => value === undefined || check(value);

const SNAPSHOT_PHASES: readonly BleSnapshot['phase'][] = [
  'available',
  'ready',
  'starting',
  'charging',
  'paused',
  'ended',
  'faulted',
  'gateway_offline',
  'unknown',
];

export function parseIdentity(value: unknown): BleIdentity | null {
  if (!isRecord(value)) return null;
  const hasRequiredFields =
    isNumber(value.v) &&
    isNumber(value.protocol) &&
    isString(value.chargerId) &&
    isNumber(value.evseId) &&
    isString(value.name) &&
    isString(value.gateway) &&
    isString(value.instance) &&
    isString(value.auth);
  return hasRequiredFields ? (value as unknown as BleIdentity) : null;
}

export function parseSnapshot(value: unknown): BleSnapshot | null {
  if (!isRecord(value)) return null;
  const hasRequiredFields =
    value.v === PROTOCOL_VERSION &&
    isString(value.chargerId) &&
    isNumber(value.t) &&
    SNAPSHOT_PHASES.includes(value.phase as BleSnapshot['phase']) &&
    isString(value.evState) &&
    isString(value.ocpp) &&
    isBoolean(value.mqtt) &&
    isNumber(value.energyWh) &&
    isNumber(value.powerW) &&
    isNumber(value.durationS) &&
    (value.energyScope === 'current' || value.energyScope === 'previous') &&
    isBoolean(value.sessionOpen);
  const hasValidOptionalFields =
    isOptional(value.ageMs, isNumber) &&
    isOptional(value.localSessionId, isString) &&
    isOptional(value.localSessionStartedAt, isNumber) &&
    isOptional(value.active, isBoolean);
  return hasRequiredFields && hasValidOptionalFields ? (value as unknown as BleSnapshot) : null;
}

export function parseResponse(value: unknown): BleResponse | null {
  if (!isRecord(value)) return null;
  const hasRequiredFields = isNumber(value.v) && isString(value.id) && isString(value.cmd) && isBoolean(value.ok);
  const hasValidOptionalFields =
    isOptional(value.error, isString) && isOptional(value.detail, isString) && isOptional(value.data, isRecord);
  return hasRequiredFields && hasValidOptionalFields ? (value as unknown as BleResponse) : null;
}
