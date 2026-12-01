/**
 * A unique id for one logical command. It travels as the Idempotency-Key (cloud) and as the command id (BLE),
 * so every layer can correlate the same command. Uniqueness, not secrecy, is what matters here.
 */
export function createRequestId(): string {
  const randomPart = () => Math.random().toString(36).slice(2, 10);
  return `cb-${Date.now().toString(36)}-${randomPart()}${randomPart()}`;
}
