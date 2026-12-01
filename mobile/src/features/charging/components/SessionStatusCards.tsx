import { StyleSheet, Text } from 'react-native';
import { Banner, Card, Pill, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { BleState } from '../../../transport/ble/bleState';
import type { SessionView } from '../../../types';
import { ago, clockTime } from '../../../utils/format';
import type { BackendStatus } from '../store';
import { stateInfo } from '../stateInfo';

interface StatusProps {
  view: SessionView;
  linkUsable: boolean;
  isBle: boolean;
  backend: BackendStatus;
  ble: BleState;
  now: number;
}

/** State pill, plus the reasons the displayed state might be out of date. */
export function SessionStatusCard({ view, linkUsable, isBle, backend, ble, now }: StatusProps) {
  const info = stateInfo(view.state);
  const lastSeenAt = isBle ? (ble.lastKnownObservation?.receivedAt ?? null) : backend.lastOkAt;

  return (
    <>
      <Card title="Charging state">
        <Pill label={linkUsable ? info.label : `Last known: ${info.label}`} tone={linkUsable ? info.tone : 'warn'} />
        <Text style={styles.hint}>{info.hint}</Text>
        {view.state === 'unknown' ? <Text style={styles.warning}>{view.stateReason}</Text> : null}
      </Card>
      {!linkUsable ? (
        <Banner tone="bad" title={isBle ? 'Bluetooth not connected' : 'Backend unreachable'}>
          {isBle
            ? `This is the last known state from ${ago(lastSeenAt, now)}. The charger keeps charging without the link.`
            : `This is the last known state from ${ago(lastSeenAt, now)}.`}
        </Banner>
      ) : null}
    </>
  );
}

/** Shown while the backend is still working on a command (cloud only). */
export function CommandInProgressBanner({ view }: { view: SessionView }) {
  const command = view.command;
  if (!command) return null;

  const title = command.kind === 'start' ? 'Start in progress' : 'Stop in progress';
  const waitingFor = command.kind === 'start' ? 'report charging' : 'end the session';
  const body =
    command.phase === 'uncertain'
      ? 'The backend could not confirm delivery. Waiting for evidence from the charger.'
      : `Command sent. Waiting for the charger to ${waitingFor}.`;
  return (
    <Banner tone="warn" title={title}>
      {body}
    </Banner>
  );
}

export function SessionDataCard({
  view,
  isBle,
  ble,
  now,
}: {
  view: SessionView;
  isBle: boolean;
  ble: BleState;
  now: number;
}) {
  const lastMessage = isBle
    ? ago(ble.observation?.receivedAt ?? null, now)
    : ago(view.freshness.lastOcppMessageAt, now);
  return (
    <Card title="Data">
      <Row
        label="Transport"
        value={isBle ? 'Local Bluetooth LE (macOS gateway to EVerest)' : 'Cloud (CitrineOS via ChargeBridge backend)'}
        testID="transport"
      />
      <Row label="Latest observation" value={`${clockTime(view.observedAt)} (${ago(view.observedAt, now)})`} />
      <Row
        label="Last charger message"
        value={lastMessage}
        tone={view.freshness.connectivity === 'online' ? undefined : 'warn'}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
  warning: { fontSize: 13, color: c.amber, lineHeight: 18 },
});
