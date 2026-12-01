import { StyleSheet, Text, View } from 'react-native';
import { Pill } from '../../../components/primitives';
import { colors, spacing, type Tone } from '../../../components/theme';
import type { BlePhase } from '../../../transport/ble/bleState';
import type { BackendStatus } from '../store';

function cloudPill(backend: BackendStatus): { label: string; tone: Tone } {
  if (backend.reachable === null) return { label: 'Cloud: connecting', tone: 'neutral' };
  if (backend.reachable) return { label: 'Cloud backend reachable', tone: 'ok' };
  return { label: 'Cloud backend unreachable', tone: 'bad' };
}

function bluetoothPill(phase: BlePhase): { label: string; tone: Tone } {
  if (phase === 'connected') return { label: 'Bluetooth: connected', tone: 'ok' };
  if (phase === 'idle') return { label: 'Bluetooth: not connected', tone: 'neutral' };
  if (phase === 'error') return { label: `Bluetooth: ${phase}`, tone: 'bad' };
  return { label: `Bluetooth: ${phase}`, tone: 'warn' };
}

/** Application name plus the status of both transports. */
export function ConnectionStatus({ backend, blePhase }: { backend: BackendStatus; blePhase: BlePhase }) {
  const cloud = cloudPill(backend);
  const bluetooth = bluetoothPill(blePhase);
  return (
    <View style={styles.header}>
      <Text style={styles.brand}>ChargeBridge</Text>
      <View style={styles.pills}>
        <Pill label={cloud.label} tone={cloud.tone} />
        <Pill label={bluetooth.label} tone={bluetooth.tone} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.sm },
  pills: { gap: spacing.xs },
  brand: { fontSize: 30, fontWeight: '800', color: colors.primary },
});
