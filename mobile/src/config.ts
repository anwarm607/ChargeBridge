import Constants from "expo-constants";
import * as Device from "expo-device";
import { Platform } from "react-native";

/**
 * Application API base URL (the ChargeBridge backend, never CitrineOS directly). Resolution order:
 *  1. EXPO_PUBLIC_API_BASE_URL (explicit, e.g. http://<lan-ip>:4000 for a physical device)
 *  2. Physical device in Expo Go/dev client: the Metro host (the dev machine) on port 4000
 *  3. Android emulator: 10.0.2.2 (the host loopback alias)
 *  4. iOS simulator and everything else: 127.0.0.1
 * No machine-specific address is committed.
 */
function resolveBase(): string {
  const explicit = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  const port = process.env.EXPO_PUBLIC_API_PORT ?? "4000";
  if (Device.isDevice) {
    const host = Constants.expoConfig?.hostUri?.split(":")[0];
    if (host) return `http://${host}:${port}`;
  }
  if (Platform.OS === "android") return `http://10.0.2.2:${port}`;
  return `http://127.0.0.1:${port}`;
}

export const API_BASE = resolveBase();
export const WS_URL = `${API_BASE.replace(/^http/, "ws")}/ws`;
export const CHARGER_ID = process.env.EXPO_PUBLIC_CHARGER_ID ?? "cp001";
export const HTTP_TIMEOUT_MS = 10_000;
