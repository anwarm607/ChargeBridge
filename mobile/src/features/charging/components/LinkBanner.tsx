import { Banner } from '../../../components/primitives';
import { ago } from '../../../utils/format';
import type { BackendStatus } from '../store';

interface Props {
  isBle: boolean;
  linkUsable: boolean;
  backend: BackendStatus;
  now: number;
}

/** Explains why the selected transport cannot be used right now. */
export function LinkBanner({ isBle, linkUsable, backend, now }: Props) {
  if (linkUsable) return null;

  if (isBle) {
    return (
      <Banner tone="warn" title="Not connected over Bluetooth">
        Use &quot;Connect locally (Bluetooth)&quot; below. The cloud backend is not needed for local control.
      </Banner>
    );
  }
  if (backend.reachable === null) return null;

  const lastRead = backend.lastOkAt ? ` (from ${ago(backend.lastOkAt, now)})` : '';
  return (
    <Banner tone="bad" title="Cannot reach the ChargeBridge backend">
      {`Showing the last known data${lastRead}. The charger state cannot be confirmed right now. ${backend.error ?? ''}`}
    </Banner>
  );
}
