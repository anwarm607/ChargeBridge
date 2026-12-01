import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { refreshDiagnostics, refreshTransactions } from '../charging/cloudSync';
import { useChargingStore } from '../charging/store';
import { useNow } from '../../hooks/useNow';

const DIAGNOSTICS_REFRESH_INTERVAL_MS = 5_000;

/** Diagnostics data, refreshed only while the Diagnostics screen is focused. */
export function useDiagnosticsScreen() {
  const now = useNow(1000);
  const data = useChargingStore(
    useShallow((state) => ({
      backend: state.backend,
      webSocket: state.webSocket,
      charger: state.charger,
      cloudSession: state.cloudSession,
      diagnostics: state.diagnostics,
      transactions: state.transactions,
      ble: state.ble,
      log: state.log,
    })),
  );

  useFocusEffect(
    useCallback(() => {
      const refresh = () => {
        void refreshDiagnostics();
        void refreshTransactions();
      };
      refresh();
      const timer = setInterval(refresh, DIAGNOSTICS_REFRESH_INTERVAL_MS);
      return () => clearInterval(timer);
    }, []),
  );

  return { now, ...data };
}
