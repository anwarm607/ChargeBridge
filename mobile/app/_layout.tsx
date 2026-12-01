import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useStore } from '../src/store';
import { c } from '../src/ui/theme';

export default function RootLayout() {
  useEffect(() => {
    const dispose = useStore.getState().init();
    // Foreground/background lifecycle: drop the socket in the background, reconnect and refresh on return.
    let last = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      if (last !== 'active' && next === 'active') useStore.getState().resume();
      else if (last === 'active' && next !== 'active') useStore.getState().pause();
      last = next;
    });
    return () => {
      sub.remove();
      dispose();
    };
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <Tabs
        screenOptions={{
          headerStyle: { backgroundColor: c.card },
          headerTitleStyle: { color: c.text, fontWeight: '700' },
          headerShadowVisible: false,
          tabBarActiveTintColor: c.primary,
          tabBarInactiveTintColor: c.muted,
          tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border },
          sceneStyle: { backgroundColor: c.bg },
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Charger', tabBarIcon: ({ color, size }) => <Ionicons name="flash" color={String(color)} size={size} /> }} />
        <Tabs.Screen name="session" options={{ title: 'Session', tabBarIcon: ({ color, size }) => <Ionicons name="battery-charging" color={String(color)} size={size} /> }} />
        <Tabs.Screen name="diagnostics" options={{ title: 'Diagnostics', tabBarIcon: ({ color, size }) => <Ionicons name="pulse" color={String(color)} size={size} /> }} />
      </Tabs>
    </>
  );
}
