import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';
import { s } from '../src/components/theme';
import { ChargerDetails } from '../src/features/charging/components/ChargerDetails';
import { ChargingControls } from '../src/features/charging/components/ChargingControls';
import { ChargingStatus } from '../src/features/charging/components/ChargingStatus';
import {
  CommandBanners,
  LocalAuthorizationBanner,
  OrphanedSessionBanner,
} from '../src/features/charging/components/CommandBanners';
import { ConnectionStatus } from '../src/features/charging/components/ConnectionStatus';
import { DataFreshness } from '../src/features/charging/components/DataFreshness';
import { LinkBanner } from '../src/features/charging/components/LinkBanner';
import { LocalConnectionCard } from '../src/features/charging/components/LocalConnectionCard';
import { TransportSelector } from '../src/features/charging/components/TransportSelector';
import { useChargerScreen } from '../src/features/charging/hooks';

export default function ChargerScreen() {
  const router = useRouter();
  const screen = useChargerScreen();
  const isBle = screen.mode === 'ble';

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <ConnectionStatus backend={screen.backend} blePhase={screen.ble.phase} />
      <TransportSelector mode={screen.mode} onSelect={screen.actions.selectTransport} />
      <LinkBanner isBle={isBle} linkUsable={screen.linkUsable} backend={screen.backend} now={screen.now} />
      <ChargerDetails view={screen.view} charger={screen.charger} ble={screen.ble} isBle={isBle} />
      <ChargingStatus view={screen.view} linkUsable={screen.linkUsable} isBle={isBle} />
      <DataFreshness
        view={screen.view}
        isBle={isBle}
        backend={screen.backend}
        webSocket={screen.webSocket}
        ble={screen.ble}
        now={screen.now}
      />
      <OrphanedSessionBanner view={screen.view} isBle={isBle} />
      <CommandBanners operation={screen.operation} view={screen.view} isBle={isBle} now={screen.now} />
      {isBle ? <LocalAuthorizationBanner authorization={screen.localAuthorization} now={screen.now} /> : null}
      <ChargingControls
        isBle={isBle}
        eligibility={screen.startEligibility}
        operation={screen.operation}
        canRetry={screen.canRetry}
        canDismiss={screen.canDismiss}
        showSessionLink={screen.showSessionLink}
        onStart={screen.actions.start}
        onRetry={screen.actions.retry}
        onDismiss={screen.actions.dismiss}
        onOpenSession={() => router.navigate('/session')}
      />
      <LocalConnectionCard
        ble={screen.ble}
        onConnect={screen.actions.connectBle}
        onDisconnect={screen.actions.disconnectBle}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
});
