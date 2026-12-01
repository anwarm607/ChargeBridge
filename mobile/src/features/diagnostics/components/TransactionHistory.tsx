import { StyleSheet, Text, View } from 'react-native';
import { Card, Pill } from '../../../components/primitives';
import { c, s } from '../../../components/theme';
import type { TransactionSummary } from '../../../types';
import { clockTime, shortId } from '../../../utils/format';
import { classifyTransaction } from '../classifyTransaction';

function detailLine(transaction: TransactionSummary): string {
  const energy = transaction.energyKwh !== null ? transaction.energyKwh.toFixed(3) : '—';
  const ended = transaction.endedAt ? clockTime(transaction.endedAt) : '—';
  const reason = transaction.stoppedReason ? ` · ${transaction.stoppedReason}` : '';
  const duplicates = transaction.duplicateRows ? ` · ${transaction.duplicateRows} duplicate rows ignored` : '';
  return `${energy} kWh · ${clockTime(transaction.startedAt)} → ${ended}${reason}${duplicates}`;
}

export function TransactionHistory({ transactions }: { transactions: TransactionSummary[] }) {
  return (
    <Card title="Recent transactions">
      {transactions.length === 0 ? <Text style={styles.note}>No transactions yet.</Text> : null}
      {transactions.map((transaction) => {
        const classification = classifyTransaction(transaction);
        return (
          <View key={transaction.transactionId} style={styles.item}>
            <View style={styles.itemHeader}>
              <Text style={styles.id}>{shortId(transaction.transactionId)}</Text>
              <Pill label={classification.label} tone={classification.tone} />
            </View>
            <Text style={styles.note}>{detailLine(transaction)}</Text>
            {classification.note ? <Text style={styles.warning}>{classification.note}</Text> : null}
          </View>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, color: c.muted, lineHeight: 18 },
  warning: { fontSize: 13, color: c.amber },
  item: { borderTopWidth: 1, borderTopColor: c.border, paddingTop: s.sm, gap: 4 },
  itemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  id: { fontSize: 15, fontWeight: '700', color: c.text, fontVariant: ['tabular-nums'] },
});
