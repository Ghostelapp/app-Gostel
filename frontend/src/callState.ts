import AsyncStorage from '@react-native-async-storage/async-storage';

export type LocalCallStatus =
  | 'IDLE'
  | 'OUTGOING_RINGING'
  | 'INCOMING_RINGING'
  | 'CONNECTING'
  | 'ACTIVE'
  | 'RECONNECTING'
  | 'ENDED'
  | 'MISSED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'FAILED'
  | 'TIMEOUT';

export type LocalCallState = {
  activeCallId: string;
  callStatus: LocalCallStatus;
  callerId: string;
  calleeId?: string;
  conversationId: string;
  mode: string;
  createdAt?: string;
  expiresAt?: string;
  lastSyncedAt: number;
};

const ACTIVE_CALL_STATE_KEY = 'ghostel_active_call_state_v1';
const TERMINATED_CALL_IDS_KEY = 'ghostel_terminated_call_ids_v1';
const RINGING_STALE_STATE_MS = 2 * 60 * 1000;
const ACTIVE_STALE_STATE_MS = 12 * 60 * 60 * 1000;
const TERMINATED_CALL_TTL_MS = 10 * 60 * 1000;

// AsyncStorage read/modify/write is not atomic. Serialize both keys in this JS
// runtime so cleanup and terminal events cannot race newer state writes.
let storageTail: Promise<void> = Promise.resolve();
function withCallStateStorage<T>(operation: () => Promise<T>): Promise<T> {
  const result = storageTail.then(operation);
  storageTail = result.then(() => undefined, () => undefined);
  return result;
}

export function mapBackendCallStatus(status?: string): LocalCallStatus {
  switch (String(status || '').toLowerCase()) {
    case 'ringing':
      return 'INCOMING_RINGING';
    case 'accepted':
    case 'answered':
    case 'connecting':
      return 'CONNECTING';
    case 'active':
      return 'ACTIVE';
    case 'reconnecting':
      return 'RECONNECTING';
    case 'ended':
      return 'ENDED';
    case 'rejected':
    case 'declined':
      return 'DECLINED';
    case 'cancelled':
      return 'CANCELLED';
    case 'missed':
      return 'MISSED';
    case 'timeout':
    case 'timed_out':
      return 'TIMEOUT';
    case 'failed':
      return 'FAILED';
    default:
      return 'IDLE';
  }
}

export function isTerminalCallStatus(status?: string): boolean {
  return [
    'ENDED',
    'MISSED',
    'DECLINED',
    'CANCELLED',
    'FAILED',
    'TIMEOUT',
  ].includes(String(status || '').toUpperCase());
}

export async function saveActiveCallState(state: Omit<LocalCallState, 'lastSyncedAt'>): Promise<void> {
  if (!state.activeCallId) return;
  await withCallStateStorage(async () => {
    const terminated = await getTerminatedCallIds();
    if (terminated[state.activeCallId]) return;
    await AsyncStorage.setItem(
      ACTIVE_CALL_STATE_KEY,
      JSON.stringify({
        ...state,
        lastSyncedAt: Date.now(),
      }),
    );
  });
}

export async function getActiveCallState(): Promise<LocalCallState | null> {
  return withCallStateStorage(async () => {
    const raw = await AsyncStorage.getItem(ACTIVE_CALL_STATE_KEY);
    if (!raw) return null;
    let state: LocalCallState;
    try {
      state = JSON.parse(raw) as LocalCallState;
    } catch {
      await AsyncStorage.removeItem(ACTIVE_CALL_STATE_KEY);
      return null;
    }
    if (!state?.activeCallId || !state?.lastSyncedAt) return null;
    const terminated = await getTerminatedCallIds();
    const staleStateMs = ['INCOMING_RINGING', 'OUTGOING_RINGING'].includes(state.callStatus)
      ? RINGING_STALE_STATE_MS
      : ACTIVE_STALE_STATE_MS;
    if (terminated[state.activeCallId] || isTerminalCallStatus(state.callStatus)
      || Date.now() - Number(state.lastSyncedAt) > staleStateMs) {
      await AsyncStorage.removeItem(ACTIVE_CALL_STATE_KEY);
      return null;
    }
    return state;
  });
}

export async function clearActiveCallState(callId?: string): Promise<void> {
  await withCallStateStorage(async () => {
    if (!callId) {
      await AsyncStorage.removeItem(ACTIVE_CALL_STATE_KEY);
      return;
    }
    const raw = await AsyncStorage.getItem(ACTIVE_CALL_STATE_KEY);
    if (!raw) return;
    let current: LocalCallState | null;
    try {
      current = JSON.parse(raw);
    } catch {
      current = null;
    }
    if (!current?.activeCallId || current.activeCallId === callId) {
      await AsyncStorage.removeItem(ACTIVE_CALL_STATE_KEY);
    }
  });
}

// Internal helper: caller must already own storageTail.
async function getTerminatedCallIds(): Promise<Record<string, { status: string; timestamp: number }>> {
  const raw = await AsyncStorage.getItem(TERMINATED_CALL_IDS_KEY);
  if (!raw) return Object.create(null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    await AsyncStorage.removeItem(TERMINATED_CALL_IDS_KEY);
    return Object.create(null);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return Object.create(null);
  const now = Date.now();
  const fresh: Record<string, { status: string; timestamp: number }> = Object.create(null);
  for (const [callId, value] of Object.entries(parsed)) {
    const record = value as { status?: string; timestamp?: number };
    const timestamp = Number(record?.timestamp || 0);
    if (callId && Number.isFinite(timestamp) && now - timestamp <= TERMINATED_CALL_TTL_MS) {
      fresh[callId] = {
        status: String(record?.status || 'ENDED'),
        timestamp,
      };
    }
  }
  if (Object.keys(fresh).length !== Object.keys(parsed).length) {
    await AsyncStorage.setItem(TERMINATED_CALL_IDS_KEY, JSON.stringify(fresh));
  }
  return fresh;
}

export async function cacheTerminatedCallId(
  callId: string,
  terminalStatus: string = 'ENDED',
): Promise<void> {
  if (!callId) return;
  await withCallStateStorage(async () => {
    const terminated = await getTerminatedCallIds();
    terminated[callId] = {
      status: String(terminalStatus || 'ENDED').toUpperCase(),
      timestamp: Date.now(),
    };
    await AsyncStorage.setItem(TERMINATED_CALL_IDS_KEY, JSON.stringify(terminated));
  });
  logCallEvent('TERMINATED_CALL_ID_CACHED', {
    callId,
    status: terminalStatus,
  });
}

export async function getCachedTerminatedCallStatus(callId: string): Promise<string | null> {
  if (!callId) return null;
  return withCallStateStorage(async () => {
    const terminated = await getTerminatedCallIds();
    return terminated[callId]?.status || null;
  });
}

export async function isCallIdTerminated(callId: string): Promise<boolean> {
  return Boolean(await getCachedTerminatedCallStatus(callId));
}

export function logCallEvent(event: string, data: Record<string, any> = {}): void {
  const safe: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (/token|secret|key|sdp|candidate|audio|message/i.test(key)) continue;
    safe[key] = typeof value === 'string' ? value.slice(0, 120) : value;
  }
  console.log(`[call] ${event}`, safe);
}

