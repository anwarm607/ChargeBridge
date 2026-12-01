import { Text } from 'react-native';
import { Card } from '../../../components/primitives';
import type { SessionView } from '../../../types';
import { stateInfo } from '../stateInfo';
import { StateSummary } from './StateSummary';
import { typography } from '../../../components/typography';

/** The current charging state with operator guidance. Shown as "last known" when the link cannot be trusted. */
export function ChargingStatus({
  view,
  linkUsable,
  isBle,
}: {
  view: SessionView | null;
  linkUsable: boolean;
  isBle: boolean;
}) {
  const title = linkUsable ? 'State' : 'Last known state';
  if (!view) {
    return (
      <Card title={title}>
        <Text style={typography.hint}>{isBle ? 'No data over Bluetooth yet.' : 'Waiting for charger data…'}</Text>
      </Card>
    );
  }

  const showLastKnown = view.state === 'unknown' && view.lastKnownState !== null;
  return (
    <Card title={title}>
      <StateSummary state={view.state} linkUsable={linkUsable} hintTestID="state-hint" />
      {showLastKnown && view.lastKnownState ? (
        <Text
          style={typography.hint}
        >{`Last known state before the data became uncertain: ${stateInfo(view.lastKnownState).label}.`}</Text>
      ) : null}
    </Card>
  );
}
