/** All SDP/ICE mutations for one call use a bounded lane.
 * The caller dispatches terminal control outside this lane to stop media promptly.
 */
export class CallSignalQueueOverflow extends Error {
  constructor() { super('Call signaling queue full'); }
}

export class CallSignalQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private processed = new Set<string>();
  private inflight = new Map<string, Promise<void>>();
  private closed = false;
  private pending = 0;
  private static readonly MAX_PENDING = 256;
  private static readonly MAX_PROCESSED = 2048;

  enqueue(id: string, handle: () => Promise<boolean | void>): Promise<void> {
    if (this.closed || (id && this.processed.has(id))) return Promise.resolve();
    const existing = id && this.inflight.get(id);
    if (existing) return existing;
    if (this.pending >= CallSignalQueue.MAX_PENDING) return Promise.reject(new CallSignalQueueOverflow());
    this.pending++;
    const operation = this.tail.then(async () => {
      if (this.closed || (id && this.processed.has(id))) return;
      const result = await handle();
      if (!this.closed && id && result !== false) {
        this.processed.add(id);
        if (this.processed.size > CallSignalQueue.MAX_PROCESSED) {
          const oldest = this.processed.values().next().value;
          if (oldest) this.processed.delete(oldest);
        }
      }
    }).finally(() => {
      this.pending--;
      if (id) this.inflight.delete(id);
    });
    if (id) this.inflight.set(id, operation);
    this.tail = operation.catch(() => {});
    return operation;
  }

  close() {
    this.closed = true;
    this.processed.clear();
    this.inflight.clear();
  }
}
