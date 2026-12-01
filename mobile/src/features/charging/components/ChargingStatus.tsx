import { StyleSheet, Text } from 'react-native';
import { Card, Pill } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { SessionView } from '../../../types';
import { stateInfo } from '../stateInfo';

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
        <Text style={styles.hint}>{isBle ? 'No data over Bluetooth yet.' : 'Waiting for charger data…'}</Text>
      </Card>
    );
  }

  const info = stateInfo(view.state);
  const showLastKnown = view.state === 'unknown' && view.lastKnownState !== null;
  return (
    <Card title={title}>
      <Pill label={linkUsable ? info.label : `Last known: ${info.label}`} tone={linkUsable ? info.tone : 'warn'} />
      <Text style={styles.hint} testID="state-hint">
        {info.hint}
      </Text>
      {showLastKnown && view.lastKnownState ? (
        <Text
          style={styles.hint}
        >{`Last known state before the data became uncertain: ${stateInfo(view.lastKnownState).label}.`}</Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
});
