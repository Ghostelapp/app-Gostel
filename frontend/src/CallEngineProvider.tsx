import React, { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { useAuth } from './auth';
import { useCallEngine, type CallSessionParams, type CallEngineSnapshot } from './useCallEngine';

type Context = {
  session: CallEngineSnapshot | null;
  start: (params: CallSessionParams) => boolean;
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
  const [params, setParams] = useState<CallSessionParams | null>(null);
  const [session, setSession] = useState<CallEngineSnapshot | null>(null);
  const owner = useRef<string | null>(null);
  const ownerAccount = useRef(account);
  const current = useRef<CallEngineSnapshot | null>(null);
  const finished = useRef(new Set<string>());

  useLayoutEffect(() => {
    if (ownerAccount.current === account) return;
    ownerAccount.current = account;
    owner.current = null;
    current.current = null;
    finished.current.clear();
    setParams(null);
    setSession(null);
  }, [account]);

  const publish = useCallback((snapshot: CallEngineSnapshot) => {
    if (ownerAccount.current !== account || owner.current !== snapshot.id) return;
    current.current = snapshot;
    if (snapshot.status === 'ended') finished.current.add(snapshot.id);
    setSession(snapshot);
  }, [account]);

  const start = useCallback((next: CallSessionParams) => {
    if (!enabled || !next.id) return false;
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

  return (
    <CallEngineContext.Provider value={{ session: ownerAccount.current === account ? session : null, start }}>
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
