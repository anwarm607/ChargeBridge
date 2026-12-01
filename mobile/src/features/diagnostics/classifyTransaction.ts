/** How a CitrineOS transaction should be described in history. Pure: the screen only renders the result. */
import type { TransactionSummary } from '../../types';
import type { Tone } from '../charging/stateInfo';

export interface TransactionClassification {
  label: string;
  tone: Tone;
  note: string | null;
}

export function classifyTransaction(transaction: TransactionSummary): TransactionClassification {
  if (transaction.assessment === 'orphaned') {
    return {
      label: 'Orphaned',
      tone: 'warn',
      note: 'CSMS still flags this active, but the charger reported otherwise.',
    };
  }
  if (transaction.assessment === 'live') {
    return { label: 'In progress', tone: 'ok', note: null };
  }

  // CitrineOS can close an abandoned transaction itself: it becomes inactive but has no end time and no Ended event.
  const closedByCsms = transaction.endedAt === null;
  if (closedByCsms) {
    return {
      label: 'Closed by CSMS',
      tone: 'warn',
      note: 'No end event was ever received; energy shown may be incomplete.',
    };
  }
  if (transaction.everCharged) return { label: 'Completed', tone: 'ok', note: null };
  return { label: 'No charge', tone: 'neutral', note: null };
}
