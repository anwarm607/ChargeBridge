import { StyleSheet, Text } from 'react-native';
import { Card } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { LogEntry } from '../../charging/store';

const VISIBLE_ENTRIES = 25;

export function EventLog({ entries }: { entries: LogEntry[] }) {
  return (
    <Card title="App events (this run)">
      {entries.length === 0 ? <Text style={styles.note}>No events yet.</Text> : null}
      {entries.slice(0, VISIBLE_ENTRIES).map((entry) => (
        <Text
          key={entry.id}
          style={[
            styles.line,
            entry.level === 'error' && { color: c.red },
            entry.level === 'warn' && { color: c.amber },
          ]}
        >
          {`${new Date(entry.at).toLocaleTimeString()}  ${entry.text}`}
        </Text>
      ))}
      <Text style={styles.note}>Application events only. This is not an OCPP message log.</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, color: c.muted, lineHeight: 18 },
  line: { fontSize: 12, color: c.text, lineHeight: 17 },
});
