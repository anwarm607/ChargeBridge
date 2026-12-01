import { ScrollView, StyleSheet } from 'react-native';
import { Banner } from '../src/components/primitives';
import { s } from '../src/components/theme';
import { CommandBanners } from '../src/features/charging/components/CommandBanners';
import {
  SessionStatusCard,
  CommandInProgressBanner,
  SessionDataCard,
} from '../src/features/charging/components/SessionStatusCards';
import { SessionSummary } from '../src/features/charging/components/SessionSummary';
import { StopControls } from '../src/features/charging/components/StopControls';
import { useSessionScreen } from '../src/features/charging/hooks';

export default function SessionScreen() {
  const screen = useSessionScreen();
  const { view } = screen;

  if (!view) {
    const backendDown = screen.backend.reachable === false;
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <Banner tone={backendDown ? 'bad' : 'neutral'} title={backendDown ? 'Backend unreachable' : 'Loading…'}>
          {backendDown ? (screen.backend.error ?? '') : 'Waiting for the first charger update.'}
        </Banner>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <SessionStatusCard
        view={view}
        linkUsable={screen.linkUsable}
        isBle={screen.isBle}
        backend={screen.backend}
        ble={screen.ble}
        now={screen.now}
      />
      <CommandInProgressBanner view={view} />
      <CommandBanners operation={screen.operation} view={view} isBle={screen.isBle} now={screen.now} />
      <SessionSummary view={view} now={screen.now} />
      <SessionDataCard view={view} isBle={screen.isBle} ble={screen.ble} now={screen.now} />
      <StopControls
        eligibility={screen.stopEligibility}
        operation={screen.operation}
        hasLiveSession={view.session !== null}
        canRetry={screen.canRetry}
        canDismiss={screen.canDismiss}
        onStop={screen.actions.stop}
        onRetry={screen.actions.retry}
        onDismiss={screen.actions.dismiss}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
});
