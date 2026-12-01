import { StyleSheet, Text } from 'react-native';
import { Card } from '../../../components/primitives';
import { colors } from '../../../components/theme';
import type { LogEntry } from '../../charging/store';
import { typography } from '../../../components/typography';

const VISIBLE_ENTRIES = 25;

export function EventLog({ entries }: { entries: LogEntry[] }) {
  return (
    <Card title="App events (this run)">
      {entries.length === 0 ? <Text style={typography.note}>No events yet.</Text> : null}
      {entries.slice(0, VISIBLE_ENTRIES).map((entry) => (
        <Text
          key={entry.id}
          style={[
            styles.line,
            entry.level === 'error' && { color: colors.danger },
            entry.level === 'warn' && { color: colors.warning },
          ]}
        >
          {`${new Date(entry.at).toLocaleTimeString()}  ${entry.text}`}
        </Text>
      ))}
      <Text style={typography.note}>Application events only. This is not an OCPP message log.</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  line: { fontSize: 12, color: colors.text, lineHeight: 17 },
});
