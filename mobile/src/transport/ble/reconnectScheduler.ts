export interface ReconnectOptions {
  /** Wait before each attempt. Its length is the maximum number of attempts. */
  delaysMs: readonly number[];
  /** Runs one reconnect attempt. Rejecting means "failed, try again later". */
  attempt(attemptNumber: number): Promise<void>;
  onExhausted(attempts: number): void;
}

/**
 * Retries a reconnect with a bounded backoff. A failed attempt always schedules the next one, however the attempt
 * itself is serialized by its caller, so reconnecting cannot silently stop after the first failure.
 */
export class ReconnectScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attemptsMade = 0;
  private isAttempting = false;
  private isCancelled = false;

  constructor(private readonly options: ReconnectOptions) {}

  /** Start the retry sequence. Does nothing if it is already waiting or attempting. */
  start(): void {
    if (this.timer || this.isAttempting) return;
    this.isCancelled = false;
    this.scheduleNext();
  }

  /** Forget previous failures, so the next sequence starts with the shortest delay. */
  reset(): void {
    this.attemptsMade = 0;
  }

  /** Stop waiting. An attempt that is already running finishes, but no further attempt is scheduled. */
  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.isCancelled = true;
  }

  private scheduleNext(): void {
    if (this.attemptsMade >= this.options.delaysMs.length) {
      this.options.onExhausted(this.attemptsMade);
      return;
    }

    const delay = this.options.delaysMs[this.attemptsMade] ?? 0;
    this.timer = setTimeout(() => void this.runAttempt(), delay);
  }

  private async runAttempt(): Promise<void> {
    this.timer = null;
    this.isAttempting = true;
    this.attemptsMade += 1;
    try {
      await this.options.attempt(this.attemptsMade);
      this.attemptsMade = 0;
    } catch {
      this.isAttempting = false;
      if (!this.isCancelled) this.scheduleNext();
      return;
    }
    this.isAttempting = false;
  }
}
