import { cloudTransport } from '../../transport/cloud/CloudTransport';
import type { TransportEvent } from '../../types';
import { createLatestWinsGuard } from '../../utils/latestWins';
import { logEvent } from './appLog';
import { nextCloudPollDelayMs } from './pollPolicy';
import { reconcileUncertainOperation } from './reconciliation';
import { useChargingStore } from './store';

const WEBSOCKET_REFRESH_DELAY_MS = 250;

const refreshOrder = createLatestWinsGuard();
let refreshInFlight: Promise<void> | null = null;
let consecutiveFailures = 0;
let appIsActive = true;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let refreshAfterMessageTimer: ReturnType<typeof setTimeout> | null = null;
let lastLoggedSessionState: string | null = null;

/**
 * Reads the charger and session from the backend.
 * - Overlapping calls share one request, unless the caller needs data newer than a command it just sent (`requireNew`).
 * - Responses are applied in request order, so a slow old response can never overwrite a newer one.
 */
export function refreshCloud(options: { reason?: string; requireNew?: boolean } = {}): Promise<void> {
  if (refreshInFlight && !options.requireNew) return refreshInFlight;

  const token = refreshOrder.begin();
  const request = readCloudState(token, options.reason).finally(() => {
    if (refreshInFlight === request) refreshInFlight = null;
  });
  refreshInFlight = request;
  return request;
}

async function readCloudState(token: number, reason: string | undefined): Promise<void> {
  const store = useChargingStore.getState();
  const wasUnreachable = store.backend.reachable === false;

  try {
    const [charger, session] = await Promise.all([cloudTransport.getStatus(), cloudTransport.getSession()]);
    if (!refreshOrder.shouldApply(token)) return;

    consecutiveFailures = 0;
    store.applyCloudObservation({ charger, session, receivedAt: Date.now() });
    if (wasUnreachable) logEvent('Backend reachable again; state refreshed');
    if (reason === 'foreground' || reason === 'reconnected') logEvent(`State refreshed (${reason}): ${session.state}`);
    reconcileUncertainOperation();
  } catch (error) {
    if (!refreshOrder.shouldApply(token)) return;

    consecutiveFailures += 1;
    store.markBackendUnreachable((error as Error).message);
    if (!wasUnreachable) logEvent(`Backend unreachable: ${(error as Error).message}`, 'error');
  }
}

// History and diagnostics are secondary views. Like the main refresh, their responses are applied in request order, and
// they are not requested while the app is in the background.
const transactionsOrder = createLatestWinsGuard();
const diagnosticsOrder = createLatestWinsGuard();

export async function refreshTransactions(): Promise<void> {
  if (!appIsActive) return;

  const token = transactionsOrder.begin();
  try {
    const transactions = await cloudTransport.getTransactions(10);
    if (transactionsOrder.shouldApply(token)) useChargingStore.getState().setTransactions(transactions);
  } catch {
    // Keep the previous list; backend reachability is tracked by refreshCloud.
  }
}

export async function refreshDiagnostics(): Promise<void> {
  if (!appIsActive) return;

  const token = diagnosticsOrder.begin();
  try {
    const diagnostics = await cloudTransport.getDiagnostics();
    if (diagnosticsOrder.shouldApply(token)) useChargingStore.getState().setDiagnostics(diagnostics);
  } catch {
    if (diagnosticsOrder.shouldApply(token)) useChargingStore.getState().setDiagnostics(null);
  }
}

// ------------------------------------------------------------------ polling ---

function schedulePoll(): void {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;

  const delay = nextCloudPollDelayMs({
    appIsActive,
    usingLocalTransport: useChargingStore.getState().mode === 'ble',
    consecutiveFailures,
  });
  if (delay === null) return;

  pollTimer = setTimeout(async () => {
    await refreshCloud();
    schedulePoll();
  }, delay);
}

// ---------------------------------------------------------------- WebSocket ---

function handleTransportEvent(event: TransportEvent): void {
  const store = useChargingStore.getState();

  if (event.kind === 'connection') {
    const previousState = store.webSocket.state;
    store.setWebSocketState(event.state, event.attempt);
    if (event.state === 'connected' && previousState !== 'connected') {
      logEvent('WebSocket connected');
      void refreshCloud({ reason: 'reconnected' });
    } else if (event.state === 'reconnecting' && previousState === 'connected') {
      logEvent('WebSocket lost; reconnecting with backoff', 'warn');
    }
    return;
  }
  if (event.kind !== 'message') return;

  store.noteWebSocketMessage(Date.now());
  const message = event.message;
  if (message.type === 'snapshot') return;

  if (message.type === 'session.updated') {
    const state = (message.data as { state?: string }).state ?? null;
    if (state && state !== lastLoggedSessionState) logEvent(`Cloud session state → ${state}`);
    lastLoggedSessionState = state;
  } else if (message.type === 'warning') {
    logEvent(`Warning: ${(message.data as { message?: string }).message ?? 'see diagnostics'}`, 'warn');
  } else if (message.type === 'transaction.event') {
    const { eventType, seqNo } = message.data as { eventType?: string; seqNo?: number };
    logEvent(`Transaction event ${eventType} #${seqNo}`);
  }

  // The WebSocket only says that something changed; the authoritative state is read over REST (coalescing bursts).
  if (refreshAfterMessageTimer) clearTimeout(refreshAfterMessageTimer);
  refreshAfterMessageTimer = setTimeout(() => {
    void refreshCloud();
    if (message.type === 'transaction.event') void refreshTransactions();
  }, WEBSOCKET_REFRESH_DELAY_MS);
}

// ---------------------------------------------------------------- lifecycle ---

/** Starts the WebSocket subscription and the polling loop. Returns a function that stops both. */
export function startCloudSync(): () => void {
  const unsubscribe = cloudTransport.subscribe(handleTransportEvent);
  appIsActive = true;
  void refreshCloud({ reason: 'startup' }).then(schedulePoll);
  void refreshTransactions();

  return () => {
    unsubscribe();
    if (pollTimer) clearTimeout(pollTimer);
    if (refreshAfterMessageTimer) clearTimeout(refreshAfterMessageTimer);
  };
}

/** The app went to the background: no sockets, no polling. */
export function pauseCloudSync(): void {
  appIsActive = false;
  cloudTransport.pause();
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (refreshAfterMessageTimer) clearTimeout(refreshAfterMessageTimer);
  refreshAfterMessageTimer = null;
}

/** The app is active again: reconnect and read the authoritative state at once. */
export function resumeCloudSync(): void {
  appIsActive = true;
  cloudTransport.resume();
  void refreshCloud({ reason: 'foreground' }).then(schedulePoll);
  void refreshTransactions();
}

/** The poll interval depends on the selected transport, so re-plan the next poll when it changes. */
export function replanCloudPolling(): void {
  if (appIsActive) schedulePoll();
}
