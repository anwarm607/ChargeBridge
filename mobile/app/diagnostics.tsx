import { ScrollView, StyleSheet } from 'react-native';
import { s } from '../src/components/theme';
import { BluetoothCard } from '../src/features/diagnostics/components/BluetoothCard';
import { ChargerSessionCard } from '../src/features/diagnostics/components/ChargerSessionCard';
import { ConnectivityCard } from '../src/features/diagnostics/components/ConnectivityCard';
import { EventLog } from '../src/features/diagnostics/components/EventLog';
import { TransactionHistory } from '../src/features/diagnostics/components/TransactionHistory';
import { WarningsCard } from '../src/features/diagnostics/components/WarningsCard';
import { useDiagnosticsScreen } from '../src/features/diagnostics/useDiagnosticsScreen';

export default function DiagnosticsScreen() {
  const screen = useDiagnosticsScreen();
  const warnings = screen.diagnostics?.warnings ?? screen.cloudSession?.warnings ?? [];

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <ConnectivityCard
        backend={screen.backend}
        webSocket={screen.webSocket}
        charger={screen.charger}
        diagnostics={screen.diagnostics}
        now={screen.now}
      />
      <BluetoothCard ble={screen.ble} now={screen.now} />
      <ChargerSessionCard charger={screen.charger} session={screen.cloudSession} diagnostics={screen.diagnostics} />
      <WarningsCard warnings={warnings} diagnostics={screen.diagnostics} />
      <TransactionHistory transactions={screen.transactions} />
      <EventLog entries={screen.log} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
});
