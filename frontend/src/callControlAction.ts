export type CallControlAction = 'accepted' | 'ended' | 'declined' | 'cancelled' | 'missed' | 'timeout' | 'timed_out' | 'failed';
export function normalizeCallControlAction(raw: unknown): CallControlAction | null {
  switch (String(raw ?? '').trim().toLowerCase().replace(/^call:/, '')) {
    case 'accepted': case 'accept': case 'answered': return 'accepted';
    case 'ended': case 'end': return 'ended';
    case 'declined': case 'rejected': case 'reject': return 'declined';
    case 'cancelled': case 'canceled': case 'cancel': return 'cancelled';
    case 'missed': return 'missed';
    case 'timeout': return 'timeout';
    case 'timed_out': return 'timed_out';
    case 'failed': return 'failed';
    default: return null;
  }
}
