import { useChargingStore, type LogEntry } from './store';

let nextEntryId = 0;

/** Records a meaningful application event: shown in Diagnostics and written to logcat so an offline run can be audited later. */
export function logEvent(text: string, level: LogEntry['level'] = 'info'): void {
  nextEntryId += 1;
  useChargingStore.getState().addLogEntry({ id: nextEntryId, at: Date.now(), text, level });
  console.log(`[CB] ${level} ${text}`);
}
