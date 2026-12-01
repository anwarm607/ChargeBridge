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
  /** Set when the request timed out or the channel closed. A cancelled request must not start or continue writing. */
  cancelled: boolean;
  chunksWritten: number;
}

/**
 * Request/response over the Command (write) and Response (notify) characteristics.
 *
 * - A long message is split into several writes. Two requests must never interleave their chunks, or the gateway would
 *   reassemble garbage, so every message is written inside a single-file queue.
 * - One deadline covers the whole request: waiting in the queue, every native write, and the response. When it passes,
 *   the request is cancelled and none of its remaining writes run.
 */
export class GattChannel {
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly responseFrames = new FrameReassembler();
  private closedReason: Error | null = null;

  constructor(private readonly port: GattWritePort) {}

  request(message: CommandMessage, deadlineMs: number): Promise<BleResponse> {
    if (this.closedReason) return Promise.reject(this.closedReason);
    if (this.pending.has(message.id)) {
      return Promise.reject(new ApiError(409, 'duplicate_request_id', `Request ${message.id} is already in flight`));
    }

    return new Promise<BleResponse>((resolve, reject) => {
      const request: PendingRequest = { resolve, reject, cancelled: false, chunksWritten: 0 };
      this.pending.set(message.id, request);

      const deadline = setTimeout(
        () => this.cancel(message.id, this.deadlineError(message, request, deadlineMs)),
        deadlineMs,
      );
      const finish = () => {
        clearTimeout(deadline);
        this.pending.delete(message.id);
      };
      request.resolve = (response) => {
        finish();
        resolve(response);
      };
      request.reject = (error) => {
        finish();
        reject(error);
      };

      this.enqueueWrite(message, request).catch((error: Error) => this.cancel(message.id, error));
    });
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
    for (const id of [...this.pending.keys()]) this.cancel(id, reason);
  }

  private cancel(id: string, error: Error): void {
    const request = this.pending.get(id);
    if (!request) return;
    request.cancelled = true;
    request.reject(error);
  }

  /** Nothing was written: the command definitely did not run. Otherwise some of it may have reached the gateway. */
  private deadlineError(message: CommandMessage, request: PendingRequest, deadlineMs: number): Error {
    if (request.chunksWritten === 0) {
      return new ApiError(
        503,
        'write_not_started',
        `${message.cmd} was not sent: Bluetooth was busy for ${deadlineMs / 1000}s`,
      );
    }
    return new NetworkError(`No answer to ${message.cmd} over Bluetooth within ${deadlineMs / 1000}s`);
  }

  private enqueueWrite(message: CommandMessage, request: PendingRequest): Promise<void> {
    const written = this.writeQueue.then(() => this.writeAllChunks(message, request));
    // Keep the queue alive after a failure so later requests are not blocked by an earlier error.
    this.writeQueue = written.catch(() => undefined);
    return written;
  }

  private async writeAllChunks(message: CommandMessage, request: PendingRequest): Promise<void> {
    try {
      for (const chunk of encodeFrames(message, this.port.maxWriteBytes)) {
        if (request.cancelled) return; // timed out or link closed while queued or mid-message: do not write on
        await this.port.writeCommandChunk(chunk);
        request.chunksWritten += 1;
      }
    } catch (error) {
      // Some chunks may have reached the gateway, so the command's outcome is unknown.
      throw new NetworkError(`Bluetooth write failed: ${(error as Error).message}`);
    }
  }
}
