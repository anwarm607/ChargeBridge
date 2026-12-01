import { StyleSheet, Text } from 'react-native';
import { Card, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { BleState } from '../../../transport/ble/bleState';
import type { SessionView } from '../../../types';
import { ago } from '../../../utils/format';
import type { BackendStatus, WebSocketStatus } from '../store';
import type { Tone } from '../stateInfo';

const CONNECTIVITY_TONE: Record<string, Tone> = { online: 'ok', stale: 'warn', offline: 'bad', unknown: 'warn' };

interface Props {
  view: SessionView | null;
  isBle: boolean;
  backend: BackendStatus;
  webSocket: WebSocketStatus;
  ble: BleState;
  now: number;
}

function lastHeardLabel({ view, isBle, ble, now }: Props): string {
  if (isBle) return ago(ble.observation?.receivedAt ?? null, now);
  const lastMessageAt = view?.freshness.lastOcppMessageAt;
  return lastMessageAt ? ago(lastMessageAt, now) : '—';
}

function liveUpdatesLabel(webSocket: WebSocketStatus): { value: string; tone: Tone } {
  if (webSocket.state === 'connected') return { value: 'WebSocket (polled by backend)', tone: 'ok' };
  if (webSocket.state === 'idle') return { value: 'off', tone: 'warn' };
  return { value: 'reconnecting', tone: 'warn' };
}

export function DataFreshness(props: Props) {
  const { view, isBle, backend, webSocket, now } = props;
  const freshness = view?.freshness ?? null;
  const liveUpdates = liveUpdatesLabel(webSocket);

  return (
    <Card title="Data freshness">
      <Row
        label={isBle ? 'Local link' : 'Charger (per CitrineOS)'}
        value={freshness ? freshness.connectivity : '—'}
        tone={freshness ? CONNECTIVITY_TONE[freshness.connectivity] : undefined}
      />
      <Row label={isBle ? 'Last status from charger' : 'Last heard from charger'} value={lastHeardLabel(props)} />
      <Row label="Cloud data refreshed" value={ago(backend.lastOkAt, now)} />
      <Row label="Cloud live updates" value={liveUpdates.value} tone={liveUpdates.tone} />
      {freshness && freshness.connectivity !== 'online' ? <Text style={styles.warning}>{freshness.note}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  warning: { fontSize: 13, color: c.amber, lineHeight: 18 },
});
