export const VOIP_TOKEN_READY_EVENT = 'ghostel.voip.token.ready';

// A later token must trigger another registration even when the initial
// registration is still waiting for Firebase/Expo network requests.
export function createPushRegistrationRunner(register: () => Promise<unknown>) {
  let active = false;
  let pending = false;
  let closed = false;
  return {
    async request() {
      if (closed) return;
      pending = true;
      if (active) return;
      active = true;
      try {
        while (pending && !closed) {
          pending = false;
          try { await register(); } catch { /* push registration is best effort */ }
        }
      } finally { active = false; }
    },
    close() { closed = true; pending = false; },
  };
}
