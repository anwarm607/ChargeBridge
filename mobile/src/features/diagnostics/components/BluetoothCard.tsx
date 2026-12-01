import { StyleSheet, Text } from 'react-native';
import { Card, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { BleState } from '../../../transport/ble/bleState';
import { measureBleAges } from '../../../transport/ble/sessionMapping';
import { ago } from '../../../utils/format';

function linkTone(phase: BleState['phase']) {
  if (phase === 'connected') return 'ok';
  if (phase === 'error') return 'bad';
  return 'neutral';
}

export function BluetoothCard({ ble, now }: { ble: BleState; now: number }) {
  const { telemetryAgeSeconds } = measureBleAges(ble.observation, now);
  const reconnectText = ble.reconnectAttempt > 0 ? ` (reconnect attempt ${ble.reconnectAttempt})` : '';
  const lastCommandText = ble.lastCommand
    ? `${ble.lastCommand.command}: ${ble.lastCommand.ok ? 'ok' : (ble.lastCommand.error ?? 'error')}`
    : '—';

  return (
    <Card title="Bluetooth (local)">
      <Row label="Adapter" value={ble.adapter} />
      <Row label="Link" value={`${ble.phase}${reconnectText}`} tone={linkTone(ble.phase)} />
      <Row label="Peripheral id" value={ble.device?.id ?? '—'} />
      <Row label="Advertised name" value={ble.device?.name ?? '—'} />
      <Row
        label="Verified identity"
        value={ble.verified ? `${ble.identity?.chargerId} / protocol v${ble.identity?.protocol}` : 'not verified'}
        tone={ble.verified ? 'ok' : 'warn'}
      />
      <Row label="Gateway instance" value={ble.identity ? ble.identity.instance.slice(0, 8) : '—'} />
      <Row label="MTU" value={ble.mtu ? String(ble.mtu) : '—'} />
      <Row label="Last BLE message" value={ago(ble.observation?.receivedAt ?? null, now)} />
      <Row label="EVerest data age" value={telemetryAgeSeconds === null ? '—' : `${telemetryAgeSeconds}s`} />
      <Row label="Last command" value={lastCommandText} />
      <Text style={styles.note}>
        The peripheral id is whatever Android exposes (often the BLE address, which can be randomized). It is not a
        stable charger identity. The charger id is only an identity check after connecting, not device authentication.
        The BLE link is not paired or encrypted in this POC.
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, color: c.muted, lineHeight: 18 },
});
