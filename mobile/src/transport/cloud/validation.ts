/**
 * Runtime checks for the backend's successful (2xx) responses. TypeScript types do not exist at runtime, so a 200 with an
 * empty body, an error page or a changed shape must be rejected here instead of being treated as a charger state or as a
 * successful command. Only the fields the app relies on are checked.
 */
import type { ChargerSummary, CommandResponse, Diagnostics, SessionView, TransactionSummary } from '../../types';

const SESSION_STATES = [
  'available',
  'preparing',
  'starting',
  'charging',
  'stopping',
  'completed',
  'faulted',
  'unknown',
] as const;
const COMMAND_PHASES = ['sending', 'awaiting_evidence', 'uncertain', 'confirmed', 'unconfirmed', 'failed'] as const;
const TRANSACTION_ASSESSMENTS = ['live', 'ended', 'orphaned'] as const;

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isNullOr = (value: unknown, check: (v: unknown) => boolean): boolean => value === null || check(value);
const isOneOf = (value: unknown, allowed: readonly string[]): boolean => isString(value) && allowed.includes(value);

function isFreshness(value: unknown): boolean {
  return isRecord(value) && isString(value.connectivity) && isString(value.note);
}

function isCommandView(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.requestId) &&
    isString(value.kind) &&
    isOneOf(value.phase, COMMAND_PHASES) &&
    isString(value.sentAt)
  );
}

function isTransactionSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.transactionId) &&
    isOneOf(value.assessment, TRANSACTION_ASSESSMENTS) &&
    isBoolean(value.everCharged) &&
    isNullOr(value.endedAt, isString) &&
    isNullOr(value.startedAt, isString)
  );
}

export function parseChargerSummary(value: unknown): ChargerSummary | null {
  if (!isRecord(value)) return null;
  const isValid =
    isString(value.chargerId) &&
    isNumber(value.evseId) &&
    isOneOf(value.state, SESSION_STATES) &&
    isRecord(value.connector) &&
    isFreshness(value.freshness);
  return isValid ? (value as unknown as ChargerSummary) : null;
}

export function parseSessionView(value: unknown): SessionView | null {
  if (!isRecord(value)) return null;
  const isValid =
    isString(value.chargerId) &&
    isNumber(value.evseId) &&
    isOneOf(value.state, SESSION_STATES) &&
    isFreshness(value.freshness) &&
    Array.isArray(value.warnings) &&
    isNullOr(value.session, (session) => isRecord(session) && isNullOr(session.transactionId, isString)) &&
    isNullOr(value.command, isCommandView) &&
    isNullOr(value.lastCommand, isCommandView) &&
    isNullOr(value.lastCompleted, isTransactionSummary);
  return isValid ? (value as unknown as SessionView) : null;
}

export function parseCommandResponse(value: unknown): CommandResponse | null {
  if (!isRecord(value)) return null;
  const isValid = isString(value.requestId) && isCommandView(value.command) && isOneOf(value.state, SESSION_STATES);
  return isValid ? (value as unknown as CommandResponse) : null;
}

export function parseTransactions(value: unknown): TransactionSummary[] | null {
  if (!isRecord(value) || !Array.isArray(value.transactions)) return null;
  return value.transactions.every(isTransactionSummary) ? (value.transactions as TransactionSummary[]) : null;
}

export function parseDiagnostics(value: unknown): Diagnostics | null {
  if (!isRecord(value)) return null;
  const isValid =
    isRecord(value.citrineos) &&
    isBoolean(value.citrineos.apiReachable) &&
    isBoolean(value.citrineos.dataLayerReachable) &&
    isRecord(value.history) &&
    isNumber(value.history.duplicateEventRowsIgnored) &&
    Array.isArray(value.history.orphanedTransactions) &&
    Array.isArray(value.warnings) &&
    isRecord(value.realtime) &&
    isNumber(value.realtime.pollIntervalMs);
  return isValid ? (value as unknown as Diagnostics) : null;
}
