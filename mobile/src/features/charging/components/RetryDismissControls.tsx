import { StyleSheet, View } from 'react-native';
import { Button } from '../../../components/primitives';
import { spacing } from '../../../components/theme';

interface Props {
  canRetry: boolean;
  canDismiss: boolean;
  onRetry(): void;
  onDismiss(): void;
}

/** Follow-up actions for a command that did not complete. Which ones are offered is decided by the charging rules. */
export function RetryDismissControls({ canRetry, canDismiss, onRetry, onDismiss }: Props) {
  if (!canRetry && !canDismiss) return null;

  return (
    <View style={styles.row}>
      {canRetry ? <Button title="Retry same request" variant="ghost" onPress={onRetry} /> : null}
      {canDismiss ? <Button title="Dismiss" variant="ghost" onPress={onDismiss} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: spacing.md, justifyContent: 'center' },
});
