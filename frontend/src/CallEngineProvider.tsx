import React, { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { useAuth } from './auth';
import { api } from './api';
import { randomUUID } from 'expo-crypto';
import { useCallEngine, type CallSessionParams, type CallEngineSnapshot } from './useCallEngine';

type Context = {
  session: CallEngineSnapshot | null;
  start: (params: CallSessionParams) => boolean;
  dial: (conversationId: string, mode?: string) => Promise<CallSessionParams>;
  owns: (id: string) => boolean;
};
const CallEngineContext = createContext<Context | null>(null);

// The host is a sibling of navigation, not a child of a call route. It survives
// lock/unlock, route replacement and temporary unmounting of the call UI.
const EngineHost = memo(function EngineHost({ params, publish }: {
  params: CallSessionParams;
  publish: (snapshot: CallEngineSnapshot) => void;
}) {
  const snapshot = useCallEngine(params);
  useEffect(() => { publish(snapshot); });
  const RTCView = snapshot.RTCViewComponent;
  return Platform.OS !== 'web' && snapshot.remoteStreamUrl && RTCView
    ? <RTCView streamURL={snapshot.remoteStreamUrl} style={styles.audioSink} objectFit="cover" />
    : null;
});
const styles = StyleSheet.create({ audioSink: { position: 'absolute', width: 1, height: 1, opacity: 0 } });

export function CallEngineProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const account = user?.id || '';
  const enabled = !!account;
  const liveAccount = useRef(account);
  liveAccount.current = account;
  const [params, setParams] = useState<CallSessionParams | null>(null);
  const [session, setSession] = useState<CallEngineSnapshot | null>(null);
  const owner = useRef<string | null>(null);
  const ownerAccount = useRef(account);
  const current = useRef<CallEngineSnapshot | null>(null);
  const finished = useRef(new Set<string>());
  const dialing = useRef<symbol | null>(null);

  useLayoutEffect(() => {
    if (ownerAccount.current === account) return;
    ownerAccount.current = account;
    owner.current = null;
    current.current = null;
    dialing.current = null;
    finished.current.clear();
    setParams(null);
    setSession(null);
  }, [account]);

  const publish = useCallback((snapshot: CallEngineSnapshot) => {
    if (liveAccount.current !== account || ownerAccount.current !== account || owner.current !== snapshot.id) return;
    current.current = snapshot;
    if (snapshot.status === 'ended') finished.current.add(snapshot.id);
    setSession(snapshot);
  }, [account]);

  const start = useCallback((next: CallSessionParams) => {
    if (!enabled || !next.id || liveAccount.current !== account || dialing.current) return false;
    if (ownerAccount.current !== account) {
      ownerAccount.current = account;
      owner.current = null;
      current.current = null;
      finished.current.clear();
    }
    if (finished.current.has(next.id)) return false;
    if (owner.current === next.id) return true;
    if (owner.current && current.current?.status !== 'ended') return false;
    owner.current = next.id;
    current.current = null;
    setSession(null);
    setParams(next);
    return true;
  }, [account, enabled]);

  const dial = useCallback(async (conversationId: string, mode = 'audio'): Promise<CallSessionParams> => {
    if (!enabled || liveAccount.current !== account || dialing.current ||
        (owner.current && current.current?.status !== 'ended')) throw new Error('Another call is active');
    const ticket = Symbol('dial');
    dialing.current = ticket;
    try {
      const { data } = await api.post('/calls/start', { conversation_id: conversationId, mode, call_id: randomUUID() }, { timeout: 10000 });
      if (liveAccount.current !== account || dialing.current !== ticket ||
          data?.caller_id !== account || data?.conversation_id !== conversationId ||
          typeof data.id !== 'string' || !data.id || data.ended_at) throw new Error('Call unavailable');
      const next = { id: data.id, role: 'caller', conversation_id: conversationId };
      dialing.current = null;
      if (!start(next)) throw new Error('Call unavailable');
      return next;
    } finally { if (dialing.current === ticket) dialing.current = null; }
  }, [account, enabled, start]);
  const owns = useCallback((id: string) =>
    liveAccount.current === account && ownerAccount.current === account && owner.current === id, [account]);

  return (
    <CallEngineContext.Provider value={{ session: ownerAccount.current === account ? session : null, start, dial, owns }}>
      {enabled && ownerAccount.current === account && params && <EngineHost key={account + ":" + params.id} params={params} publish={publish} />}
      {children}
    </CallEngineContext.Provider>
  );
}

export function useCallEngineContext() {
  const context = useContext(CallEngineContext);
  if (!context) throw new Error('CallEngineProvider is missing');
  return context;
}

