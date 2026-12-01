/** Screen-specific state and actions for the charging feature. Screens get understandable data; rules live in rules.ts. */
import { useShallow } from 'zustand/react/shallow';
import { useNow } from '../../hooks/useNow';
import { selectActiveView, selectLinkUsable } from './activeView';
import { runCommand, dismissFailedOperation, retryUncertainOperation } from './commands';
import { connectBle, disconnectBle } from './bleLink';
import { selectTransport } from './lifecycle';
import {
  canDismissOperation,
  canRetryOperation,
  checkStartEligibility,
  checkStopEligibility,
  hasActiveSession,
} from './rules';
import { useChargingStore } from './store';

/** The selected transport's session view, re-evaluated every second so its freshness keeps ageing on screen. */
function useSelectedTransportView() {
  const { mode, cloudSession, ble, backend } = useChargingStore(
    useShallow((state) => ({
      mode: state.mode,
      cloudSession: state.cloudSession,
      ble: state.ble,
      backend: state.backend,
    })),
  );
  const now = useNow(1000);
  const snapshot = { mode, cloudSession, ble, backend };
  return { now, mode, view: selectActiveView(snapshot, now), linkUsable: selectLinkUsable(snapshot) };
}

export function useChargerScreen() {
  const { now, mode, view, linkUsable } = useSelectedTransportView();
  const { backend, charger, webSocket, ble, operation, localAuthorization } = useChargingStore(
    useShallow((state) => ({
      backend: state.backend,
      charger: state.charger,
      webSocket: state.webSocket,
      ble: state.ble,
      operation: state.operation,
      localAuthorization: state.localAuthorization,
    })),
  );

  return {
    now,
    mode,
    view,
    linkUsable,
    backend,
    charger,
    webSocket,
    ble,
    operation,
    localAuthorization,
    startEligibility: checkStartEligibility({ view, operation, linkUsable }),
    showSessionLink: view !== null && hasActiveSession(view),
    canRetry: operation !== null && canRetryOperation(operation),
    canDismiss: operation !== null && canDismissOperation(operation),
    actions: {
      start: () => void runCommand('start'),
      retry: () => void retryUncertainOperation(),
      dismiss: dismissFailedOperation,
      selectTransport,
      connectBle: () => {
        selectTransport('ble');
        void connectBle();
      },
      disconnectBle: () => void disconnectBle(),
    },
  };
}

export function useSessionScreen() {
  const { now, mode, view, linkUsable } = useSelectedTransportView();
  const { backend, ble, operation } = useChargingStore(
    useShallow((state) => ({ backend: state.backend, ble: state.ble, operation: state.operation })),
  );

  return {
    now,
    isBle: mode === 'ble',
    view,
    linkUsable,
    backend,
    ble,
    operation,
    stopEligibility: checkStopEligibility({ view, operation, linkUsable }),
    canRetry: operation !== null && canRetryOperation(operation),
    canDismiss: operation !== null && canDismissOperation(operation),
    actions: {
      stop: () => void runCommand('stop'),
      retry: () => void retryUncertainOperation(),
      dismiss: dismissFailedOperation,
    },
  };
}
