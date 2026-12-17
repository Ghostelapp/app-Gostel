/** All SDP/ICE/control mutations for a call go through one asynchronous lane.
 * Only successfully handled messages are acknowledged locally. */
export class CallSignalQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private processed = new Set<string>();
  private closed = false;

  enqueue(id: string, handle: () => Promise<boolean | void>): Promise<void> {
    const operation = this.tail.then(async () => {
      if (this.closed || (id && this.processed.has(id))) return;
      const result = await handle();
      if (id && result !== false) this.processed.add(id);
    });
    this.tail = operation.catch(() => {});
    return operation;
  }

  close() {
    this.closed = true;
    this.processed.clear();
  }
}
