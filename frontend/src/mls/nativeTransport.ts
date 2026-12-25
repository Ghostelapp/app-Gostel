// Native Rust only returns a sealed snapshot;
// the existing vault remains responsible for committing it before publication.
export type NativeMLSModule = {
  abiVersion(): Promise<number>;
  invoke(input: string): Promise<string>;
};
const unavailable = () => new Error('Native MLS unavailable. Rebuild the application with the GhostelMLS module.');
export function createNativeTransport(module: NativeMLSModule | null, timeoutMs = 30000) {
  let tail = Promise.resolve();
  let pending = 0;
  let closed = false;
  let poisoned = false;
  let verified = false;
  let abortActive: (() => void) | undefined;

  const invoke = (input: string): Promise<string> => {
    if (closed || poisoned || !module) return Promise.reject(unavailable());
    if (pending >= 16) return Promise.reject(new Error('Native MLS queue is full'));
    pending++;
    const job = tail.then(async () => {
      if (closed || poisoned) throw unavailable();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          abortActive = () => reject(unavailable());
          timer = setTimeout(() => {
            // The native computation cannot be cancelled. Discard its result;
            // block further native invocations until the host is re-created.
            poisoned = true;
            reject(unavailable());
          }, timeoutMs);
        });
        const work = (async () => {
          if (!verified) {
            if (await module.abiVersion() !== 1) {
              poisoned = true;
              throw unavailable();
            }
            if (closed || poisoned) throw unavailable();
            verified = true;
          }
          if (closed || poisoned) throw unavailable();
          const response = await module.invoke(input);
          if (typeof response !== 'string') {
            poisoned = true;
            throw unavailable();
          }
          return response;
        })();
        const response = await Promise.race([work, deadline]);
        if (closed || poisoned) throw unavailable();
        return response;
      } catch {
        // Do not leak native exception payloads, and never retry with WASM.
        poisoned = true;
        throw unavailable();
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        abortActive = undefined;
      }
    });
    tail = job.then(() => undefined, () => undefined);
    return job.finally(() => { pending--; });
  };
  return {
    invoke,
    close() {
      closed = true;
      abortActive?.();
    },
  };
}
