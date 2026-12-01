import { StyleSheet, Text } from 'react-native';
import { Button, Card, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { BlePhase, BleState } from '../../../transport/ble/bleState';
import type { Tone } from '../stateInfo';

const BUSY_PHASES: BlePhase[] = ['permission', 'scanning', 'connecting', 'verifying'];

function phaseTone(phase: BlePhase): Tone {
  if (phase === 'connected') return 'ok';
  if (phase === 'error') return 'bad';
  if (phase === 'idle') return 'neutral';
  return 'warn';
}

interface Props {
  ble: BleState;
  onConnect(): void;
  onDisconnect(): void;
}

/** Entry point for local (Bluetooth) control. */
export function LocalConnectionCard({ ble, onConnect, onDisconnect }: Props) {
  const isBusy = BUSY_PHASES.includes(ble.phase);
  const discoveredText = ble.discovered
    .map((device) => `${device.name ?? 'charger'} (${device.rssi ?? '?'} dBm)`)
    .join(', ');

  return (
    <Card title="Local connection">
      <Text style={styles.hint}>Direct Bluetooth control for use without internet access.</Text>
      <Row label="Adapter" value={ble.adapter} />
      <Row label="Status" value={ble.phase === 'idle' ? 'not connected' : ble.phase} tone={phaseTone(ble.phase)} />
      {ble.discovered.length > 0 ? <Row label="Discovered" value={discoveredText} /> : null}
      {ble.error ? <Text style={styles.warning}>{ble.error}</Text> : null}
      {ble.rejected.map((entry) => (
        <Text key={entry.id} style={styles.warning}>{`Rejected ${entry.id}: ${entry.reason}`}</Text>
      ))}
      {ble.phase === 'connected' ? (
        <Button title="Disconnect Bluetooth" variant="ghost" onPress={onDisconnect} />
      ) : (
        <Button
          title="Connect locally (Bluetooth)"
          variant="ghost"
          busy={isBusy}
          disabled={isBusy}
          onPress={onConnect}
          hint={
            isBusy
              ? 'Scanning for a ChargeBridge charger…'
              : 'Scans for the charger service, connects and verifies the charger identity.'
          }
        />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
  warning: { fontSize: 13, color: c.amber, lineHeight: 18 },
});
