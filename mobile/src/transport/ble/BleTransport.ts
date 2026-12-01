import { BleManager, State, type Device, type Subscription } from 'react-native-ble-plx';
import { CHARGER_ID } from '../../appConstants';
import { createRequestId } from '../../utils/ids';
import type { ChargerSummary, CommandResponse, CommandView, SessionView, TransportEvent } from '../../types';
import { ApiError, NetworkError, type ChargingTransport } from '../ChargingTransport';
import { INITIAL_BLE_STATE, isBleLinkUsable, type BleState, type DiscoveredDevice } from './bleState';
import { connectFirstVerified, rankCandidates, scanForChargers } from './discovery';
import { GattChannel } from './gattChannel';
import { ensureAdapterPoweredOn, ensureBlePermissions } from './permissions';
import {
  COMMAND_UUID,
  FrameReassembler,
  IDENTITY_UUID,
  PROTOCOL_VERSION,
  RESPONSE_UUID,
  SERVICE_UUID,
  STATUS_UUID,
  base64ToBytes,
  bytesToBase64,
  parseIdentity,
  parseSnapshot,
  utf8Decode,
  type BleCommand,
  type BleResponse,
} from './protocol';
import { buildBleSessionView } from './sessionMapping';

const SCAN_TIMEOUT_MS = 12_000;
const SCAN_GRACE_MS = 1_500;
const CONNECT_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 12_000;
const COMMAND_TIMEOUT_MS = 15_000;
const REQUESTED_MTU = 247;
const ATT_HEADER_BYTES = 3;
const MINIMUM_PAYLOAD_BYTES = 20;
const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000];

type Listener = (event: TransportEvent) => void;

/**
 * Local BLE transport to the macOS gateway.
 * This class owns the link lifecycle (scan, connect, verify, reconnect). Message exchange is delegated to GattChannel and
 * the state-to-view mapping to sessionMapping. A BLE write only carries a command: state always comes from EVerest.
 */
export class BleTransport implements ChargingTransport {
  readonly kind = 'ble' as const;
  readonly label = 'Local Bluetooth LE (macOS gateway to EVerest)';

  state: BleState = INITIAL_BLE_STATE;

  private manager: BleManager | null = null;
  private readonly listeners = new Set<Listener>();
  private device: Device | null = null;
  private channel: GattChannel | null = null;
  private subscriptions: Subscription[] = [];
  private disconnectSubscription: Subscription | null = null;
  private statusFrames = new FrameReassembler();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionOperation: Promise<void> | null = null;
  private wantConnected = false;

