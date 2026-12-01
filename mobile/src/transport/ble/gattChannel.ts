import { ApiError, NetworkError } from '../ChargingTransport';
import { FrameReassembler, encodeFrames, parseResponse, type BleCommand, type BleResponse } from './protocol';

/** The only thing the channel needs from the platform BLE stack. Lets tests run without native modules. */
export interface GattWritePort {
  /** Largest payload that fits one write at the negotiated MTU. */
  readonly maxWriteBytes: number;
  writeCommandChunk(chunk: Uint8Array): Promise<void>;
}

export interface CommandMessage {
  id: string; // the logical request id: preserved on the wire so the response can be correlated with it
  cmd: BleCommand;
  [field: string]: unknown;
}

interface PendingRequest {
  resolve(response: BleResponse): void;
  reject(error: Error): void;
}

/**
 * Request/response over the Command (write) and Response (notify) characteristics.
 *
 * A long message is split into several writes. Two requests must never interleave their chunks, or the gateway would
 * reassemble garbage, so every message is written inside a single-file queue.
 */
export class GattChannel {
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly responseFrames = new FrameReassembler();
  private closedReason: Error | null = null;

  constructor(private readonly port: GattWritePort) {}

  request(message: CommandMessage, responseTimeoutMs: number): Promise<BleResponse> {
    if (this.closedReason) return Promise.reject(this.closedReason);
    if (this.pending.has(message.id)) {
      return Promise.reject(new ApiError(409, 'duplicate_request_id', `Request ${message.id} is already in flight`));
    }

    const response = new Promise<BleResponse>((resolve, reject) => {
      this.pending.set(message.id, { resolve, reject });
    });
    // The write below may fail first; make sure an unobserved rejection of `response` is never reported as unhandled.
    response.catch(() => undefined);

    return this.enqueueWrite(message).then(
      () => this.waitForResponse(message, response, responseTimeoutMs),
      (error: Error) => {
        this.pending.delete(message.id);
        throw error;
      },
    );
  }

  /** Feed raw notification bytes from the Response characteristic. */
  receiveResponseChunk(chunk: Uint8Array): void {
    for (const raw of this.responseFrames.push(chunk)) {
      const response = parseResponse(raw);
      if (!response) continue; // malformed or wrong shape: ignore rather than trust it
      this.pending.get(response.id)?.resolve(response);
    }
  }

  /** The link is gone: fail everything in flight and refuse new requests. */
  close(reason: Error): void {
    this.closedReason = reason;
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
  }

  private enqueueWrite(message: CommandMessage): Promise<void> {
    const written = this.writeQueue.then(() => this.writeAllChunks(message));
    // Keep the queue alive after a failure so later requests are not blocked by an earlier error.
    this.writeQueue = written.catch(() => undefined);
    return written;
  }

  private async writeAllChunks(message: CommandMessage): Promise<void> {
    if (this.closedReason) throw this.closedReason;
    try {
      for (const chunk of encodeFrames(message, this.port.maxWriteBytes)) {
        if (this.closedReason) throw this.closedReason; // stop mid-message if the link dropped
        await this.port.writeCommandChunk(chunk);
      }
    } catch (error) {
      // Some chunks may have reached the gateway, so the command's outcome is unknown.
      throw new NetworkError(`Bluetooth write failed: ${(error as Error).message}`);
    }
  }

  private async waitForResponse(
    message: CommandMessage,
    response: Promise<BleResponse>,
    timeoutMs: number,
  ): Promise<BleResponse> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.pending.delete(message.id);
        reject(new NetworkError(`No answer to ${message.cmd} over Bluetooth within ${timeoutMs / 1000}s`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([response, timeout]);
    } finally {
      clearTimeout(timer);
      this.pending.delete(message.id);
    }
  }
}
