import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State, type Device, type Subscription } from 'react-native-ble-plx';
import { CHARGER_ID } from '../../config';
import type { ChargerSummary, CommandResponse, CommandView, Freshness, SessionState, SessionView, TransportEvent } from '../../types';
import { ApiError, NetworkError, type ChargingTransport } from '../ChargingTransport';
import {
  COMMAND_UUID, FrameReassembler, IDENTITY_UUID, PROTOCOL_VERSION, RESPONSE_UUID, SERVICE_UUID, STATUS_UUID,
  base64ToBytes, bytesToBase64, encodeFrames, utf8Decode,
  type BleCommand, type BleIdentity, type BleResponse, type BleSnapshot,
} from './protocol';

export type BlePhase = 'idle' | 'permission' | 'scanning' | 'connecting' | 'verifying' | 'connected' | 'reconnecting' | 'error';
export interface Discovered { id: string; name: string | null; rssi: number | null }
export interface BleState {
  adapter: string;
  phase: BlePhase;
  error: string | null;
  discovered: Discovered[];
  rejected: Array<{ id: string; reason: string }>;
  device: Discovered | null; // the connected, identity-verified peripheral
  identity: BleIdentity | null;
  verified: boolean;
  mtu: number | null;
  snapshot: BleSnapshot | null;
  snapshotAt: number | null; // phone time the last status arrived
  lastCommand: { cmd: string; ok: boolean; error?: string; detail?: string; at: number } | null;
  reconnectAttempt: number;
}

const SCAN_TIMEOUT_MS = 12_000;
const CONNECT_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 12_000;
const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000];

type Listener = (e: TransportEvent) => void;

function mapPhase(s: BleSnapshot): { state: SessionState; reason: string } {
  switch (s.phase) {
    case 'available': return { state: 'available', reason: 'EVerest: no EV connected' };
    case 'ready': return { state: 'preparing', reason: 'EVerest: EV connected, waiting for authorization' };
    case 'starting': return { state: 'starting', reason: `EVerest: ${s.evState}` };
    case 'charging': return { state: 'charging', reason: 'EVerest reports Charging' };
    case 'paused': return { state: 'preparing', reason: 'EVerest: charging paused by the EV' };
    case 'ended': return { state: 'completed', reason: `EVerest: session ended (${s.evState})` };
    case 'faulted': return { state: 'faulted', reason: `EVerest: ${s.evState}` };
    case 'gateway_offline': return { state: 'unknown', reason: 'The gateway has no link to EVerest' };
    default: return { state: 'unknown', reason: `EVerest state ${s.evState}` };
  }
}

/** Local BLE transport to the macOS gateway. The BLE write only carries a command; state always comes from EVerest. */
export class BleTransport implements ChargingTransport {
  readonly kind = 'ble' as const;
  readonly label = 'Local Bluetooth LE (macOS gateway to EVerest)';
  private manager: BleManager | null = null;
  private listeners = new Set<Listener>();
  private device: Device | null = null;
  private subs: Subscription[] = [];
  private disconnectSub: Subscription | null = null;
  private responseRx = new FrameReassembler();
  private statusRx = new FrameReassembler();
  private waiters = new Map<string, (r: BleResponse) => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wantConnected = false;
  private connecting = false;
  state: BleState = { adapter: 'Unknown', phase: 'idle', error: null, discovered: [], rejected: [], device: null, identity: null, verified: false, mtu: null, snapshot: null, snapshotAt: null, lastCommand: null, reconnectAttempt: 0 };

