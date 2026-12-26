export type OutgoingParams = { id: string; role: 'caller'; conversation_id: string };
type Post = (path: string, payload?: unknown, options?: { timeout: number }) => Promise<{ data: any }>;

// Keep one id across an ambiguous HTTP result. Aborting also covers a start
// that is still in flight on the server, through its cancellation tombstone.
export async function startOutgoingCall(callId: string, conversationId: string, account: string, mode: string, deps: {
  post: Post;
  isCurrent: () => boolean;
  claim: (params: OutgoingParams) => boolean;
}): Promise<OutgoingParams> {
  try {
    const { data } = await deps.post('/calls/start', {
      conversation_id: conversationId, mode, call_id: callId,
    }, { timeout: 10000 });
    if (!deps.isCurrent() || data?.id !== callId || data?.caller_id !== account ||
        data?.conversation_id !== conversationId || data?.ended_at ||
        !['ringing', 'accepted', 'answered', 'connecting', 'active', 'reconnecting'].includes(data?.status)) {
      throw new Error('Call unavailable');
    }
    const params: OutgoingParams = { id: callId, role: 'caller', conversation_id: conversationId };
    if (!deps.claim(params)) throw new Error('Call unavailable');
    return params;
  } catch (error) {
    // Never use a different account's credentials to clean up an old reservation.
    for (let attempt = 0; attempt < 3 && deps.isCurrent(); attempt++) {
      try {
        await deps.post(`/calls/${callId}/abort-start`, undefined, { timeout: 3000 });
        break;
      } catch (cleanupError: any) {
        if ([401, 403, 409].includes(cleanupError?.response?.status)) break;
      }
    }
    throw error;
  }
}
