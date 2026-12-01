import { StyleSheet, Text, View } from 'react-native';
import { Button, Card } from '../../../components/primitives';
import { c, s } from '../../../components/theme';
import type { TransportMode } from '../rules';

const HINT: Record<TransportMode, string> = {
  ble: 'Commands go over Bluetooth directly to the charger. No internet needed.',
  cloud: 'Commands go through the ChargeBridge backend and CitrineOS.',
};

/** The user chooses the transport explicitly; the app never switches it on its own. */
export function TransportSelector({
  mode,
  onSelect,
}: {
  mode: TransportMode;
  onSelect: (mode: TransportMode) => void;
}) {
  return (
    <Card title="Transport (you choose)">
      <View style={styles.buttons}>
        <View style={styles.button}>
          <Button title="Cloud" variant={mode === 'cloud' ? 'primary' : 'ghost'} onPress={() => onSelect('cloud')} />
        </View>
        <View style={styles.button}>
          <Button
            title="Local (Bluetooth)"
            variant={mode === 'ble' ? 'primary' : 'ghost'}
            onPress={() => onSelect('ble')}
          />
        </View>
      </View>
      <Text style={styles.hint} testID="current-transport">
        {HINT[mode]}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: 'row', gap: s.md, justifyContent: 'center' },
  button: { flex: 1 },
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
});