  // ------------------------------------------------------------- state ---

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<BleState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener({ kind: 'ble' });
  }

  private getManager(): BleManager {
    if (this.manager) return this.manager;
    const manager = new BleManager();
    manager.onStateChange((adapterState) => {
      this.update({ adapter: adapterState });
      const adapterWentAway = adapterState !== State.PoweredOn && this.state.phase !== 'idle';
      if (adapterWentAway) this.handleLinkLost(`Bluetooth adapter is ${adapterState}`);
    }, true);
    this.manager = manager;
    return manager;
  }

  // --------------------------------------------------- connection lifecycle ---

  /**
   * Scan, connect, verify the charger identity and subscribe. Connecting and reconnecting never overlap: while one
   * is running, callers share it.
   */
  connectLocal(): Promise<void> {
    return this.runExclusive(async () => {
      this.wantConnected = true;
      this.clearReconnectTimer();
      this.update({
        phase: 'permission',
        error: null,
        discovered: [],
        rejected: [],
        reconnectAttempt: 0,
      });
      try {
        await ensureBlePermissions();
        const adapter = await ensureAdapterPoweredOn(this.getManager());
        this.update({ adapter });
        await this.teardown();
        await this.discoverAndConnect();
      } catch (error) {
        this.wantConnected = false;
        this.update({ phase: 'error', error: (error as Error).message });
        throw error;
      }
    });
  }

  private async discoverAndConnect(): Promise<void> {
    this.update({ phase: 'scanning' });
    const found = await scanForChargers(this.getManager(), SERVICE_UUID, {
      timeoutMs: SCAN_TIMEOUT_MS,
      graceMs: SCAN_GRACE_MS,
      onDiscovered: (discovered) => this.update({ discovered }),
    });
    if (found.length === 0) {
      throw new ApiError(
        404,
        'no_charger_found',
        'No ChargeBridge charger found over Bluetooth. Is the gateway running and nearby?',
      );
    }

    const candidates = rankCandidates(
      found,
      this.state.rejected.map((entry) => entry.id),
    );
    await connectFirstVerified(
      candidates,
      (candidate) => this.connectAndVerify(candidate),
      async (candidate, reason) => {
        this.update({
          rejected: [...this.state.rejected, { id: candidate.id, reason }],
        });
        await this.teardown();
      },
    );
  }

  private async connectAndVerify(candidate: DiscoveredDevice): Promise<void> {
    this.update({ phase: 'connecting' });
    const device = await this.getManager().connectToDevice(candidate.id, {
      timeout: CONNECT_TIMEOUT_MS,
      requestMTU: REQUESTED_MTU,
    });
    this.device = device;

    this.update({ phase: 'verifying', mtu: device.mtu });
    await device.discoverAllServicesAndCharacteristics();
    const identity = await this.readAndCheckIdentity(device);

    this.openChannel(device);
    this.disconnectSubscription = device.onDisconnected(() => this.handleLinkLost('BLE link lost'));
    // No observation yet: after any (re)connect the state stays unknown until a status arrives over this link.
    this.update({
      phase: 'connected',
      device: candidate,
      identity,
      verified: true,
      mtu: device.mtu,
      error: null,
      reconnectAttempt: 0,
      observation: null,
    });

    await this.request('GET_ACTIVE_SESSION', createRequestId()).catch(() => undefined);
  }

  /** Identity check, not authentication: any peripheral can claim to be cp001. */
  private async readAndCheckIdentity(device: Device) {
    const characteristic = await device.readCharacteristicForService(SERVICE_UUID, IDENTITY_UUID);
    if (!characteristic.value) throw new Error('identity characteristic is empty');

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(utf8Decode(base64ToBytes(characteristic.value)));
    } catch {
      throw new Error('identity is not valid JSON');
    }
    const identity = parseIdentity(parsedJson);
    if (!identity) throw new Error('identity is missing required fields');
    if (identity.protocol !== PROTOCOL_VERSION) {
      throw new Error(`incompatible protocol version ${identity.protocol} (expected ${PROTOCOL_VERSION})`);
    }
    if (identity.chargerId !== CHARGER_ID) {
      throw new Error(`charger identity "${identity.chargerId}" does not match expected "${CHARGER_ID}"`);
    }
    return identity;
  }

  private openChannel(device: Device): void {
    const channel = new GattChannel({
      maxWriteBytes: Math.max(MINIMUM_PAYLOAD_BYTES, device.mtu - ATT_HEADER_BYTES),
      writeCommandChunk: async (chunk) => {
        await device.writeCharacteristicWithResponseForService(SERVICE_UUID, COMMAND_UUID, bytesToBase64(chunk));
      },
    });
    this.channel = channel;
    this.statusFrames = new FrameReassembler();

    this.subscriptions.push(
      device.monitorCharacteristicForService(SERVICE_UUID, RESPONSE_UUID, (error, characteristic) => {
        if (!error && characteristic?.value) channel.receiveResponseChunk(base64ToBytes(characteristic.value));
      }),
      device.monitorCharacteristicForService(SERVICE_UUID, STATUS_UUID, (error, characteristic) => {
        if (!error && characteristic?.value) this.receiveStatusChunk(characteristic.value);
      }),
    );
  }

  private receiveStatusChunk(base64Chunk: string): void {
    for (const raw of this.statusFrames.push(base64ToBytes(base64Chunk))) {
      this.acceptSnapshot(raw);
    }
  }

  private acceptSnapshot(raw: unknown): void {
    const snapshot = parseSnapshot(raw);
    if (!snapshot) return; // not a valid status: never let it overwrite what we know
    const observation = { snapshot, receivedAt: Date.now() };
    this.update({ observation, lastKnownObservation: observation });
  }

  private async teardown(): Promise<void> {
    for (const subscription of this.subscriptions) subscription.remove();
    this.subscriptions = [];
    this.disconnectSubscription?.remove();
    this.disconnectSubscription = null;

    this.channel?.close(new NetworkError('Bluetooth link lost before the answer arrived'));
    this.channel = null;

    const device = this.device;
    this.device = null;
    if (device) await device.cancelConnection().catch(() => undefined);

    this.update({ observation: null, verified: false });
  }

  async disconnect(): Promise<void> {
    this.wantConnected = false;
    this.clearReconnectTimer();
    this.manager?.stopDeviceScan();
    await this.teardown();
    this.update({
      phase: 'idle',
      device: null,
      identity: null,
      error: null,
      mtu: null,
    });
  }

  /** The link dropped. The charger keeps charging; only our visibility is lost. Reconnects with a bounded backoff. */
  private handleLinkLost(reason: string): void {
    if (!this.wantConnected) return;
    void this.teardown();
    this.update({ phase: 'reconnecting', error: reason });
    this.scheduleReconnect(reason);
  }

  private scheduleReconnect(reason: string): void {
    if (this.reconnectTimer || this.connectionOperation) return;

    const attempt = this.state.reconnectAttempt;
    const knownDevice = this.state.device;
    if (!knownDevice) return;
    if (attempt >= RECONNECT_BACKOFF_MS.length) {
      this.wantConnected = false;
      this.update({
        phase: 'error',
        error: `${reason}; reconnection gave up after ${attempt} attempts`,
      });
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect(knownDevice, attempt);
    }, RECONNECT_BACKOFF_MS[attempt]);
  }

  private reconnect(device: DiscoveredDevice, attempt: number): Promise<void> {
    return this.runExclusive(async () => {
      if (!this.wantConnected) return;
      this.update({ reconnectAttempt: attempt + 1 });
      try {
        await ensureAdapterPoweredOn(this.getManager());
        await this.connectAndVerify(device);
      } catch (error) {
        await this.teardown();
        this.update({ phase: 'reconnecting', error: (error as Error).message });
        this.scheduleReconnect((error as Error).message);
      }
    });
  }

  /** App returned to the foreground: resume a dropped link immediately instead of waiting for the backoff. */
  resume(): void {
    const linkIsDown = this.wantConnected && this.state.phase !== 'connected';
    if (!linkIsDown || this.connectionOperation) return;
    this.clearReconnectTimer();
    this.update({ reconnectAttempt: 0 });
    this.handleLinkLost('resuming after foreground');
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private runExclusive(operation: () => Promise<void>): Promise<void> {
    if (this.connectionOperation) return this.connectionOperation;
    const running = operation().finally(() => {
      this.connectionOperation = null;
    });
    this.connectionOperation = running;
    return running;
  }

  // ----------------------------------------------------------- commands ---

  /** Sends one command with the caller's request id and waits for the response carrying the same id. */
  async request(
    command: BleCommand,
    requestId: string,
    extraFields: Record<string, unknown> = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<BleResponse> {
    const channel = this.channel;
    if (!channel || !isBleLinkUsable(this.state)) {
      throw new ApiError(503, 'ble_not_connected', 'Not connected to a charger over Bluetooth');
    }

    const response = await channel.request(
      { v: PROTOCOL_VERSION, id: requestId, cmd: command, ...extraFields },
      timeoutMs,
    );
    this.acceptSnapshot(response.data);
    this.update({
      lastCommand: {
        command,
        ok: response.ok,
        error: response.error,
        at: Date.now(),
      },
    });
    return response;
  }

  // ------------------------------------------------- ChargingTransport ---

  getSession(): Promise<SessionView> {
    return Promise.resolve(buildBleSessionView(this.state, Date.now()));
  }

  async getStatus(): Promise<ChargerSummary> {
    const session = await this.getSession();
    const identity = this.state.identity;
    const observation = this.state.observation;
    return {
      chargerId: identity?.chargerId ?? CHARGER_ID,
      evseId: identity?.evseId ?? 1,
      name: identity?.name ?? CHARGER_ID,
      vendor: null,
      model: null,
      protocol: `BLE protocol v${identity?.protocol ?? PROTOCOL_VERSION}`,
      state: session.state,
      connector: {
        status: observation?.snapshot.evState ?? null,
        observedAt: session.observedAt,
      },
      freshness: session.freshness,
      observedAt: session.observedAt,
      upstreamReachable: isBleLinkUsable(this.state),
    };
  }

  async start(requestId: string): Promise<CommandResponse> {
    const response = await this.request('START_CHARGING', requestId, {}, COMMAND_TIMEOUT_MS);
    if (!response.ok) {
      throw new ApiError(409, response.error ?? 'start_failed', response.detail ?? 'The charger refused the start');
    }

    const evState = String(response.data?.evState ?? '');
    return {
      requestId,
      command: this.describeCommand(
        'start',
        requestId,
        'awaiting_evidence',
        response.detail ?? 'authorized; waiting for EVerest to report charging',
      ),
      state: 'starting',
      authorization: {
        result: 'accepted',
        detail: `EVerest accepted the token (state ${evState})`,
      },
    };
  }

  async stop(requestId: string): Promise<CommandResponse> {
    const response = await this.request('STOP_CHARGING', requestId, {}, COMMAND_TIMEOUT_MS);
    if (!response.ok) {
      throw new ApiError(409, response.error ?? 'stop_failed', response.detail ?? 'The charger refused the stop');
    }

    return {
      requestId,
      command: this.describeCommand('stop', requestId, 'confirmed', response.detail ?? 'EVerest stopped the session'),
      state: 'completed',
    };
  }

  /** Asks the charger for its status over the current link (the answer updates `state.observation`). */
  async refresh(): Promise<void> {
    await this.request('GET_STATUS', createRequestId());
  }

  private describeCommand(
    kind: 'start' | 'stop',
    requestId: string,
    phase: CommandView['phase'],
    detail: string,
  ): CommandView {
    const now = new Date().toISOString();
    return {
      requestId,
      kind,
      phase,
      remoteStartId: null,
      transactionId: null,
      sentAt: now,
      deadline: now,
      detail,
    };
  }
}

export const bleTransport = new BleTransport();
