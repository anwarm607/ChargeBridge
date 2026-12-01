import type { TransactionSummary } from '../../types';

/** What happened to a CitrineOS transaction. The single place that decides it; screens only choose the wording. */
export type TransactionOutcome = 'live' | 'orphaned' | 'closed_by_csms' | 'completed' | 'no_charge';

export function classifyTransactionOutcome(
  transaction: Pick<TransactionSummary, 'assessment' | 'endedAt' | 'everCharged'>,
): TransactionOutcome {
  if (transaction.assessment === 'orphaned') return 'orphaned';
  if (transaction.assessment === 'live') return 'live';

  // CitrineOS can close an abandoned transaction itself: it becomes inactive but has no end time and no Ended event.
  const closedByCsms = transaction.endedAt === null;
  if (closedByCsms) return 'closed_by_csms';
  return transaction.everCharged ? 'completed' : 'no_charge';
}
