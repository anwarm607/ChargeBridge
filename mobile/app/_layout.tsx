import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { colors } from '../src/components/theme';
import { pauseChargingApp, resumeChargingApp, startChargingApp } from '../src/features/charging/lifecycle';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** Tab bar icon. The navigator passes its color as a React Native ColorValue, which Ionicons wants as a string. */
function tabIcon(name: IconName) {
  const TabBarIcon = ({ color, size }: { color: unknown; size: number }) => (
    <Ionicons name={name} color={String(color)} size={size} />
  );
  return TabBarIcon;
}

export default function RootLayout() {
  useEffect(() => {
    const stopChargingApp = startChargingApp();

    // Background: drop sockets and stop polling. Foreground: reconnect and read the authoritative state.
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (previousState !== 'active' && nextState === 'active') resumeChargingApp();
      if (previousState === 'active' && nextState !== 'active') pauseChargingApp();
      previousState = nextState;
    });

    return () => {
      subscription.remove();
      stopChargingApp();
    };
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <Tabs
        screenOptions={{
          headerStyle: { backgroundColor: colors.card },
          headerTitleStyle: { color: colors.text, fontWeight: '700' },
          headerShadowVisible: false,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border },
          sceneStyle: { backgroundColor: colors.background },
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Charger', tabBarIcon: tabIcon('flash') }} />
        <Tabs.Screen name="session" options={{ title: 'Session', tabBarIcon: tabIcon('battery-charging') }} />
        <Tabs.Screen name="diagnostics" options={{ title: 'Diagnostics', tabBarIcon: tabIcon('pulse') }} />
      </Tabs>
    </>
  );
}
