/** When to poll the cloud backend. Pure: the caller owns the timer. */

export const CLOUD_POLL_INTERVAL_MS = 5_000;
export const CLOUD_POLL_INTERVAL_WHILE_LOCAL_MS = 30_000;
export const CLOUD_POLL_MAX_BACKOFF_MS = 60_000;

export interface PollPolicyInput {
  appIsActive: boolean;
  usingLocalTransport: boolean; // Bluetooth is the selected transport, so the cloud is only a secondary view
  consecutiveFailures: number;
}

/** Delay before the next poll, or null when polling should be paused (app in the background). */
export function nextCloudPollDelayMs({
  appIsActive,
  usingLocalTransport,
  consecutiveFailures,
}: PollPolicyInput): number | null {
  if (!appIsActive) return null;
  if (consecutiveFailures > 0) {
    const backoff = CLOUD_POLL_INTERVAL_MS * 2 ** consecutiveFailures;
    return Math.min(backoff, CLOUD_POLL_MAX_BACKOFF_MS);
  }
  return usingLocalTransport ? CLOUD_POLL_INTERVAL_WHILE_LOCAL_MS : CLOUD_POLL_INTERVAL_MS;
}
