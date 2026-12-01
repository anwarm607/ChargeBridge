import { StyleSheet, Text } from 'react-native';
import { Banner, Card, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { Diagnostics, Warning } from '../../../types';
import { shortId } from '../../../utils/format';

export function WarningsCard({ warnings, diagnostics }: { warnings: Warning[]; diagnostics: Diagnostics | null }) {
  const orphanCount = diagnostics?.history.orphanedTransactions.length ?? 0;
  const hasWarnings = warnings.length > 0 || orphanCount > 0;

  if (!hasWarnings) {
    const detail = diagnostics
      ? `${diagnostics.history.duplicateEventRowsIgnored} duplicate event rows ignored in the last ${diagnostics.history.transactionsConsidered} transactions.`
      : '';
    return (
      <Card title="Warnings">
        <Text style={styles.note}>None. {detail}</Text>
      </Card>
    );
  }

  return (
    <Card title="Warnings">
      {warnings.map((warning, index) => (
        <Banner
          key={`${warning.code}-${warning.transactionId}-${index}`}
          tone="warn"
          title={warning.code.replace(/_/g, ' ')}
        >
          {`${warning.transactionId ? `${shortId(warning.transactionId)}: ` : ''}${warning.message}`}
        </Banner>
      ))}
      {diagnostics ? (
        <Row label="Duplicate event rows ignored" value={String(diagnostics.history.duplicateEventRowsIgnored)} />
      ) : null}
      {diagnostics && diagnostics.history.eventConflicts.length > 0 ? (
        <Row label="Event conflicts" value={String(diagnostics.history.eventConflicts.length)} tone="bad" />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, color: c.muted, lineHeight: 18 },
});
