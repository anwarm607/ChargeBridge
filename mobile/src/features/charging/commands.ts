import { bleTransport } from '../../transport/ble/BleTransport';
import { ApiError, type ChargingTransport } from '../../transport/ChargingTransport';
import { cloudTransport } from '../../transport/cloud/CloudTransport';
import { createRequestId } from '../../utils/ids';
import { selectActiveView, selectLinkUsable } from './activeView';
import { logEvent } from './appLog';
import { refreshCloud } from './cloudSync';
import { reconcileUncertainOperation } from './reconciliation';
import {
  canDismissOperation,
  canRetryOperation,
  checkStartEligibility,
  checkStopEligibility,
  type OperationKind,
  type TransportMode,
} from './rules';
import { useChargingStore } from './store';

const LABEL: Record<OperationKind, string> = { start: 'Start', stop: 'Stop' };

function transportFor(mode: TransportMode): ChargingTransport {
  return mode === 'ble' ? bleTransport : cloudTransport;
}

/**
 * Start or stop through the selected transport. The eligibility check here is the same one the buttons use, so a command
 * can never run just because a disabled button was bypassed. The check and the registration of the operation happen
 * synchronously, so two rapid calls cannot both pass.
 */
export async function runCommand(kind: OperationKind): Promise<void> {
  const state = useChargingStore.getState();
  const input = {
    view: selectActiveView(state, Date.now()),
    operation: state.operation,
    linkUsable: selectLinkUsable(state),
  };
  const eligibility = kind === 'start' ? checkStartEligibility(input) : checkStopEligibility(input);

  if (!eligibility.allowed) {
    logEvent(`${LABEL[kind]} not sent: ${eligibility.reason}`, 'warn');
    return;
  }
  await execute(kind, createRequestId(), state.mode);
}

/** Re-sends an uncertain command with the SAME request id. Allowed only where the receiver de-duplicates by id (cloud). */
export async function retryUncertainOperation(): Promise<void> {
  const { operation } = useChargingStore.getState();
  if (!operation || !canRetryOperation(operation)) {
    logEvent('Retry refused: this command cannot be safely re-sent', 'warn');
    return;
  }
  logEvent(`Retrying ${operation.kind} with the same request id`, 'warn');
  await execute(operation.kind, operation.requestId, operation.via);
}

/** Dismisses a definitely failed command. An uncertain command stays until a fresh observation settles it. */
export function dismissFailedOperation(): void {
  const { operation, setOperation } = useChargingStore.getState();
  if (operation && canDismissOperation(operation)) setOperation(null);
}

async function execute(kind: OperationKind, requestId: string, via: TransportMode): Promise<void> {
  const store = useChargingStore.getState();
  const viaLabel = via === 'ble' ? 'Bluetooth' : 'cloud';
  store.setOperation({ kind, requestId, via, status: 'in_flight', sentAt: Date.now() });
  logEvent(`${LABEL[kind]} requested via ${viaLabel} (request ${requestId.slice(-6)})`);

  try {
    const transport = transportFor(via);
    const response = await (kind === 'start' ? transport.start(requestId) : transport.stop(requestId));
    store.setOperation(null);

    if (response.authorization) {
      store.setLocalAuthorization({
        result: response.authorization.result,
        detail: response.authorization.detail,
        at: Date.now(),
      });
      logEvent(`Local authorization: ${response.authorization.detail}`);
    }
    logEvent(`${LABEL[kind]} accepted: ${response.command.detail ?? response.command.phase}`);
    for (const warning of response.warnings ?? []) logEvent(warning.message, 'warn');
  } catch (error) {
    recordFailure(kind, requestId, via, error);
  }

  await refreshAfterCommand(via);
}

function recordFailure(kind: OperationKind, requestId: string, via: TransportMode, error: unknown): void {
  const store = useChargingStore.getState();
  const sentAt = store.operation?.sentAt ?? Date.now();

  if (error instanceof ApiError) {
    store.setOperation({ kind, requestId, via, status: 'failed', sentAt, message: error.message });
    if (via === 'ble' && kind === 'start') {
      store.setLocalAuthorization({ result: error.code, detail: error.message, at: Date.now() });
    }
    logEvent(`${kind} rejected (${error.code}): ${error.message}`, 'error');
    return;
  }

  // No usable answer: the command may or may not have been executed. Never auto-retry; settle it from a fresh observation.
  const message = (error as Error).message;
  store.setOperation({ kind, requestId, via, status: 'uncertain', sentAt, message });
  logEvent(`${kind} outcome unknown: ${message}`, 'warn');
}

/** After a command, ask the charger (or backend) for NEW data, then try to settle an uncertain command with it. */
async function refreshAfterCommand(via: TransportMode): Promise<void> {
  if (via === 'cloud') {
    await refreshCloud({ reason: 'after command', requireNew: true });
    return;
  }
  try {
    await bleTransport.refresh();
  } catch {
    // The link may be down; the command then stays uncertain until a fresh status arrives.
  }
  reconcileUncertainOperation();
}
