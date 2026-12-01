/** Constants shared by the transports and the BLE mapping. Kept free of Expo imports so they can be used in plain unit tests. */
export const CHARGER_ID = process.env.EXPO_PUBLIC_CHARGER_ID ?? 'cp001';
export const HTTP_TIMEOUT_MS = 10_000;
