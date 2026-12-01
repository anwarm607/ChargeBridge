/** Application state for the charging feature. Plain state and simple setters only: orchestration lives in the sibling modules. */
import { create } from 'zustand';
import type { BleState } from '../../transport/ble/bleState';
import { INITIAL_BLE_STATE } from '../../transport/ble/bleState';
import type { ChargerSummary, ConnectionState, Diagnostics, SessionView, TransactionSummary } from '../../types';
import type { Operation, TransportMode } from './rules';

export interface BackendStatus {
  reachable: boolean | null; // null until the first answer
  lastOkAt: number | null;
  error: string | null;
}

export interface WebSocketStatus {
  state: ConnectionState;
  attempt: number;
  lastMessageAt: number | null;
}

export interface LocalAuthorization {
  result: string;
  detail: string;
  at: number;
}

export interface LogEntry {
  id: number;
  at: number;
  text: string;
  level: 'info' | 'warn' | 'error';
}

const MAX_LOG_ENTRIES = 60;

interface ChargingState {
  mode: TransportMode; // chosen by the user and never changed automatically
  backend: BackendStatus;
  webSocket: WebSocketStatus;
  charger: ChargerSummary | null;
  cloudSession: SessionView | null;
  /** When (phone clock) the cloud session was received. Reconciliation only trusts observations newer than the command. */
  cloudSessionReceivedAt: number | null;
  transactions: TransactionSummary[];
  diagnostics: Diagnostics | null;
  ble: BleState;
  localAuthorization: LocalAuthorization | null;
  operation: Operation | null;
  log: LogEntry[];

  setMode(mode: TransportMode): void;
  applyCloudObservation(observation: { charger: ChargerSummary; session: SessionView; receivedAt: number }): void;
  markBackendUnreachable(error: string): void;
  setWebSocketState(state: ConnectionState, attempt: number): void;
  noteWebSocketMessage(at: number): void;
  setTransactions(transactions: TransactionSummary[]): void;
  setDiagnostics(diagnostics: Diagnostics | null): void;
  setBleState(ble: BleState): void;
  setLocalAuthorization(authorization: LocalAuthorization | null): void;
  setOperation(operation: Operation | null): void;
  addLogEntry(entry: LogEntry): void;
}

export const useChargingStore = create<ChargingState>((set) => ({
  mode: 'cloud',
  backend: { reachable: null, lastOkAt: null, error: null },
  webSocket: { state: 'idle', attempt: 0, lastMessageAt: null },
  charger: null,
  cloudSession: null,
  cloudSessionReceivedAt: null,
  transactions: [],
  diagnostics: null,
  ble: INITIAL_BLE_STATE,
  localAuthorization: null,
  operation: null,
  log: [],

  setMode: (mode) => set({ mode }),
  applyCloudObservation: ({ charger, session, receivedAt }) =>
    set({
      charger,
      cloudSession: session,
      cloudSessionReceivedAt: receivedAt,
      backend: { reachable: true, lastOkAt: receivedAt, error: null },
    }),
  markBackendUnreachable: (error) =>
    set((state) => ({ backend: { reachable: false, lastOkAt: state.backend.lastOkAt, error } })),
  setWebSocketState: (wsState, attempt) =>
    set((state) => ({ webSocket: { ...state.webSocket, state: wsState, attempt } })),
  noteWebSocketMessage: (at) => set((state) => ({ webSocket: { ...state.webSocket, lastMessageAt: at } })),
  setTransactions: (transactions) => set({ transactions }),
  setDiagnostics: (diagnostics) => set({ diagnostics }),
  setBleState: (ble) => set({ ble }),
  setLocalAuthorization: (localAuthorization) => set({ localAuthorization }),
  setOperation: (operation) => set({ operation }),
  addLogEntry: (entry) => set((state) => ({ log: [entry, ...state.log].slice(0, MAX_LOG_ENTRIES) })),
}));

export type { ChargingState };
