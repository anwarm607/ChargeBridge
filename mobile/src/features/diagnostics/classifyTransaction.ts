/** How a CitrineOS transaction is described in the history list. Pure: the screen only renders the result. */
import type { Tone } from '../../components/theme';
import type { TransactionSummary } from '../../types';
import { classifyTransactionOutcome, type TransactionOutcome } from '../charging/transactionOutcome';

export interface TransactionClassification {
  label: string;
  tone: Tone;
  note: string | null;
}

const CLASSIFICATIONS: Record<TransactionOutcome, TransactionClassification> = {
  orphaned: {
    label: 'Orphaned',
    tone: 'warn',
    note: 'CSMS still flags this active, but the charger reported otherwise.',
  },
  live: { label: 'In progress', tone: 'ok', note: null },
  closed_by_csms: {
    label: 'Closed by CSMS',
    tone: 'warn',
    note: 'No end event was ever received; energy shown may be incomplete.',
  },
  completed: { label: 'Completed', tone: 'ok', note: null },
  no_charge: { label: 'No charge', tone: 'neutral', note: null },
};

export function classifyTransaction(transaction: TransactionSummary): TransactionClassification {
  return CLASSIFICATIONS[classifyTransactionOutcome(transaction)];
}
