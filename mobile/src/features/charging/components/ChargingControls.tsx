import { Button } from '../../../components/primitives';
import type { Eligibility, Operation } from '../rules';
import { RetryDismissControls } from './RetryDismissControls';

interface Props {
  isBle: boolean;
  eligibility: Eligibility;
  operation: Operation | null;
  canRetry: boolean;
  canDismiss: boolean;
  showSessionLink: boolean;
  onStart(): void;
  onRetry(): void;
  onDismiss(): void;
  onOpenSession(): void;
}

const START_HINT: Record<'ble' | 'cloud', string> = {
  ble: 'Sends the local token over Bluetooth. EVerest decides; charging is shown only once it reports Charging.',
  cloud: 'Sends a remote start through CitrineOS. Charging is shown only once the charger reports it.',
};

export function ChargingControls({
  isBle,
  eligibility,
  operation,
  canRetry,
  canDismiss,
  showSessionLink,
  onStart,
  onRetry,
  onDismiss,
  onOpenSession,
}: Props) {
  const isStarting = operation?.status === 'in_flight' && operation.kind === 'start';
  const hint = eligibility.allowed ? START_HINT[isBle ? 'ble' : 'cloud'] : eligibility.reason;

  return (
    <>
      <Button title="Start charging" onPress={onStart} disabled={!eligibility.allowed} busy={isStarting} hint={hint} />
      <RetryDismissControls canRetry={canRetry} canDismiss={canDismiss} onRetry={onRetry} onDismiss={onDismiss} />
      {showSessionLink ? <Button title="View charging session" variant="ghost" onPress={onOpenSession} /> : null}
    </>
  );
}
