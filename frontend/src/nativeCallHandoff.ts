// A native event is user intent, not authority to join a call. Only the
// authenticated, device-scoped status endpoint may supply session parameters.
export type HandoffResult = 'started' | 'discarded' | 'retry';
export type NativeAnswerParams = { id: string; role: 'callee'; caller_id: string; conversation_id: string };
const LIVE = new Set(['ringing', 'accepted', 'answered', 'connecting', 'active', 'reconnecting']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveNativeAnswer(id: string, account: string, status: any): NativeAnswerParams | null {
  if (!UUID.test(id) || !account || String(status?.id || status?.call_id || '').toLowerCase() !== id.toLowerCase()) return null;
  if (status?.status === 'ringing' && status?.expires_at && Date.parse(status.expires_at) <= Date.now()) return null;
  const members = status?.member_ids;
  const caller = status?.caller_id;
  if (!Array.isArray(members) || members.length !== 2 || !members.includes(account) ||
      typeof caller !== 'string' || caller === account || !members.includes(caller) ||
      typeof status.conversation_id !== 'string' || !status.conversation_id ||
      status.direction !== 'incoming' || status.ended_at || status.endedAt ||
      !LIVE.has(String(status.status).toLowerCase())) return null;
  return { id: String(status.id || status.call_id), role: 'callee', caller_id: caller, conversation_id: status.conversation_id };
}

export async function handoffNativeAnswer(id: string, account: string, deps: {
  status: (id: string) => Promise<unknown>;
  isCurrent: () => boolean;
  isTerminal: (id: string) => Promise<boolean>;
  isActionCurrent?: () => Promise<boolean>;
  start: (params: NativeAnswerParams) => Promise<boolean>;
}): Promise<HandoffResult> {
  if (!UUID.test(id)) return 'discarded';
  if (!account || !deps.isCurrent()) return 'retry';
  try {
    if (await deps.isTerminal(id)) return 'discarded';
    const status = await deps.status(id);
    if (!deps.isCurrent()) return 'retry';
    const params = resolveNativeAnswer(id, account, status);
    if (!params || await deps.isTerminal(id)) return 'discarded';
    if (deps.isActionCurrent && !await deps.isActionCurrent()) return 'discarded';
    if (await deps.isTerminal(id)) return 'discarded';
    if (!deps.isCurrent()) return 'retry';
    return await deps.start(params) ? 'started' : 'discarded';
  } catch (error: any) {
    return [403, 404, 410].includes(error?.response?.status) ? 'discarded' : 'retry';
  }
}

export function classifyNativeEnd(id: string, account: string, status: any, declineOnly = false): 'end' | 'decline' | 'cancel' | null {
  if (!UUID.test(id) || !account ||
      String(status?.id || status?.call_id || '').toLowerCase() !== id.toLowerCase() ||
      !Array.isArray(status?.member_ids) || status.member_ids.length !== 2 ||
      !status.member_ids.includes(account) || !status.member_ids.includes(status.caller_id) ||
      status.ended_at || status.endedAt || !LIVE.has(String(status.status).toLowerCase())) return null;
  const ringing = status.status === 'ringing' && !status.answered_at;
  const incoming = status.caller_id !== account;
  if (declineOnly && (!ringing || !incoming)) return null;
  return ringing ? (incoming ? 'decline' : 'cancel') : 'end';
}

