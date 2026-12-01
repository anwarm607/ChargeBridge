import { PermissionsAndroid, Platform } from 'react-native';
import { State, type BleManager } from 'react-native-ble-plx';
import { ApiError } from '../ChargingTransport';

const ANDROID_12_API_LEVEL = 31;

/** Asks for the runtime permissions BLE scanning and connecting need on this Android version. */
export async function ensureBlePermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;

  const needsNearbyDevicesPermissions = Number(Platform.Version) >= ANDROID_12_API_LEVEL;
  const wanted = needsNearbyDevicesPermissions
    ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION]; // before Android 12 a BLE scan requires location

  const results = await PermissionsAndroid.requestMultiple(wanted);
  const denied = wanted.filter((permission) => results[permission] !== PermissionsAndroid.RESULTS.GRANTED);
  if (denied.length === 0) return;

  const names = denied.map((permission) => permission.split('.').pop()).join(', ');
  throw new ApiError(403, 'permission_denied', `Bluetooth permission denied (${names}). Grant it in system settings.`);
}

/** Returns the adapter state name; throws unless Bluetooth is powered on. */
export async function ensureAdapterPoweredOn(manager: BleManager): Promise<string> {
  const adapterState = await manager.state();
  if (adapterState !== State.PoweredOn) {
    throw new ApiError(503, 'bluetooth_off', `Bluetooth is ${adapterState}. Turn Bluetooth on and try again.`);
  }
  return adapterState;
}