  // ---- change notification ----
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  }
  private set(patch: Partial<BleState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l({ kind: 'ble' });
  }

  // ---- adapter and permissions ----
  private mgr(): BleManager {
    if (!this.manager) {
      this.manager = new BleManager();
      this.manager.onStateChange((s) => {
        this.set({ adapter: s });
        if (s !== State.PoweredOn && this.state.phase !== 'idle') this.handleLost('Bluetooth adapter is ' + s);
      }, true);
    }
    return this.manager;
  }

  private async ensurePermissions(): Promise<void> {
    if (Platform.OS !== 'android') return;
    const sdk = Number(Platform.Version);
    const wanted = sdk >= 31
      ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION]; // pre-Android 12 BLE scanning needs location
    const res = await PermissionsAndroid.requestMultiple(wanted);
    const denied = wanted.filter((p) => res[p] !== PermissionsAndroid.RESULTS.GRANTED);
    if (denied.length) throw new ApiError(403, 'permission_denied', `Bluetooth permission denied (${denied.map((d) => d.split('.').pop()).join(', ')}). Grant it in system settings.`);
  }

  private async ensurePoweredOn(): Promise<void> {
    const m = this.mgr();
    const s = await m.state();
    this.set({ adapter: s });
    if (s !== State.PoweredOn) throw new ApiError(503, 'bluetooth_off', `Bluetooth is ${s}. Turn Bluetooth on and try again.`);
  }

  // ---- discovery and connection ----
  /** Scan (bounded) for the charger service, connect, verify identity, subscribe. Resolves when verified and connected. */
  async connectLocal(): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    this.wantConnected = true;
    this.set({ phase: 'permission', error: null, discovered: [], rejected: [], reconnectAttempt: 0 });
    try {
      await this.ensurePermissions();
      await this.ensurePoweredOn();
      await this.teardown();
      this.set({ phase: 'scanning' });
      const found = await this.scan();
      if (found.length === 0) throw new ApiError(404, 'no_charger_found', 'No ChargeBridge charger found over Bluetooth. Is the gateway running and nearby?');
      let lastErr = 'no compatible charger';
      for (const d of found) {
        try {
          await this.connectAndVerify(d.id, d);
          return;
        } catch (e) {
          lastErr = (e as Error).message;
          this.set({ rejected: [...this.state.rejected, { id: d.id, reason: lastErr }] });
          await this.teardown();
        }
      }
      throw new ApiError(422, 'no_compatible_charger', `Found ${found.length} charger(s) but none was accepted: ${lastErr}`);
    } catch (e) {
      this.wantConnected = false;
      this.set({ phase: 'error', error: (e as Error).message });
      throw e;
    } finally {
      this.connecting = false;
    }
  }

  private scan(): Promise<Discovered[]> {
    return new Promise((resolve) => {
      const m = this.mgr();
      const seen = new Map<string, Discovered>();
      const done = () => { m.stopDeviceScan(); clearTimeout(t); resolve([...seen.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999))); };
      const t = setTimeout(done, SCAN_TIMEOUT_MS);
      m.startDeviceScan([SERVICE_UUID], { allowDuplicates: false }, (err, dev) => {
        if (err) { this.set({ error: err.message }); return done(); }
        if (!dev) return;
        const d = { id: dev.id, name: dev.localName ?? dev.name, rssi: dev.rssi };
        seen.set(dev.id, d);
        this.set({ discovered: [...seen.values()] });
        done(); // service-UUID match is enough to try it; identity is verified after connecting
      });
    });
  }

  private async connectAndVerify(id: string, info: Discovered): Promise<void> {
    const m = this.mgr();
    this.set({ phase: 'connecting' });
    const dev = await m.connectToDevice(id, { timeout: CONNECT_TIMEOUT_MS, requestMTU: 247 });
    this.device = dev;
    this.set({ phase: 'verifying', mtu: dev.mtu });
    await dev.discoverAllServicesAndCharacteristics();
    const raw = await dev.readCharacteristicForService(SERVICE_UUID, IDENTITY_UUID);
    if (!raw.value) throw new Error('identity characteristic is empty');
    let identity: BleIdentity;
    try { identity = JSON.parse(utf8Decode(base64ToBytes(raw.value))) as BleIdentity; } catch { throw new Error('identity is not valid JSON'); }
    // Identity check, not authentication: anyone can advertise this service and claim this id.
    if (identity.protocol !== PROTOCOL_VERSION) throw new Error(`incompatible protocol version ${identity.protocol} (expected ${PROTOCOL_VERSION})`);
    if (identity.chargerId !== CHARGER_ID) throw new Error(`charger identity "${identity.chargerId}" does not match expected "${CHARGER_ID}"`);
    this.responseRx = new FrameReassembler();
    this.statusRx = new FrameReassembler();
    this.subs.push(dev.monitorCharacteristicForService(SERVICE_UUID, RESPONSE_UUID, (e, c) => { if (!e && c?.value) this.onResponseChunk(c.value); }));
    this.subs.push(dev.monitorCharacteristicForService(SERVICE_UUID, STATUS_UUID, (e, c) => { if (!e && c?.value) this.onStatusChunk(c.value); }));
    this.disconnectSub = dev.onDisconnected(() => this.handleLost('BLE link lost'));
    this.set({ phase: 'connected', device: info, identity, verified: true, mtu: dev.mtu, error: null, reconnectAttempt: 0 });
    await this.request('GET_ACTIVE_SESSION').catch(() => undefined); // recover the current state immediately
  }

  private onResponseChunk(b64: string) {
    for (const m of this.responseRx.push(base64ToBytes(b64))) {
      const r = m as BleResponse;
      if (r?.data && typeof r.data === 'object' && 'phase' in r.data) this.acceptSnapshot(r.data as unknown as BleSnapshot);
      this.waiters.get(r.id)?.(r);
    }
  }
  private onStatusChunk(b64: string) {
    for (const m of this.statusRx.push(base64ToBytes(b64))) this.acceptSnapshot(m as BleSnapshot);
  }
  private acceptSnapshot(s: BleSnapshot) {
    this.set({ snapshot: s, snapshotAt: Date.now() });
  }

  private async teardown(): Promise<void> {
    this.subs.forEach((s) => s.remove());
    this.subs = [];
    this.disconnectSub?.remove();
    this.disconnectSub = null;
    for (const [, w] of this.waiters) w({ v: 1, id: '', cmd: '', ok: false, error: 'LINK_LOST' });
    this.waiters.clear();
    const d = this.device;
    this.device = null;
    if (d) await d.cancelConnection().catch(() => undefined);
  }

  async disconnect(): Promise<void> {
    this.wantConnected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.manager?.stopDeviceScan();
    await this.teardown();
    this.set({ phase: 'idle', device: null, identity: null, verified: false, error: null, mtu: null });
  }

  /** Link dropped (or adapter went away). The charger keeps charging; we only lose visibility. Bounded reconnect. */
  private handleLost(reason: string) {
    if (!this.wantConnected) return;
    void this.teardown();
    const id = this.state.device?.id;
    this.set({ phase: 'reconnecting', error: reason, verified: false });
    if (!id || this.reconnectTimer) return;
    const attempt = this.state.reconnectAttempt;
    if (attempt >= RECONNECT_BACKOFF_MS.length) { this.wantConnected = false; return this.set({ phase: 'error', error: `${reason}; reconnection gave up after ${attempt} attempts` }); }
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      this.set({ reconnectAttempt: attempt + 1 });
      try {
        await this.ensurePoweredOn();
        await this.connectAndVerify(id, this.state.device ?? { id, name: null, rssi: null });
      } catch (e) {
        this.handleLost((e as Error).message);
      }
    }, RECONNECT_BACKOFF_MS[attempt]);
  }

  /** User-initiated: resume a dropped session link (e.g. app returned to the foreground). */
  resume() {
    if (this.wantConnected && this.state.phase !== 'connected' && !this.connecting && !this.reconnectTimer) {
      this.set({ reconnectAttempt: 0 });
      this.handleLost('resuming after foreground');
    }
  }

  // ---- request/response with correlation ids ----
  async request(cmd: BleCommand, extra: Record<string, unknown> = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<BleResponse> {
    const dev = this.device;
    if (!dev || this.state.phase !== 'connected') throw new ApiError(503, 'ble_not_connected', 'Not connected to a charger over Bluetooth');
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const msg = { v: PROTOCOL_VERSION, id, cmd, ...extra };
    const chunkSize = Math.max(20, (dev.mtu ?? 23) - 3);
    const reply = new Promise<BleResponse>((resolve, reject) => {
      const t = setTimeout(() => { this.waiters.delete(id); reject(new NetworkError(`No answer to ${cmd} over Bluetooth within ${timeoutMs / 1000}s`)); }, timeoutMs);
      this.waiters.set(id, (r) => { clearTimeout(t); this.waiters.delete(id); r.error === 'LINK_LOST' ? reject(new NetworkError('Bluetooth link lost before the answer arrived')) : resolve(r); });
    });
    reply.catch(() => undefined);
    try {
      for (const chunk of encodeFrames(msg, chunkSize)) await dev.writeCharacteristicWithResponseForService(SERVICE_UUID, COMMAND_UUID, bytesToBase64(chunk));
    } catch (e) {
      this.waiters.delete(id);
      throw new NetworkError(`Bluetooth write failed: ${(e as Error).message}`); // outcome unknown: the write may have landed
    }
    const r = await reply;
    this.set({ lastCommand: { cmd, ok: r.ok, error: r.error, detail: r.detail, at: Date.now() } });
    return r;
  }

  // ---- ChargingTransport ----
  private freshness(): Freshness {
    const s = this.state;
    const age = s.snapshotAt ? Math.round((Date.now() - s.snapshotAt) / 1000) : null;
    const link = s.phase === 'connected' && s.verified;
    const connectivity = !link ? 'offline' : age !== null && age > 10 ? 'stale' : 'online';
    return {
      connectivity, csmsIsOnline: s.snapshot ? s.snapshot.ocpp === 'connected' : null,
      lastOcppMessageAt: null, lastOcppMessageAgeS: age,
      lastConnectedAt: null, staleAfterS: 10,
      note: link ? `Local BLE link to the gateway. EVerest's OCPP link to CitrineOS: ${s.snapshot?.ocpp ?? 'unknown'}.` : 'No verified Bluetooth link to the charger.',
    };
  }

  async getStatus(): Promise<ChargerSummary> {
    const sess = await this.getSession();
    const id = this.state.identity;
    return {
      chargerId: id?.chargerId ?? CHARGER_ID, evseId: id?.evseId ?? 1, name: id?.name ?? CHARGER_ID, vendor: null, model: null,
      protocol: `BLE protocol v${id?.protocol ?? PROTOCOL_VERSION}`, state: sess.state,
      connector: { status: this.state.snapshot?.evState ?? null, observedAt: this.state.snapshotAt ? new Date(this.state.snapshotAt).toISOString() : null },
      freshness: sess.freshness, observedAt: sess.observedAt, upstreamReachable: this.state.phase === 'connected',
    };
  }

  async getSession(): Promise<SessionView> {
    return this.sessionFromState();
  }

  /** Pure projection of the latest EVerest snapshot received over BLE (no new I/O). */
  sessionFromState(): SessionView {
    const st = this.state;
    const snap = st.snapshot;
    const f = this.freshness();
    const linkOk = st.phase === 'connected' && st.verified;
    const mapped = snap ? mapPhase(snap) : { state: 'unknown' as SessionState, reason: 'No data from the charger yet' };
    const state: SessionState = linkOk && f.connectivity !== 'stale' ? mapped.state : 'unknown';
    const open = !!snap?.sessionOpen;
    const current = snap?.energyScope === 'current';
    const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
    return {
      source: 'ble', chargerId: st.identity?.chargerId ?? CHARGER_ID, evseId: st.identity?.evseId ?? 1,
      state, stateReason: linkOk ? mapped.reason : `Bluetooth ${st.phase}${st.error ? `: ${st.error}` : ''}`,
      lastKnownState: snap ? mapped.state : null,
      observedAt: iso(st.snapshotAt ?? undefined), freshness: f,
      session: snap && open ? {
        transactionId: null, // unknown offline: EVerest's local API does not expose the OCPP transaction id
        localSessionId: snap.localSessionId ?? null, remoteStartId: null, startedAt: iso(snap.localSessionStartedAt),
        chargingState: snap.evState, energyKwh: current ? snap.energyWh / 1000 : null, lastEventAt: iso(st.snapshotAt ?? undefined), idToken: null,
        latestMeter: { timestamp: iso(st.snapshotAt ?? undefined)!, context: 'local', energyWh: current ? snap.energyWh : null, currentA: null, voltageV: null, powerW: snap.powerW, conflict: false },
      } : null,
      lastCompleted: null,
      localCompleted: snap && snap.phase === 'ended' && current ? { energyKwh: snap.energyWh / 1000, durationS: snap.durationS, localSessionId: snap.localSessionId ?? null } : null,
      command: null, lastCommand: null, warnings: [],
    };
  }

  private cmdView(kind: 'start' | 'stop', key: string, phase: CommandView['phase'], detail: string): CommandView {
    const now = new Date().toISOString();
    return { requestId: key, kind, phase, remoteStartId: null, transactionId: null, sentAt: now, deadline: now, detail };
  }

  async start(key: string): Promise<CommandResponse> {
    const r = await this.request('START_CHARGING', {}, 15_000);
    if (!r.ok) throw new ApiError(409, r.error ?? 'start_failed', r.detail ?? 'The charger refused the start');
    const d = r.data ?? {};
    return {
      requestId: key, command: this.cmdView('start', key, 'awaiting_evidence', r.detail ?? 'authorized; waiting for EVerest to report charging'),
      state: 'starting', authorization: { result: 'accepted', detail: `EVerest accepted the token (state ${String(d.evState ?? '')})` },
    };
  }

  async stop(key: string): Promise<CommandResponse> {
    const r = await this.request('STOP_CHARGING', {}, 15_000);
    if (!r.ok) throw new ApiError(409, r.error ?? 'stop_failed', r.detail ?? 'The charger refused the stop');
    return { requestId: key, command: this.cmdView('stop', key, 'confirmed', r.detail ?? 'EVerest stopped the session'), state: 'completed' };
  }

  /** Authoritative refresh over the link (for reconcile-before-retry). */
  async refresh(): Promise<void> {
    await this.request('GET_STATUS');
  }
}

export const bleTransport = new BleTransport();
