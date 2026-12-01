/**
 * Charging business rules. Pure TypeScript: no React, no React Native, no Zustand, no BLE module.
 * The same functions guard the buttons (UI) and the command runner, so a disabled button is never the only protection.
 */
import type { CommandView, SessionState, SessionView } from '../../types';

export type TransportMode = 'cloud' | 'ble';
export type OperationKind = 'start' | 'stop';

/**
 * A command the user has issued and that is not yet settled.
 * - in_flight: the request is still being sent.
 * - uncertain: no answer arrived, so the command may or may not have been executed.
 * - failed: the transport or charger definitely refused it. Safe to dismiss and try again.
 */
export interface Operation {
  kind: OperationKind;
  requestId: string;
  via: TransportMode;
  status: 'in_flight' | 'uncertain' | 'failed';
  sentAt: number;
  message?: string;
}

export interface Eligibility {
  allowed: boolean;
  reason: string | null;
}

const ALLOWED: Eligibility = { allowed: true, reason: null };
const refuse = (reason: string): Eligibility => ({ allowed: false, reason });

/**
 * How long after a BLE command is sent EVerest's own telemetry must have kept showing no effect before we conclude the
 * command was never executed. The gateway acts on a delivered write within 8 s (its longest evidence loop), so telemetry
 * produced 15 s or more after the send, on a valid link, that still shows no effect means the command did not run.
 */
export const BLE_SETTLE_MS = 15_000;

const SESSION_IN_PROGRESS_STATES: SessionState[] = ['starting', 'charging', 'stopping'];

/**
 * True while the charger holds a session that has not ended, including a paused one (state "preparing" with a session).
 * Starting another session in that situation would create a second one.
 */
export function hasActiveSession(view: SessionView): boolean {
  return view.session !== null || SESSION_IN_PROGRESS_STATES.includes(view.state);
}

export function isCommandUnresolved(command: CommandView | null): boolean {
  if (!command) return false;
  return command.phase === 'sending' || command.phase === 'awaiting_evidence' || command.phase === 'uncertain';
}

function reasonBlockedByOperation(operation: Operation | null): string | null {
  if (!operation) return null;
  if (operation.status === 'in_flight') return 'Request in progress';
  if (operation.status === 'uncertain') return 'Previous request outcome unknown';
  return null; // a failed operation was definitely refused and does not block a new attempt
}

export interface EligibilityInput {
  view: SessionView | null;
  operation: Operation | null;
  linkUsable: boolean; // the selected transport can currently reach the charger or its backend
}

export function checkStartEligibility({ view, operation, linkUsable }: EligibilityInput): Eligibility {
  if (!linkUsable) return refuse('Not connected');
  if (!view) return refuse('Waiting for charger data');

  const blockedBy = reasonBlockedByOperation(operation);
  if (blockedBy) return refuse(blockedBy);
  if (isCommandUnresolved(view.command)) return refuse('A command is still being resolved');
  if (hasActiveSession(view)) return refuse(`Not possible while ${view.state}`);

  if (view.state === 'preparing' || view.state === 'completed') return ALLOWED;
  if (view.state === 'available') return refuse('Connect the EV first');
  if (view.state === 'unknown') return refuse('Charger state uncertain');
  return refuse(`Not possible while ${view.state}`);
}

export function checkStopEligibility({ view, operation, linkUsable }: EligibilityInput): Eligibility {
  if (!linkUsable) return refuse('Not connected');
  if (!view || !view.session) return refuse('No live session');

  const blockedBy = reasonBlockedByOperation(operation);
  if (blockedBy) return refuse(blockedBy);
  if (isCommandUnresolved(view.command) || view.state === 'stopping') return refuse('Stop in progress');
  if (view.state === 'unknown') return refuse('Charger state uncertain');
  return ALLOWED;
}

/**
 * Re-sending an uncertain command is safe only where the receiver de-duplicates by request id.
 * The cloud backend does (Idempotency-Key, in memory). The BLE gateway does not: it only refuses a second start or
 * stop while one is being processed, so a late duplicate could start or stop a session twice.
 */
export function canRetryOperation(operation: Operation): boolean {
  return operation.status === 'uncertain' && operation.via === 'cloud';
}

/** Only a definitely failed operation may be dismissed. Dismissing an uncertain one would bypass the double-command guard. */
export function canDismissOperation(operation: Operation): boolean {
  return operation.status === 'failed';
}

// ---------------------------------------------------------------- reconciliation ---

/** What a fresh observation tells us about an uncertain command. */
export type Resolution = 'took_effect' | 'no_effect' | 'unknown';

/**
 * Cloud: the backend uses our Idempotency-Key as the command's requestId, so seeing the key in a response that was
 * received after we sent the command proves that the backend has the command and now owns its outcome.
 */
export function resolveCloudOperation(operation: Operation, view: SessionView, receivedAt: number): Resolution {
  if (receivedAt <= operation.sentAt) return 'unknown'; // an observation from before the command says nothing about it
  const backendKnowsCommand =
    view.command?.requestId === operation.requestId || view.lastCommand?.requestId === operation.requestId;
  return backendKnowsCommand ? 'took_effect' : 'unknown';
}

/** What the current Bluetooth link has told us about the charger. */
export interface BleEvidence {
  sessionOpen: boolean;
  /** When EVerest produced this telemetry (phone clock). Null if unknown. */
  telemetryAt: number | null;
  /** True only while the link that delivered this status is connected and identity-verified. */
  linkIsValid: boolean;
}

/**
 * BLE: only telemetry that EVerest produced AFTER the command was sent can settle it. A status message that merely arrived
 * after the send may still carry old data, so arrival time never counts. Elapsed time alone never proves "not executed":
 * it takes fresh telemetry, produced after the settle period, that still shows no effect.
 */
export function resolveBleOperation(operation: Operation, evidence: BleEvidence): Resolution {
  if (!evidence.linkIsValid || evidence.telemetryAt === null) return 'unknown';
  if (evidence.telemetryAt <= operation.sentAt) return 'unknown';

  const sessionShouldBeOpen = operation.kind === 'start';
  const effectIsVisible = evidence.sessionOpen === sessionShouldBeOpen;
  if (effectIsVisible) return 'took_effect';

  const hasSettled = evidence.telemetryAt >= operation.sentAt + BLE_SETTLE_MS;
  return hasSettled ? 'no_effect' : 'unknown';
}
