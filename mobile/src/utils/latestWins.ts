/**
 * Ordering guard for overlapping asynchronous reads of the same data.
 *
 * Call `begin()` when a request starts and `shouldApply(token)` when it completes. A response is applied only if no
 * request that started later has already been applied, so a slow old response can never overwrite a newer one.
 */
export interface LatestWinsGuard {
  begin(): number;
  shouldApply(token: number): boolean;
}

export function createLatestWinsGuard(): LatestWinsGuard {
  let lastStarted = 0;
  let lastApplied = 0;

  return {
    begin() {
      lastStarted += 1;
      return lastStarted;
    },
    shouldApply(token) {
      if (token < lastApplied) return false;
      lastApplied = token;
      return true;
    },
  };
}
