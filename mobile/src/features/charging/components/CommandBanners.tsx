import { Banner } from '../../../components/primitives';
import type { SessionView } from '../../../types';
import { ago } from '../../../utils/format';
import type { LocalAuthorization } from '../store';
import type { Operation } from '../rules';

const RECENT_COMMAND_WINDOW_MS = 10 * 60_000;

const kindLabel = (operation: Operation) => (operation.kind === 'start' ? 'Start' : 'Stop');
const transportLabel = (operation: Operation) => (operation.via === 'ble' ? 'Bluetooth' : 'the cloud');

/** The outcome of the user's last command: refused, uncertain, or unconfirmed. */
export function CommandBanners({
  operation,
  view,
  isBle,
  now,
}: {
  operation: Operation | null;
  view: SessionView | null;
  isBle: boolean;
  now: number;
}) {
  const lastCommand = !isBle ? view?.lastCommand : null;
  const showLastCommand =
    lastCommand !== null &&
    lastCommand !== undefined &&
    (lastCommand.phase === 'failed' || lastCommand.phase === 'unconfirmed') &&
    now - Date.parse(lastCommand.sentAt) < RECENT_COMMAND_WINDOW_MS;

  return (
    <>
      {operation?.status === 'failed' ? (
        <Banner
          tone="bad"
          title={`${kindLabel(operation)} was rejected (${operation.via === 'ble' ? 'Bluetooth' : 'cloud'})`}
        >
          {operation.message ?? ''}
        </Banner>
      ) : null}
      {operation?.status === 'uncertain' ? (
        <Banner tone="warn" title="Result unknown">
          {`No response to the ${operation.kind} request over ${transportLabel(operation)} (${operation.message ?? 'timeout'}). Checking the real state; the command is not retried automatically and the other transport is not used.`}
        </Banner>
      ) : null}
      {showLastCommand && lastCommand ? (
        <Banner
          tone={lastCommand.phase === 'failed' ? 'bad' : 'warn'}
          title={
            lastCommand.phase === 'failed'
              ? `Last ${lastCommand.kind} failed`
              : `Last ${lastCommand.kind} not confirmed`
          }
        >
          {lastCommand.detail ?? ''}
        </Banner>
      ) : null}
    </>
  );
}

export function LocalAuthorizationBanner({
  authorization,
  now,
}: {
  authorization: LocalAuthorization | null;
  now: number;
}) {
  if (!authorization) return null;
  const accepted = authorization.result === 'accepted';
  return (
    <Banner
      tone={accepted ? 'ok' : 'bad'}
      title={accepted ? 'Local authorization: accepted' : 'Local authorization: refused'}
    >
      {`${authorization.detail} (${ago(authorization.at, now)})`}
    </Banner>
  );
}

export function OrphanedSessionBanner({ view, isBle }: { view: SessionView | null; isBle: boolean }) {
  const hasOrphan = !isBle && view?.warnings.some((warning) => warning.code === 'orphaned_transaction');
  if (!hasOrphan) return null;
  return (
    <Banner tone="warn" title="Stale session record in CitrineOS">
      An earlier session was never closed by the charger. It is not shown as an active session. The first start attempt
      may be refused and succeed on retry.
    </Banner>
  );
}
