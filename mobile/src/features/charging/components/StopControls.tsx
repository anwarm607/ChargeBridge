import { Button } from '../../../components/primitives';
import type { Eligibility, Operation } from '../rules';

interface Props {
  eligibility: Eligibility;
  operation: Operation | null;
  hasLiveSession: boolean;
  canRetry: boolean;
  canDismiss: boolean;
  onStop(): void;
  onRetry(): void;
  onDismiss(): void;
}

export function StopControls({
  eligibility,
  operation,
  hasLiveSession,
  canRetry,
  canDismiss,
  onStop,
  onRetry,
  onDismiss,
}: Props) {
  const isStopping = operation?.status === 'in_flight' && operation.kind === 'stop';
  const hint = eligibility.allowed || !hasLiveSession ? null : eligibility.reason;

  return (
    <>
      <Button
        title="Stop charging"
        variant="danger"
        onPress={onStop}
        disabled={!eligibility.allowed}
        busy={isStopping}
        hint={hint}
      />
      {canRetry ? <Button title="Retry same request" variant="ghost" onPress={onRetry} /> : null}
      {canDismiss ? <Button title="Dismiss" variant="ghost" onPress={onDismiss} /> : null}
    </>
  );
}
