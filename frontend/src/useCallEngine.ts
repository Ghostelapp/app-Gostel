import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, AppState, Vibration } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useAuth } from './auth';
import { api, formatApiErrorDetail } from './api';
import { useWebSocket } from './ws';
import { CallSignalQueue, CallSignalQueueOverflow } from './callSignalQueue';
import { CallPeerNegotiator } from './callPeerNegotiator';
import { waitForWebRtcAudioSession } from './webrtcAudioSession';
import { getInCallManager } from './incall';
import {
  clearPendingAnsweredCall,
  markCallActive,
  startOutgoingCallNative,
  setNativeCallMuted,
  setNativeCallSpeaker,
  endIncomingCallNative,
  subscribeToCallKeepActions,
  registerMountedCallScreen,
} from './callkeep';
import {
  cancelFullScreenIncomingCallNotification,
  startActiveCallService,
  stopActiveCallService,
} from './androidCallNotification';
import { useCallRingback } from './callRingback';
import {
  decryptCallSignalFromUser,
  encryptCallSignalForUser,
  syncConversationKeyTrust,
  type E2EECallSignalPayload,
} from './e2ee';
import { logCallEvent, cacheTerminatedCallId, clearActiveCallState, saveActiveCallState } from './callState';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type CallStatus =
  | 'init'        // bootstrapping (loading ICE, getting media)
  | 'ringing'     // caller waiting for callee, or callee seeing incoming
  | 'connecting'  // SDP exchange in progress
  | 'connected'   // ICE connected — audio flowing
  | 'failed'      // ICE failed / no media
  | 'ended';      // hangup

type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

type ContactInfo = { id: string; name?: string; username?: string };
type CallInfo = {
  caller_id?: string;
  caller_name?: string;
  callee_ids?: string[];
  calleeId?: string;
  member_ids?: string[];
  participants?: (ContactInfo | string)[];
  e2ee_required?: boolean;
  e2ee_member_keys?: Record<string, { public_key?: string; name?: string }>;
  status?: string;
};

const normalizeParticipantMap = (participants: unknown): Record<string, ContactInfo> => {
  if (!Array.isArray(participants)) return {};
  const byId: Record<string, ContactInfo> = {};
  for (const participant of participants) {
    if (typeof participant === 'string' && participant) {
      byId[participant] = { id: participant };
      continue;
    }
    if (participant && typeof participant === 'object') {
      const contact = participant as ContactInfo;
      if (contact.id) byId[contact.id] = contact;
    }
  }
  return byId;
};

const contactDisplayName = (contact?: ContactInfo | null, fallback = '') =>
  contact?.name || (contact?.username ? `@${contact.username}` : fallback);

const resolvePeerId = (call: CallInfo, currentUserId?: string | null) => {
  const fromMembers = (call.member_ids || []).find((memberId) => memberId !== currentUserId);
  if (fromMembers) return fromMembers;
  const fromCallees = (call.callee_ids || []).find((memberId) => memberId !== currentUserId);
  if (fromCallees) return fromCallees;
  if (call.calleeId && call.calleeId !== currentUserId) return call.calleeId;
  if (call.caller_id && call.caller_id !== currentUserId) return call.caller_id;
  return null;
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const RINGBACK = require('../assets/audio/ringback.mp3');
const CONNECT_TIMEOUT_MS = 35_000;
const CALL_TIMEOUT_MS = 45_000; // no-answer cutoff
const READY_RETRY_MS = 1_000;   // callee retries call:ready every 1s
const READY_RETRY_MAX = 15;     // 15s of retries — covers a slow caller bootstrap
const CONNECTION_RECOVERY_MS = 12_000;
const OFFER_RETRY_MS = 1_500;
const OFFER_RETRY_MAX = 5;

const FALLBACK_ICE: IceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

const hasTurnServer = (servers: IceServer[]) =>
  servers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => String(url).toLowerCase().startsWith('turn'));
  });

const candidateTypeFromText = (candidate: unknown): string | null => {
  const text =
    typeof candidate === 'string'
      ? candidate
      : typeof (candidate as any)?.candidate === 'string'
        ? (candidate as any).candidate
        : '';
  const match = text.match(/\styp\s+([a-z0-9-]+)/i);
  return match?.[1]?.toLowerCase() || null;
};

const bumpCandidateCount = (
  countsRef: React.MutableRefObject<Record<string, number>>,
  candidate: unknown,
) => {
  const type = candidateTypeFromText(candidate);
  if (!type) return null;
  countsRef.current = {
    ...countsRef.current,
    [type]: (countsRef.current[type] || 0) + 1,
  };
  return type;
};

const trackSummary = (stream: any) => {
  const tracks = stream?.getTracks?.() || [];
  return tracks.map((track: any) => ({
    kind: String(track?.kind || ''),
    enabled: track?.enabled !== false,
    muted: track?.muted === true,
    readyState: String(track?.readyState || ''),
  }));
};

const summarizeAudioStats = (report: any) => {
  const rows: any[] = [];
  if (!report) return null;
  if (typeof report.forEach === 'function') {
    report.forEach((value: any) => rows.push(value));
  } else if (typeof report.values === 'function') {
    rows.push(...Array.from(report.values()));
  } else if (typeof report === 'object') {
    rows.push(...Object.values(report));
  }
  const audioRows = rows.filter((row) => {
    const kind = String(row?.kind || row?.mediaType || '').toLowerCase();
    const type = String(row?.type || '').toLowerCase();
    return kind === 'audio' || type.includes('audio') || row?.trackIdentifier;
  });
  const pick = (dir: string) => audioRows.filter((row) => String(row?.type || '').includes(dir));
  const sum = (items: any[], key: string) =>
    items.reduce((total, item) => total + Number(item?.[key] || 0), 0);
  const inbound = pick('inbound-rtp');
  const outbound = pick('outbound-rtp');
  const tracks = pick('track');
  return {
    inbound_packets: sum(inbound, 'packetsReceived'),
    inbound_bytes: sum(inbound, 'bytesReceived'),
    inbound_lost: sum(inbound, 'packetsLost'),
    outbound_packets: sum(outbound, 'packetsSent'),
    outbound_bytes: sum(outbound, 'bytesSent'),
    audio_levels: tracks
      .map((row) => row?.audioLevel)
      .filter((value) => typeof value === 'number')
      .slice(0, 4),
  };
};

export type CallSessionParams = {
  id: string;
  role?: string;
  caller_id?: string;
  conversation_id?: string;
};

// Owned by the root CallEngineProvider, not an Expo Router screen.
export function useCallEngine(params: CallSessionParams) {
  const { id, role, caller_id: callerIdParam, conversation_id: conversationIdParam } = params;
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const { user } = useAuth();

  const isCaller = role === 'caller';

  // ---------- UI state ----------
  const [callerName, setCallerName] = useState<string>(
    isCaller ? 'Calling…' : 'Incoming call'
  );
  const [status, setStatus] = useState<CallStatus>('init');
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(Platform.OS === 'web');
  const speakerRef = useRef(speakerOn);
  speakerRef.current = speakerOn;
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [remoteStreamUrl, setRemoteStreamUrl] = useState<string | null>(null);
  const [RTCViewComponent, setRTCViewComponent] = useState<any>(null);
  const [debugLine, setDebugLine] = useState<string>('');

  // ---------- refs ----------
  const mutedRef = useRef(false);
  const pcRef = useRef<any>(null);
  const negotiatorRef = useRef<CallPeerNegotiator | null>(null);
  const localStreamRef = useRef<any>(null);
  const remoteStreamRef = useRef<any>(null);
  const remoteAudioElRef = useRef<any>(null); // web only
  const timerRef = useRef<any>(null);
  const peerIdRef = useRef<string | null>(isCaller ? null : callerIdParam || null);
  const iceServersRef = useRef<IceServer[]>(FALLBACK_ICE);
  const pendingIceRef = useRef<any[]>([]);
  const pendingSignalMessagesRef = useRef<any[]>([]);
  const signalQueueRef = useRef(new CallSignalQueue());
  const processedSignalIdsRef = useRef<Set<string>>(new Set());
  const remoteSetRef = useRef(false);
  const wsSendRef = useRef<((data: any) => void) | null>(null);
  const peerPublicKeyRef = useRef<string | null>(null);
  const timeoutTimerRef = useRef<any>(null);
  const negotiationDeadlineRef = useRef(false);
  const readyRetryRef = useRef<any>(null);
  const reconnectTimerRef = useRef<any>(null);
  const statusRef = useRef<CallStatus>('init');
  const endedRef = useRef(false);
  const connectedRef = useRef(false);
  const inCallStartedRef = useRef(false);
  /** Caller side only: have we already created & sent the SDP offer? */
  const offerSentRef = useRef(false);
  const offerRetryCountRef = useRef(0);
  /** Caller side only: callee has finished media/bootstrap and requested an offer. */
  const peerReadyRef = useRef(false);
  const readyPeerIdRef = useRef<string | null>(null);
  /** Callee side only: have we already created & sent the SDP answer? */
  const answerSentRef = useRef(false);
  const restartAttemptedRef = useRef(false);
  const relayCandidateRef = useRef(false);
  const iceSourceRef = useRef<string>('fallback');
  const diagSeqRef = useRef(0);
  const onTrackCountRef = useRef(0);
  const onAddStreamCountRef = useRef(0);
  const remoteTrackCountRef = useRef(0);
  const callerNameRef = useRef(callerName);
  const localCandidateTypeCountsRef = useRef<Record<string, number>>({});
  const remoteCandidateTypeCountsRef = useRef<Record<string, number>>({});
  const lastIceStateRef = useRef<string>('new');
  const lastConnectionStateRef = useRef<string>('new');
  const lastAudioStatsRef = useRef<any>(null);

  // ringback player (caller only)
  const InCall = getInCallManager();
  const { startRingback, stopRingback } = useCallRingback(
    RINGBACK,
    isCaller && Platform.OS !== 'web',
    id,
  );

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    callerNameRef.current = callerName;
  }, [callerName]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getWebRTC } = require('./webrtc');
      const WebRTC = getWebRTC();
      if (WebRTC?.RTCView) setRTCViewComponent(() => WebRTC.RTCView);
    } catch {
      /* native WebRTC unavailable */
    }
  }, []);

  const ensureCallPeerE2EE = useCallback(async (): Promise<boolean> => {
    if (!user?.id) {
      setErrMsg('Missing user session');
      return false;
    }
    try {
      const { data: call } = await api.get<CallInfo>(`/calls/${id}`);
      if (!call?.e2ee_required || !call.e2ee_member_keys) {
        setErrMsg('Call is not E2EE-ready');
        return false;
      }
      if (!call.member_ids?.includes(user.id) || call.member_ids.length !== 2 ||
          (call.caller_id === user.id) !== isCaller) return false;
      const peerId = call.member_ids.find(memberId => memberId !== user.id) || null;
      if (!peerId) {
        setErrMsg('Missing E2EE peer');
        return false;
      }
      const peerKey = call.e2ee_member_keys[peerId]?.public_key || '';
      if (!peerKey) {
        setErrMsg('Missing peer E2EE key');
        return false;
      }
      const trust = await syncConversationKeyTrust(
        {
          type: 'direct',
          members: Object.entries(call.e2ee_member_keys).map(([memberId, key]) => ({
            id: memberId,
            e2ee_public_key: key.public_key,
          })),
        },
        user.id,
      );
      if (!trust.trusted) {
        setErrMsg(
          trust.changedMemberIds.includes(peerId)
            ? 'Contact E2EE key is unverified or changed. Verify it in chat before calling.'
            : 'Call E2EE trust verification failed',
        );
        return false;
      }
      peerIdRef.current = peerId;
      peerPublicKeyRef.current = peerKey;
      return true;
    } catch (e) {
      setErrMsg(formatApiErrorDetail(e));
      return false;
    }
  }, [id, isCaller, user?.id]);

  const sendEncryptedSignal = useCallback(
    async (
      type: 'call:offer' | 'call:answer' | 'call:ice',
      to: string,
      signal: Record<string, unknown>,
    ): Promise<boolean> => {
      if (!user?.id || !peerPublicKeyRef.current) {
        setErrMsg('Missing call E2EE keys');
        return false;
      }
      try {
        const e2eeSignal = await encryptCallSignalForUser(
          { ...signal, call_context: { call_id: id, type, from: user.id, to } },
          peerPublicKeyRef.current,
          user.id,
        );
        const createdAt = new Date().toISOString();
        const payload = {
          type,
          to,
          call_id: id,
          callId: id,
          conversation_id: conversationIdParam,
          senderId: user.id,
          receiverId: to,
          platform: Platform.OS,
          createdAt,
          payload: {
            encrypted: true,
            algorithm: e2eeSignal.algorithm,
            hasPayload: true,
          },
          encrypted: true,
          e2ee_signal: e2eeSignal,
          signal_id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
        // Persist first so signaling still works while the WebSocket is
        // reconnecting after the app is opened from a native call alert.
        for (let attempt = 0; ; attempt++) {
          if (endedRef.current) return false;
          try {
            await api.post(`/calls/${id}/signals`, payload, { timeout: 5000 });
            break;
          } catch (error: any) {
            if (attempt >= 2 || (error?.response?.status >= 400 && error.response.status < 500)) throw error;
            await new Promise(resolve => setTimeout(resolve, 350 * (attempt + 1)));
          }
        }
        logCallEvent(
          type === 'call:offer'
            ? 'WEBRTC_OFFER_SENT'
            : type === 'call:answer'
              ? 'WEBRTC_ANSWER_SENT'
              : 'WEBRTC_ICE_SENT',
          {
            callId: id,
            platform: Platform.OS,
          },
        );
        return true;
      } catch (e: any) {
        setErrMsg(`Call signaling failed: ${e?.message || e}`);
        return false;
      }
    },
    [conversationIdParam, id, user?.id],
  );

  const decryptPeerSignal = useCallback(
    async (msg: {
      e2ee_signal?: E2EECallSignalPayload | null;
      from?: string;
      type?: string;
    }): Promise<Record<string, unknown> | null> => {
      if (!user?.id || !peerPublicKeyRef.current || msg.from !== peerIdRef.current) {
        return null;
      }
      const signal = await decryptCallSignalFromUser(msg.e2ee_signal, peerPublicKeyRef.current, user.id);
      if (!signal) return null;
      // New clients bind ciphertext to call/type/direction; retain compatibility
      // with old clients until both mobile stores have shipped the new protocol.
      const context = signal.call_context as Record<string, unknown> | undefined;
      if (context && (context.call_id !== id || context.type !== msg.type ||
          context.from !== msg.from || context.to !== user.id)) return null;
      return signal;
    },
    [id, user?.id],
  );

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  const startTimer = useCallback(() => {
    if (timerRef.current) return;
    setElapsedSec(0);
    timerRef.current = setInterval(
      () => setElapsedSec((s) => s + 1),
      1000
    );
  }, []);

  const clearTimers = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (timeoutTimerRef.current) {
      clearTimeout(timeoutTimerRef.current);
      timeoutTimerRef.current = null;
    }
    if (readyRetryRef.current) {
      clearTimeout(readyRetryRef.current);
      readyRetryRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const startNativeCallAudio = useCallback(
    (forceSpeaker = true) => {
      // CallKit alone owns AVAudioSession on iOS; InCallManager would reactivate it.
      if (Platform.OS !== 'android') return;
      try {
        if (!inCallStartedRef.current) {
          InCall.start({ media: 'audio', auto: true });
          InCall.setKeepScreenOn(true);
          inCallStartedRef.current = true;
        }
        InCall.setForceSpeakerphoneOn(forceSpeaker);
        InCall.setSpeakerphoneOn(forceSpeaker);
      } catch {
        /* native audio routing is best-effort */
      }
    },
    [InCall],
  );

  const buildCallDiag = useCallback(
    (reason: string, extra: Record<string, unknown> = {}) => {
      const pc = pcRef.current;
      const localTracks = trackSummary(localStreamRef.current);
      const remoteTracks = trackSummary(remoteStreamRef.current);
      remoteTrackCountRef.current = remoteTracks.length;
      const localRelay = localCandidateTypeCountsRef.current.relay || 0;
      const remoteRelay = remoteCandidateTypeCountsRef.current.relay || 0;
      const iceState = String(
        pc?.iceConnectionState || lastIceStateRef.current || 'unknown',
      );
      const connectionState = String(
        pc?.connectionState || lastConnectionStateRef.current || 'unknown',
      );
      lastIceStateRef.current = iceState;
      lastConnectionStateRef.current = connectionState;
      setDebugLine(
        `ICE ${iceState}/${connectionState} | remote ${remoteTracks.length} | relay ${
          localRelay + remoteRelay > 0 ? 'yes' : 'no'
        } | stream ${remoteStreamRef.current ? 'yes' : 'no'}`,
      );
      return {
        reason,
        seq: ++diagSeqRef.current,
        platform: Platform.OS,
        role: isCaller ? 'caller' : 'callee',
        call_id: id,
        status: statusRef.current,
        err_msg: errMsg || '',
        peer_id_present: !!peerIdRef.current,
        ice_source: iceSourceRef.current,
        ice_state: iceState,
        connection_state: connectionState,
        signaling_state: String(pc?.signalingState || 'unknown'),
        gathering_state: String(pc?.iceGatheringState || 'unknown'),
        local_candidates: localCandidateTypeCountsRef.current,
        remote_candidates: remoteCandidateTypeCountsRef.current,
        relay_seen: localRelay + remoteRelay > 0 || relayCandidateRef.current,
        pending_ice: pendingIceRef.current.length,
        pending_signals: pendingSignalMessagesRef.current.length,
        processed_signals: processedSignalIdsRef.current.size,
        ontrack_count: onTrackCountRef.current,
        onaddstream_count: onAddStreamCountRef.current,
        remote_stream_url: !!remoteStreamUrl,
        rtc_view_loaded: !!RTCViewComponent,
        incall_started: inCallStartedRef.current,
        speaker_on: speakerOn,
        muted,
        connected_ref: connectedRef.current,
        local_tracks: localTracks,
        remote_tracks: remoteTracks,
        ...extra,
      };
    },
    [RTCViewComponent, errMsg, id, isCaller, muted, remoteStreamUrl, speakerOn],
  );

  const reportCallDiag = useCallback(
    async (reason: string, extra: Record<string, unknown> = {}) => {
      try {
        let audioStats = lastAudioStatsRef.current;
        try {
          const report = await pcRef.current?.getStats?.();
          audioStats = summarizeAudioStats(report);
          lastAudioStatsRef.current = audioStats;
        } catch {
          /* getStats is best-effort on native */
        }
        const diag = buildCallDiag(reason, { audio_stats: audioStats, ...extra });
        await api.post(`/calls/${id}/diag`, diag);
      } catch {
        /* diagnostics must never affect the call */
      }
    },
    [buildCallDiag, id],
  );

  // ---------------------------------------------------------------------------
  // Cleanup + endCall
  // ---------------------------------------------------------------------------
  const cleanup = useCallback(async () => {
    clearTimers();
    signalQueueRef.current.close();
    pendingIceRef.current = [];
    pendingSignalMessagesRef.current = [];
    stopRingback();
    connectedRef.current = false;
    try {
      localStreamRef.current?.getTracks?.().forEach((t: any) => {
        try {
          t.stop();
        } catch {}
      });
    } catch {}
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    setRemoteStreamUrl(null);
    if (pcRef.current) {
      try {
        if (negotiatorRef.current) negotiatorRef.current.close();
        else pcRef.current.close();
      } catch {}
      pcRef.current = null;
      negotiatorRef.current = null;
    }
    if (remoteAudioElRef.current && Platform.OS === 'web') {
      try {
        remoteAudioElRef.current.srcObject = null;
        remoteAudioElRef.current.remove();
      } catch {}
      remoteAudioElRef.current = null;
    }
    if (inCallStartedRef.current) {
      try {
        InCall.stop();
      } catch {}
      inCallStartedRef.current = false;
      // InCallManager.stop() may have swapped the AVAudioSession / Android
      // audio mode back to voice-call defaults. Clear our cached "configured"
      // flag so the next ringtone re-applies speaker routing.
      try {
        const Sounds = require('./sounds');
        Sounds.resetAudioMode?.();
      } catch {
        /* ignore */
      }

    }
    try {
      Vibration.cancel();
    } catch {}
    stopActiveCallService(id).catch(() => {});
    logCallEvent('CALL_ENDED_CLEANUP', {
      callId: id,
      status: statusRef.current,
    });
  }, [clearTimers, stopRingback, InCall, id]);

  const returnToChat = useCallback(() => {
    if (!pathnameRef.current.includes(`/call/${id}`)) return;
    if (conversationIdParam) {
      router.replace(`/chat/${conversationIdParam}` as any);
      return;
    }
    router.replace('/(tabs)/chats');
  }, [conversationIdParam, id, router]);

  const endCall = useCallback(
    async (reason?: string) => {
      if (endedRef.current) return;
      endedRef.current = true;
      void reportCallDiag('end_call', { end_reason: reason || '' });
      setStatus('ended');
      if (reason) setErrMsg(reason);

      // Clear any native OS-level CallKeep entry for this call (foreground
      // service notification, system call log). Safe no-op if the call was
      // never registered with CallKeep (e.g. outgoing call from in-app).
      try {
        endIncomingCallNative(id);
      } catch {
        /* ignore */
      }

      // Stop microphone/audio immediately, even when signaling is offline.
      await cleanup();
      void cacheTerminatedCallId(id, 'ENDED').catch(() => {});
      void clearActiveCallState(id).catch(() => {});
      void clearPendingAnsweredCall(id).catch(() => {});
      void api.post(`/calls/${id}/end`, undefined, { timeout: 5000 }).catch(() => {});

      // notify peer over WS (best effort)
      if (peerIdRef.current) {
        try {
          wsSendRef.current?.({
            type: 'call:end',
            to: peerIdRef.current,
            call_id: id,
            conversation_id: conversationIdParam,
          });
        } catch {}
      }

      setTimeout(returnToChat, 800);
    },
    [id, cleanup, conversationIdParam, reportCallDiag, returnToChat]
  );

  const startNegotiationDeadline = useCallback(() => {
    if (negotiationDeadlineRef.current || connectedRef.current || endedRef.current) return;
    negotiationDeadlineRef.current = true;
    if (timeoutTimerRef.current) clearTimeout(timeoutTimerRef.current);
    timeoutTimerRef.current = setTimeout(() => {
      if (!endedRef.current && !connectedRef.current) void endCall('Call setup failed');
    }, CONNECT_TIMEOUT_MS);
  }, [endCall]);

  const closeCallFromPeer = useCallback(
    async (reason?: string) => {
      if (endedRef.current) return;
      endedRef.current = true;
      void reportCallDiag('peer_end', { end_reason: reason || '' });
      setStatus('ended');
      if (reason) setErrMsg(reason);

      try {
        endIncomingCallNative(id);
      } catch {
        /* ignore */
      }

      await cleanup();
      void cacheTerminatedCallId(id, 'ENDED').catch(() => {});
      void clearActiveCallState(id).catch(() => {});
      void clearPendingAnsweredCall(id).catch(() => {});
      logCallEvent(isCaller ? 'CALLER_CLEANUP_AFTER_DECLINE' : 'CALLEE_CLEANUP_AFTER_DECLINE', {
        callId: id,
        reason: reason || '',
      });
      try {
        const sounds = await import('./sounds');
        await sounds.playDisconnectTone();
      } catch {
        /* keep call teardown reliable even if audio playback is unavailable */
      }
      setTimeout(returnToChat, 350);
    },
    [id, cleanup, isCaller, reportCallDiag, returnToChat],
  );

  // ---------------------------------------------------------------------------
  // Media + PeerConnection setup
  // ---------------------------------------------------------------------------
  const fetchIceServers = useCallback(async () => {
    try {
      const { data } = await api.get('/calls/ice-servers');
      if (data?.iceServers?.length) {
        iceServersRef.current = data.iceServers;
        iceSourceRef.current = data.source || 'server';
      }
      if (data?.relayAvailable === false) {
        setErrMsg('TURN relay unavailable - calls between mobile networks may fail');
      }
    } catch (e) {
      console.warn('ice-servers fetch failed, using STUN fallback', e);
    }
  }, []);

  const ensureMedia = useCallback(async (): Promise<any | null> => {
    try {
      const audioConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (Platform.OS === 'web') {
        const stream = await (navigator as any).mediaDevices.getUserMedia({
          audio: audioConstraints,
        });
        return stream;
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getWebRTC } = require('./webrtc');
      const WebRTC = getWebRTC();
      if (!WebRTC) {
        setErrMsg('Native WebRTC not loaded. Install a native Ghostel build.');
        return null;
      }
      const stream = await WebRTC.mediaDevices.getUserMedia({ audio: audioConstraints });
      return stream;
    } catch (e: any) {
      const msg = e?.message || String(e);
      setErrMsg(`Microphone error: ${msg}`);
      return null;
    }
  }, []);

  const makeRemoteStreamFromTrack = useCallback((track: any): any | null => {
    if (!track) return null;
    if (Platform.OS === 'web') return new (window as any).MediaStream([track]);
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getWebRTC } = require('./webrtc');
      const WebRTC = getWebRTC();
      if (!WebRTC?.MediaStream) return null;
      let stream: any = null;
      try {
        stream = new WebRTC.MediaStream([track]);
      } catch {
        stream = new WebRTC.MediaStream();
        stream.addTrack?.(track);
      }
      return stream;
    } catch {
      return null;
    }
  }, []);

  const attachRemoteStream = useCallback((stream: any) => {
    remoteStreamRef.current = stream;
    remoteTrackCountRef.current = trackSummary(stream).length;
    if (Platform.OS === 'web') {
      const audio = remoteAudioElRef.current || (window as any).document.createElement('audio');
      audio.srcObject = stream;
      audio.autoplay = true;
      audio.playsInline = true;
      audio.style.display = 'none';
      (window as any).document.body.appendChild(audio);
      remoteAudioElRef.current = audio;
      return;
    }
    const url = typeof stream?.toURL === 'function' ? stream.toURL() : null;
    if (url) setRemoteStreamUrl(url);
    reportCallDiag('remote_stream_attached').catch(() => {});
  }, [reportCallDiag]);

  const markConnected = useCallback(() => {
    if (endedRef.current) return;
    const pc = pcRef.current;
    const transportReady = pc?.connectionState === 'connected' ||
      (!pc?.connectionState && ['connected', 'completed'].includes(pc?.iceConnectionState));
    const localAudio = localStreamRef.current?.getAudioTracks?.().some((track: any) => track.readyState !== 'ended');
    const remoteAudio = remoteStreamRef.current?.getAudioTracks?.().some((track: any) => track.readyState !== 'ended');
    if (!transportReady || !localAudio || !remoteAudio) return;
    const firstConnection = !connectedRef.current;
    const recovered = restartAttemptedRef.current || statusRef.current === 'connecting';
    connectedRef.current = true;
    restartAttemptedRef.current = false;
    statusRef.current = 'connected';
    stopRingback();
    setErrMsg(null);
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (firstConnection) {
      // Re-applying the native audio manager rewrites the active audio session
      // and causes short dropouts, so configure it once per connection.
      startNativeCallAudio(speakerRef.current);
      startTimer();
      logCallEvent('WEBRTC_CONNECTED', {
        callId: id,
        iceState: lastIceStateRef.current,
        connectionState: lastConnectionStateRef.current,
        remoteTracks: remoteTrackCountRef.current,
      });
    }
    setStatus('connected');
    if (firstConnection) {
      try {
        markCallActive(id);
      } catch {
        /* ignore */
      }
    }
    if (firstConnection || recovered) {
      api.post(`/calls/${id}/state`, {
        status: 'active',
        peer_connection_state: lastConnectionStateRef.current,
        local_audio_enabled: true,
        remote_audio_connected: remoteTrackCountRef.current > 0,
      }).catch(() => {});
      if (firstConnection && AppState.currentState === 'active') startActiveCallService(id, callerNameRef.current).catch(() => {});
    }
    if (timeoutTimerRef.current) {
      clearTimeout(timeoutTimerRef.current);
      timeoutTimerRef.current = null;
    }
    reportCallDiag('mark_connected').catch(() => {});
  }, [
    callerName,
    id,
    reportCallDiag,
    speakerOn,
    startNativeCallAudio,
    startTimer,
    stopRingback,
  ]);

  const sendCallerOffer = useCallback(
    async (reason: string, peerOverride?: string | null): Promise<boolean> => {
      if (!isCaller || endedRef.current || offerSentRef.current) return false;
      if (!peerReadyRef.current) return false;

      const pc = pcRef.current;
      const peerId = peerOverride || readyPeerIdRef.current || peerIdRef.current;
      const hasPeerKey = !!peerPublicKeyRef.current;

      logCallEvent('SEND_CALLER_OFFER_ATTEMPT', {
        callId: id,
        reason,
        has_pc: !!pc,
        has_peer_id: !!peerId,
        has_peer_key: hasPeerKey,
        peer_ready: peerReadyRef.current,
        offer_sent: offerSentRef.current,
      });

      if (!pc || !peerId || !peerPublicKeyRef.current) {
        logCallEvent('SEND_CALLER_OFFER_BLOCKED', {
          callId: id,
          reason,
          missing_pc: !pc,
          missing_peer_id: !peerId,
          missing_peer_key: !peerPublicKeyRef.current,
        });
        return false;
      }

      offerSentRef.current = true;
      try {
        setStatus('connecting');
        logCallEvent('WEBRTC_OFFER_CREATE_ATTEMPT', {
          callId: id,
          reason,
          platform: Platform.OS,
        });
        const negotiator = negotiatorRef.current;
        if (!negotiator) throw new Error('Call peer unavailable');
        const offer = await negotiator.local('offer');
        if (endedRef.current || pcRef.current !== pc) return false;
        logCallEvent('WEBRTC_LOCAL_DESCRIPTION_SET', {
          callId: id,
          descriptionType: 'offer',
          signalingState: String(pc.signalingState || ''),
        });
        const sent = await sendEncryptedSignal('call:offer', peerId, {
          sdp: offer.sdp,
          sdp_type: offer.type || 'offer',
        });
        if (!sent) throw new Error('Encrypted offer not sent');
        offerRetryCountRef.current = 0;
        stopRingback();
        return true;
      } catch (e: any) {
        if (endedRef.current) return false;
        offerSentRef.current = false;
        setErrMsg(`Offer failed: ${e?.message || e}`);
        const canRetry =
          negotiatorRef.current?.state !== 'closed' &&
          peerReadyRef.current &&
          offerRetryCountRef.current < OFFER_RETRY_MAX &&
          !endedRef.current &&
          !connectedRef.current;
        if (canRetry) {
          offerRetryCountRef.current += 1;
          setStatus('connecting');
          reportCallDiag('offer_retry_scheduled', {
            retry_count: offerRetryCountRef.current,
            reason,
          }).catch(() => {});
          setTimeout(() => {
            if (!endedRef.current && !connectedRef.current && !offerSentRef.current) {
              sendCallerOffer(`retry_${reason}`, peerId).catch(() => {});
            }
          }, OFFER_RETRY_MS);
        } else {
          setStatus('failed');
          setTimeout(() => endCall('Offer failed'), 1500);
        }
        return false;
      }
    },
    [endCall, id, isCaller, reportCallDiag, sendEncryptedSignal, stopRingback],
  );

  const markPeerReadyForOffer = useCallback(
    async (peerId: string | null | undefined, reason: string): Promise<boolean> => {
      if (!isCaller || endedRef.current) return false;
      const nextPeerId = peerId || readyPeerIdRef.current || peerIdRef.current;
      if (!nextPeerId || nextPeerId === user?.id) return false;

      if (peerIdRef.current && nextPeerId !== peerIdRef.current) return false;
      const wasReady = peerReadyRef.current;
      peerReadyRef.current = true;
      readyPeerIdRef.current = nextPeerId;
      peerIdRef.current = nextPeerId;
      stopRingback();
      if (!connectedRef.current) setStatus('connecting');

      if (!wasReady) {
        startNegotiationDeadline();
        logCallEvent('CALL_PEER_READY_FOR_OFFER', {
          callId: id,
          reason,
          platform: Platform.OS,
        });
      }

      // If E2EE not ready yet (bootstrap still running), retry after short delay
      if (!peerPublicKeyRef.current) {
        logCallEvent('PEER_READY_BUT_E2EE_NOT_READY', {
          callId: id,
          reason,
          will_retry: true,
        });
        setTimeout(() => {
          if (!endedRef.current && peerReadyRef.current && !offerSentRef.current) {
            markPeerReadyForOffer(nextPeerId, `${reason}_retry`).catch(() => {});
          }
        }, 500);
        return false;
      }

      return await sendCallerOffer(reason, nextPeerId);
    },
    [id, isCaller, sendCallerOffer, stopRingback, startNegotiationDeadline, user?.id],
  );

  const attemptIceRestart = useCallback(async (): Promise<boolean> => {
    const pc = pcRef.current;
    const peerId = peerIdRef.current;
    if (!isCaller || restartAttemptedRef.current || !pc || !peerId || negotiatorRef.current?.state !== 'stable') return false;
    restartAttemptedRef.current = true;
    remoteSetRef.current = false;
    pendingIceRef.current = [];
    setStatus('connecting');
    api.post(`/calls/${id}/state`, {
      status: 'reconnecting',
      peer_connection_state: lastConnectionStateRef.current,
      local_audio_enabled: true,
      remote_audio_connected: remoteTrackCountRef.current > 0,
    }).catch(() => {});
    setErrMsg('Reconnecting…');
    try {
      const negotiator = negotiatorRef.current;
      if (!negotiator) return false;
      const offer = await negotiator.local('offer', true);
      if (endedRef.current || pcRef.current !== pc) return false;
      logCallEvent('WEBRTC_LOCAL_DESCRIPTION_SET', {
        callId: id,
        descriptionType: 'offer',
        signalingState: String(pc.signalingState || ''),
      });
      return await sendEncryptedSignal('call:offer', peerId, {
        sdp: offer.sdp,
        sdp_type: offer.type || 'offer',
        ice_restart: true,
      });
    } catch (e: any) {
      setErrMsg(`Reconnect failed: ${e?.message || e}`);
      return false;
    }
  }, [id, isCaller, sendEncryptedSignal]);

  const scheduleConnectionRecovery = useCallback(
    (pc: any) => {
      if (endedRef.current || reconnectTimerRef.current || !connectedRef.current) return;
      setStatus('connecting');
      setErrMsg('Reconnecting…');
      reconnectTimerRef.current = setTimeout(async () => {
        reconnectTimerRef.current = null;
        if (
          pc.connectionState === 'connected' ||
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'completed'
        ) {
          markConnected();
          return;
        }
        const restartSent = await attemptIceRestart();
        if (endedRef.current || pcRef.current !== pc) return;
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          if (
            pc.connectionState !== 'connected' &&
            pc.iceConnectionState !== 'connected' &&
            pc.iceConnectionState !== 'completed'
          ) {
            endCall(
              relayCandidateRef.current
                ? 'Connection failed'
                : 'Connection failed - TURN relay did not respond',
            );
          }
        }, restartSent || !isCaller ? CONNECTION_RECOVERY_MS : CONNECTION_RECOVERY_MS / 2);
      }, 3_000);
    },
    [attemptIceRestart, endCall, isCaller, markConnected],
  );

  const setupPeer = useCallback(
    (stream: any): any => {
      let pc: any;
      const hasRelay = hasTurnServer(iceServersRef.current);
      const config = {
        iceServers: iceServersRef.current,
        iceCandidatePoolSize: 10,
        // Native mobile-to-mobile calls were getting valid SDP and relay
        // candidates but stayed in ICE "checking" when WebRTC preferred a
        // direct candidate pair. Use TURN as the primary route on iOS/Android;
        // keep browser calls on the default policy.
        iceTransportPolicy: Platform.OS === 'web' || !hasRelay ? 'all' : 'relay',
      };

      if (Platform.OS === 'web') {
        pc = new (window as any).RTCPeerConnection(config);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { getWebRTC } = require('./webrtc');
        const WebRTC = getWebRTC();
        if (!WebRTC) return null;
        pc = new WebRTC.RTCPeerConnection(config);
      }
      logCallEvent('WEBRTC_PEER_CONNECTION_CREATED', {
        callId: id,
        platform: Platform.OS,
        icePolicy: config.iceTransportPolicy,
        iceSource: iceSourceRef.current,
      });
      if (!isCaller) {
        logCallEvent('WEBRTC_PEER_CREATED_AFTER_CALLKIT_ANSWER', {
          callId: id,
          platform: Platform.OS,
        });
      }

      // remote track → attach
      const handleRemoteStream = (remoteStream: any) => {
        if (!remoteStream || endedRef.current || pcRef.current !== pc) return;
        attachRemoteStream(remoteStream);
        markConnected();
      };

      pc.ontrack = (e: any) => {
        onTrackCountRef.current += 1;
        const remoteStream = e?.streams?.[0] || makeRemoteStreamFromTrack(e?.track);
        handleRemoteStream(remoteStream);
      };
      pc.onaddstream = (e: any) => {
        onAddStreamCountRef.current += 1;
        handleRemoteStream(e?.stream);
      };
      // ICE candidates → relay to peer
      pc.onicecandidate = (e: any) => {
        if (!endedRef.current && pcRef.current === pc && e?.candidate && peerIdRef.current) {
          const candidateText = String(e.candidate?.candidate || e.candidate || '');
          const type = bumpCandidateCount(localCandidateTypeCountsRef, e.candidate);
          if (type === 'relay' || candidateText.includes(' typ relay ')) {
            relayCandidateRef.current = true;
            logCallEvent('WEBRTC_TURN_RELAY_USED', {
              callId: id,
              direction: 'local',
              platform: Platform.OS,
            });
          }
          logCallEvent('WEBRTC_ICE_CANDIDATE_SENT', {
            callId: id,
            iceType: type,
            platform: Platform.OS,
          });
          sendEncryptedSignal('call:ice', peerIdRef.current, {
            candidate: e.candidate.toJSON
              ? e.candidate.toJSON()
              : e.candidate,
          }).catch(() => {});
        }
      };
      pc.onicegatheringstatechange = () => {
        if (endedRef.current || pcRef.current !== pc) return;
        logCallEvent('WEBRTC_ICE_GATHERING_STATE', {
          callId: id,
          state: String(pc.iceGatheringState || ''),
        });
        if (
          pc.iceGatheringState === 'complete' &&
          iceSourceRef.current === 'public-fallback' &&
          !relayCandidateRef.current &&
          !endedRef.current
        ) {
          setErrMsg('TURN relay did not respond');
        }
      };
      // Connection state
      pc.oniceconnectionstatechange = () => {
        if (endedRef.current || pcRef.current !== pc) return;
        const st = pc.iceConnectionState;
        lastIceStateRef.current = String(st || 'unknown');
        logCallEvent('WEBRTC_ICE_CONNECTION_STATE', {
          callId: id,
          state: lastIceStateRef.current,
          connectionState: String(pc.connectionState || ''),
        });
        logCallEvent('WEBRTC_ICE_STATE_CHANGED', {
          callId: id,
          iceState: lastIceStateRef.current,
          connectionState: String(pc.connectionState || ''),
        });
        reportCallDiag('ice_state_change', { ice_state_event: String(st || '') }).catch(() => {});
        if (st === 'connected' || st === 'completed') {
          if (!pc.connectionState || pc.connectionState === 'connected') markConnected();
        } else if (st === 'checking' || st === 'failed' || st === 'disconnected') {
          if (st === 'failed') {
            logCallEvent('WEBRTC_FAILED', {
              callId: id,
              iceState: String(st || ''),
              connectionState: String(pc.connectionState || ''),
            });
          }
          scheduleConnectionRecovery(pc);
        }
      };
      pc.onconnectionstatechange = () => {
        if (endedRef.current || pcRef.current !== pc) return;
        lastConnectionStateRef.current = String(pc.connectionState || 'unknown');
        logCallEvent('WEBRTC_CONNECTION_STATE', {
          callId: id,
          state: lastConnectionStateRef.current,
          iceState: String(pc.iceConnectionState || ''),
        });
        reportCallDiag('connection_state_change', {
          connection_state_event: String(pc.connectionState || ''),
        }).catch(() => {});
        if (pc.connectionState === 'connected') markConnected();
        if (
          pc.connectionState === 'connecting' ||
          pc.connectionState === 'failed' ||
          pc.connectionState === 'disconnected'
        ) {
          if (pc.connectionState === 'failed') {
            logCallEvent('WEBRTC_FAILED', {
              callId: id,
              iceState: String(pc.iceConnectionState || ''),
              connectionState: String(pc.connectionState || ''),
            });
          }
          scheduleConnectionRecovery(pc);
        }
      };
      pc.onsignalingstatechange = () => {
        if (endedRef.current || pcRef.current !== pc) return;
        logCallEvent('WEBRTC_SIGNALING_STATE', {
          callId: id,
          state: String(pc.signalingState || ''),
        });
      };

      // react-native-webrtc uses Unified Plan on iOS and Android. addTrack
      // keeps the SDP shape identical across platforms; addStream is only a
      // compatibility fallback for an older native runtime.
      try {
        const tracks = stream?.getAudioTracks?.().filter((track: any) => track.readyState !== 'ended') || [];
        if (!tracks.length) throw new Error('Microphone track unavailable');
        for (const track of tracks) {
          pc.addTrack(track, stream);
          logCallEvent('WEBRTC_LOCAL_AUDIO_TRACK_ADDED', { callId: id, trackId: track.id });
        }
      } catch {
        pc.close();
        return null;
      }
      return pc;
    },
    [
      attachRemoteStream,
      id,
      makeRemoteStreamFromTrack,
      markConnected,
      reportCallDiag,
      scheduleConnectionRecovery,
      sendEncryptedSignal,
    ]
  );

  const drainPendingIce = useCallback(async () => {
    const negotiator = negotiatorRef.current;
    if (!negotiator || endedRef.current) return;
    const queue = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const c of queue) {
      try {
        const type = bumpCandidateCount(remoteCandidateTypeCountsRef, c);
        if (type === 'relay') {
          relayCandidateRef.current = true;
          logCallEvent('WEBRTC_TURN_RELAY_USED', {
            callId: id,
            direction: 'remote',
            platform: Platform.OS,
          });
        }
        logCallEvent('WEBRTC_ICE_CANDIDATE_RECEIVED', {
          callId: id,
          iceType: type,
          platform: Platform.OS,
        });
        if (endedRef.current || negotiatorRef.current !== negotiator) return;
        await negotiator.ice(c);
      } catch {
        /* ignore individual errors */
      }
    }
  }, [id]);

  // ---------------------------------------------------------------------------
  // WS message handler
  // ---------------------------------------------------------------------------
  const handleSignal = useCallback(
    async (msg: any) => {
      if (endedRef.current || !msg || !msg.type) return;
      const signalCallId = msg.call_id || msg.callId || msg.data?.call_id;
      if (signalCallId !== id) return;
      const sender = msg.from || msg.senderId || msg.data?.accepted_by;
      if (sender && peerIdRef.current && sender !== peerIdRef.current &&
          msg.type !== 'call:ended') return;
      const pc = pcRef.current;
      const negotiator = negotiatorRef.current;
      const isPeerSignal =
        msg.type === 'call:offer' ||
        msg.type === 'call:answer' ||
        msg.type === 'call:ice';

      // Offers, answers and ICE can arrive while this screen is still loading
      // E2EE keys, microphone access or the PeerConnection. Dropping any of
      // them leaves both peers stuck on "Connecting", so replay them once the
      // bootstrap is complete.
      if (isPeerSignal && (!pc || !negotiator || !peerPublicKeyRef.current)) {
        logCallEvent('SIGNAL_QUEUED_PENDING_BOOTSTRAP', {
          callId: id,
          signalType: msg.type,
          has_pc: !!pc,
          has_e2ee_key: !!peerPublicKeyRef.current,
          queue_length: pendingSignalMessagesRef.current.length,
        });
        const signalId = String(msg.signal_id || '');
        if (!signalId || !pendingSignalMessagesRef.current.some(item => item.signal_id === signalId)) {
          if (pendingSignalMessagesRef.current.length >= 256) { void endCall('Call signaling queue full'); return false; }
          pendingSignalMessagesRef.current.push(msg);
        }
        return false;
      }

      // Acceptance is separate from WebRTC readiness. Stop ringback as soon
      // as the callee answers. Treat accepted/answered as a durable fallback
      // readiness signal too: if a transient call:ready is missed while iOS is
      // resuming from CallKit, the caller must still send the SDP offer.
      if (msg.type === 'call:accepted' || msg.type === 'call:accept') {
        if (isCaller) {
          const acceptedBy =
            msg.from ||
            msg.senderId ||
            msg.data?.accepted_by ||
            msg.accepted_by ||
            null;

          logCallEvent('CALL_ACCEPTED_EVENT_RECEIVED', {
            callId: id,
            acceptedBy,
            currentStatus: statusRef.current,
            peerReady: peerReadyRef.current,
          });

          // Immediately stop ringback and update UI to show call is being connected
          stopRingback();
          if (!connectedRef.current && !endedRef.current) {
            setStatus('connecting');
          }

          await markPeerReadyForOffer(acceptedBy, 'accepted_event');
        }
        return;
      }

      // ----- Caller side: callee is ready, can send offer -----
      if (msg.type === 'call:ready' && isCaller) {
        const from = msg.from || msg.senderId;
        if (!from) return;
        await markPeerReadyForOffer(from, 'callee_ready');
        return;
      }

      // ----- Callee side: caller's SDP offer arrived -----
      if (msg.type === 'call:offer' && !isCaller) {
        const from = msg.from;
        if (from && !peerIdRef.current) peerIdRef.current = from;
        if (!pc || !negotiator) return; // PC not ready — caller will give up on no-answer timeout

        // Keep the connection deadline until ICE actually connects.
        let answerStage = 'decrypt_offer';
        try {
          const signal = await decryptPeerSignal(msg);
          if (endedRef.current) return;
          if (!signal?.sdp) return false;
          const isRestart = signal.ice_restart === true;
          if (answerSentRef.current && !isRestart) return;
          answerSentRef.current = true;
          if (isRestart) {
            remoteSetRef.current = false;
          }
          setStatus('connecting');
          answerStage = 'set_remote_description';
          await negotiator.remote({ type: 'offer', sdp: String(signal.sdp) });
          if (endedRef.current) return;
          logCallEvent('WEBRTC_REMOTE_DESCRIPTION_SET', {
            callId: id,
            descriptionType: 'offer',
            signalingState: String(pc.signalingState || ''),
          });
          logCallEvent('WEBRTC_OFFER_RECEIVED', {
            callId: id,
            platform: Platform.OS,
          });
          remoteSetRef.current = true;
          await drainPendingIce();
          answerStage = 'create_answer';
          const answer = await negotiator.local('answer');
          if (endedRef.current || pcRef.current !== pc) return;
          logCallEvent('WEBRTC_ANSWER_CREATED', {
            callId: id,
            platform: Platform.OS,
          });
          answerStage = 'local_description_committed';
          logCallEvent('WEBRTC_LOCAL_DESCRIPTION_SET', {
            callId: id,
            descriptionType: 'answer',
            signalingState: String(pc.signalingState || ''),
          });
          if (peerIdRef.current) {
            answerStage = 'send_answer';
            const sent = await sendEncryptedSignal('call:answer', peerIdRef.current, {
              sdp: answer.sdp,
              sdp_type: answer.type || 'answer',
              ice_restart: isRestart,
            });
            if (!sent) throw new Error('Encrypted answer not sent');
            logCallEvent('WEBRTC_ANSWER_SENT', {
              callId: id,
              platform: Platform.OS,
            });
          }
        } catch (e: any) {
          if (endedRef.current) return;
          answerSentRef.current = false;
          void reportCallDiag('answer_failed', {
            answer_stage: answerStage,
            error_code: String(e?.code || e?.name || 'unknown').slice(0, 80),
            storage_unavailable: String(e?.message || '').includes('storage unavailable'),
            app_state: AppState.currentState,
          });
          setErrMsg(`Answer failed: ${e?.message || e}`);
          setStatus('failed');
          setTimeout(() => endCall('Answer failed'), 1500);
        }
        return;
      }

      // ----- Caller side: callee's SDP answer arrived -----
      if (msg.type === 'call:answer' && isCaller) {
        try {
          if (!pc || !negotiator) return;
          const signal = await decryptPeerSignal(msg);
          if (endedRef.current) return;
          if (!signal?.sdp) return false;
          if (negotiator.state !== 'have-local-offer') return;
          await negotiator.remote({ type: 'answer', sdp: String(signal.sdp) });
          if (endedRef.current || pcRef.current !== pc) return;
          logCallEvent('WEBRTC_REMOTE_DESCRIPTION_SET', {
            callId: id,
            descriptionType: 'answer',
            signalingState: String(pc.signalingState || ''),
          });
          logCallEvent('WEBRTC_ANSWER_RECEIVED', {
            callId: id,
            platform: Platform.OS,
          });
          remoteSetRef.current = true;
          await drainPendingIce();
        } catch (e: any) {
          if (negotiator?.state === 'closed') void endCall('Remote description failed');
          else setErrMsg(`SetRemote failed: ${e?.message || e}`);
          return false;
        }
        return;
      }

      // ----- Both: ICE candidates from peer -----
      if (msg.type === 'call:ice') {
        if (!pc || !negotiator) return;
        const signal = await decryptPeerSignal(msg);
        if (endedRef.current || pcRef.current !== pc || !signal?.candidate) return false;
        if (!remoteSetRef.current) {
          if (pendingIceRef.current.length >= 256) { void endCall('ICE queue full'); return false; }
          pendingIceRef.current.push(signal.candidate);
        } else {
          const type = bumpCandidateCount(remoteCandidateTypeCountsRef, signal.candidate);
          if (type === 'relay') {
            relayCandidateRef.current = true;
            logCallEvent('WEBRTC_TURN_RELAY_USED', {
              callId: id,
              direction: 'remote',
              platform: Platform.OS,
            });
          }
          logCallEvent('WEBRTC_ICE_CANDIDATE_RECEIVED', {
            callId: id,
            iceType: type,
            platform: Platform.OS,
          });
          try {
            await negotiator.ice(signal.candidate);
          } catch {
            return false;
          }
        }
        return;
      }

      // ----- Both: peer cancelled / ended / rejected -----
      if (
        msg.type === 'call:end' ||
        msg.type === 'call:reject' ||
        msg.type === 'call:cancel' ||
        msg.type === 'call:declined' ||
        msg.type === 'call:cancelled' ||
        msg.type === 'call:timeout' ||
        msg.type === 'call:failed' ||
        msg.event === 'call.declined' ||
        msg.event === 'call.cancelled' ||
        msg.event === 'call.ended' ||
        msg.event === 'call.timeout' ||
        msg.event === 'call.failed' ||
        // Server-side broadcast when /api/calls/{id}/end is called by either side.
        msg.type === 'call:ended'
      ) {
        // Only react to events for THIS call.
        const evCallId = msg.call_id ?? msg.data?.call_id;
        if (evCallId && evCallId !== id) return;
        const status = msg.data?.status;
        if (
          isCaller &&
          (
            msg.type === 'call:reject' ||
            msg.type === 'call:declined' ||
            msg.event === 'call.declined' ||
            status === 'rejected' ||
            status === 'declined'
          )
        ) {
          logCallEvent('CALLER_RECEIVED_DECLINED_EVENT', {
            callId: id,
            type: String(msg.type || ''),
            event: String(msg.event || ''),
            status: String(status || ''),
          });
        }
        closeCallFromPeer(
          msg.type === 'call:reject' || status === 'rejected' || status === 'declined'
            ? 'Call rejected'
            : msg.type === 'call:cancel' || msg.type === 'call:cancelled' || status === 'cancelled'
              ? 'Call cancelled'
              : msg.type === 'call:timeout' || status === 'timeout' || status === 'missed'
                ? 'No answer'
                : msg.type === 'call:failed' || status === 'failed'
                  ? 'Connection failed'
              : 'Call ended by peer'
        );
        return;
      }
    },
    [
      id,
      isCaller,
      drainPendingIce,
      closeCallFromPeer,
      decryptPeerSignal,
      endCall,
      markPeerReadyForOffer,
      sendEncryptedSignal,
    ]
  );

  const onWs = useCallback((msg: any) => {
    if ((msg?.call_id || msg?.callId || msg?.data?.call_id) !== id || endedRef.current) return Promise.resolve();
    const terminal = ['call:end','call:reject','call:cancel','call:declined','call:cancelled',
      'call:timeout','call:failed','call:ended'].includes(msg?.type);
    // Validated terminal controls must not wait behind network retries or SDP.
    // handleSignal retains the existing call-ID and participant checks.
    if (terminal) return handleSignal(msg).then(() => {}).catch(() => {});
    const signalId = String(msg?.signal_id || '');
    return signalQueueRef.current.enqueue(signalId, async () => {
      const handled = await handleSignal(msg);
      if (signalId && handled !== false && !endedRef.current) {
        processedSignalIdsRef.current.add(signalId);
        if (processedSignalIdsRef.current.size > 2048) {
          const oldest = processedSignalIdsRef.current.values().next().value;
          if (oldest) processedSignalIdsRef.current.delete(oldest);
        }
      }
      return handled;
    }).catch(error => {
      if (error instanceof CallSignalQueueOverflow && !endedRef.current) void endCall('Call signaling queue full');
    });
  }, [handleSignal, id, endCall]);

  const { send } = useWebSocket(onWs, !!user && status !== 'ended');
  wsSendRef.current = send;

  const applyCallDisplayName = useCallback(
    (call: CallInfo | null | undefined) => {
      if (!call) return;
      const participantById = normalizeParticipantMap(call.participants);
      let nextName = '';

      if (!isCaller) {
        const caller = call.caller_id ? participantById[call.caller_id] : null;
        nextName =
          contactDisplayName(caller) ||
          call.caller_name ||
          'Incoming call';
      } else {
        const peerId = resolvePeerId(call, user?.id);
        const peer = peerId ? participantById[peerId] : null;
        nextName = contactDisplayName(peer);
      }

      if (nextName && nextName !== callerNameRef.current) {
        setCallerName(nextName);
      }
    },
    [isCaller, user?.id],
  );

  useEffect(() => {
    cancelFullScreenIncomingCallNotification(id).catch(() => {});
    import('./sounds').then((s) => s.stopRingtone()).catch(() => {});
  }, [id]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !id) return;
    const unregister = registerMountedCallScreen(id);
    clearPendingAnsweredCall(id).catch(() => {});
    return unregister;
  }, [id]);

  useEffect(() => {
    if (!id || !user) return;
    let cancelled = false;

    let polling = false;
    const poll = async () => {
      if (endedRef.current || polling || cancelled) return;
      polling = true;
      try {
        const { data } = await api.get(`/calls/${id}/signals`);
        const signals = Array.isArray(data) ? data : [];
        for (const signal of signals) {
          if (cancelled) return;
          await onWs(signal);
        }
      } catch (error: any) {
        if ([403, 404].includes(error?.response?.status) && !cancelled) {
          closeCallFromPeer('Call ended by peer');
        }
        /* WebSocket remains the primary signaling path. */
      } finally { polling = false; }
    };

    // Immediate fetch on mount
    poll().catch(() => {});

    // Standard polling: every 750ms
    const pollingInterval = setInterval(() => {
      if (cancelled) {
        clearInterval(pollingInterval);
        return;
      }
      poll().catch(() => {});
    }, 750);

    return () => {
      cancelled = true;
      clearInterval(pollingInterval);
    };
  }, [closeCallFromPeer, id, onWs, user]);

  useEffect(() => {
    if (!id || !user) return;
    let cancelled = false;
    const activeStatuses = new Set(['accepted', 'answered', 'connecting', 'active', 'reconnecting']);
    const terminalStatuses = new Set([
      'ended',
      'rejected',
      'declined',
      'cancelled',
      'missed',
      'timeout',
      'failed',
    ]);

    let syncing = false;
    const syncCallStatus = async () => {
      if (endedRef.current || syncing || cancelled) return;
      syncing = true;
      try {
        const { data: call } = await api.get<CallInfo>(`/calls/${id}/status`);
        if (cancelled || endedRef.current || !call) return;
        applyCallDisplayName(call);

        const serverStatus = String(call.status || '').toLowerCase();
        if (activeStatuses.has(serverStatus)) {
          stopRingback();
          if (!connectedRef.current && statusRef.current !== 'connecting') {
            setStatus('connecting');
            logCallEvent('CALL_STATUS_SYNC_CONNECTED_PENDING', {
              callId: id,
              serverStatus,
              platform: Platform.OS,
            });
          }
          if (isCaller && !connectedRef.current) {
            await markPeerReadyForOffer(resolvePeerId(call, user?.id), `status_${serverStatus}`);
          }
          return;
        }

        if (terminalStatuses.has(serverStatus)) {
          closeCallFromPeer(
            serverStatus === 'cancelled'
              ? 'Call cancelled'
              : serverStatus === 'declined' || serverStatus === 'rejected'
                ? 'Call rejected'
                : 'Call ended by peer',
          );
        }
      } catch (error: any) {
        if ([403, 404].includes(error?.response?.status) && !cancelled) {
          closeCallFromPeer('Call ended by peer');
        }
      } finally { syncing = false; }
    };

    syncCallStatus().catch(() => {});
    const timer = setInterval(() => syncCallStatus().catch(() => {}), 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [applyCallDisplayName, closeCallFromPeer, id, isCaller, markPeerReadyForOffer, stopRingback, user]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!endedRef.current && pcRef.current) {
        reportCallDiag('periodic').catch(() => {});
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [reportCallDiag]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let previousState = AppState.currentState;
    const sub = AppState.addEventListener('change', (nextState) => {
      const fromState = previousState;
      previousState = nextState;
      reportCallDiag('app_state_change', {
        app_state_from: fromState,
        app_state_to: nextState,
      }).catch(() => {});

      if (nextState !== 'active' || endedRef.current) return;

      // Mobile OSes can hand the audio route back to the app while unlocking.
      // Rebind WebRTC and restore routing without rebuilding the peer connection.
      startNativeCallAudio(speakerRef.current);
      if (Platform.OS === 'android' && localStreamRef.current) {
        startActiveCallService(id, callerName).catch(() => {
          reportCallDiag('android_active_call_service_resume_failed').catch(() => {});
        });
      }
      const pc = pcRef.current;
      if (
        pc &&
        pc.connectionState !== 'connected' &&
        pc.iceConnectionState !== 'connected' &&
        pc.iceConnectionState !== 'completed'
      ) {
        if (isCaller && peerReadyRef.current && !offerSentRef.current) {
          sendCallerOffer('app_resume_after_accept', readyPeerIdRef.current || peerIdRef.current)
            .catch(() => {});
        }
        scheduleConnectionRecovery(pc);
      }
    });
    return () => sub.remove();
  }, [
    callerName,
    id,
    isCaller,
    reportCallDiag,
    scheduleConnectionRecovery,
    sendCallerOffer,
    speakerOn,
    startNativeCallAudio,
  ]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    return subscribeToCallKeepActions(({ callId, action, muted: nativeMuted, speaker: nativeSpeaker }) => {
      if (callId.toLowerCase() === id.toLowerCase() && action === 'audioRoute') setSpeakerOn(Boolean(nativeSpeaker));
      if (callId.toLowerCase() === id.toLowerCase() && action === 'mute') {
        const value = Boolean(nativeMuted);
        mutedRef.current = value;
        setMuted(value);
        localStreamRef.current?.getAudioTracks?.().forEach((track: any) => { track.enabled = !value; });
      }
      if (callId.toLowerCase() === id.toLowerCase() && action === 'end') {
        closeCallFromPeer('Call ended');
      }
    });
  }, [closeCallFromPeer, id]);

  // ---------------------------------------------------------------------------
  // Lifecycle: bootstrap the call when component mounts
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;

    const sendReadyWithRetry = async (attempt = 0) => {
      if (endedRef.current || cancelled || connectedRef.current) return;
      const target = peerIdRef.current; // for callee = caller_id from URL
      if (target) {
        const createdAt = new Date().toISOString();
        const payload = {
          type: 'call:ready',
          to: target,
          call_id: id,
          callId: id,
          conversation_id: conversationIdParam,
          senderId: user?.id || '',
          receiverId: target,
          platform: Platform.OS,
          createdAt,
          payload: {
            encrypted: false,
            hasPayload: false,
          },
          signal_id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
        try {
          await api.post(`/calls/${id}/signals`, payload);

        } catch {}
      }
      if (attempt < READY_RETRY_MAX) {
        readyRetryRef.current = setTimeout(
          () => sendReadyWithRetry(attempt + 1).catch(() => {}),
          READY_RETRY_MS
        );
      }
    };

    const bootstrap = async () => {
      reportCallDiag('bootstrap_start').catch(() => {});
      try {
        const { data: current } = await api.get(`/calls/${id}/status`, { timeout: 5000 });
        if (cancelled || endedRef.current) return;
        if (current?.ended_at || ['ended','cancelled','declined','rejected','missed','timeout','failed'].includes(current?.status)) {
          void closeCallFromPeer('Call no longer available'); return;
        }
      } catch (error: any) {
        if (!cancelled && !endedRef.current) void closeCallFromPeer('Call status unavailable');
        return;
      }
      if (!isCaller) {
        try {
          const { data } = await api.post(`/calls/${id}/accept`, undefined, { timeout: 5000 });
          if (cancelled || endedRef.current) return;
          if (data?.accepted !== true) { void closeCallFromPeer('Call no longer available'); return; }
          // Persist CONNECTING only after authoritative acceptance by this device.
          await saveActiveCallState({
            activeCallId: id, callStatus: 'CONNECTING', callerId: callerIdParam || '',
            conversationId: conversationIdParam || '', mode: 'audio',
          }).catch(() => {});
          if (cancelled || endedRef.current) {
            await clearActiveCallState(id).catch(() => {});
            return;
          }
          startNegotiationDeadline();
        } catch (error: any) {
          if (!cancelled && !endedRef.current) void closeCallFromPeer('Call acceptance unavailable');
          return;
        }
      }

      // CALLER: Fetch call info to get peer ID if we don't have it yet.
      // Without peer ID, we can't send early offer (nowhere to send it).
      if (isCaller && !peerIdRef.current) {
        try {
          logCallEvent('CALLER_FETCHING_CALL_INFO_FOR_PEER_ID', { callId: id });
          const { data: callInfo } = await api.get(`/calls/${id}`);
          const peerId = resolvePeerId(callInfo, user?.id);
          if (peerId) {
            peerIdRef.current = peerId;
            logCallEvent('CALLER_RESOLVED_PEER_ID_FROM_BACKEND', {
              callId: id,
              peer_id: peerId,
            });
          } else {
            logCallEvent('CALLER_NO_PEER_ID_IN_CALL_INFO', { callId: id });
          }
        } catch (err: any) {
          logCallEvent('CALLER_FAILED_TO_FETCH_CALL_INFO', {
            callId: id,
            error: err?.message,
          });
          /* Will fall back to waiting for call:accepted */
        }
      }

      // 1. Fetch ICE servers (cached on backend)
      await fetchIceServers();
      reportCallDiag('ice_servers_loaded').catch(() => {});
      if (cancelled || endedRef.current) return;

      // 2. Resolve and verify call E2EE keys before touching media/WebRTC.
      const e2eeReady = await ensureCallPeerE2EE();
      if (!e2eeReady) {
        reportCallDiag('e2ee_failed').catch(() => {});
        setTimeout(() => endCall('E2EE unavailable'), 1500);
        return;
      }
      reportCallDiag('e2ee_ready').catch(() => {});
      if (cancelled || endedRef.current) return;

      if (isCaller && Platform.OS === 'ios') {
        const started = await startOutgoingCallNative({
          callId: id, conversationId: conversationIdParam || '',
          callerId: peerIdRef.current || '', callerName: callerNameRef.current,
        });
        if (!started) { void endCall('System call unavailable'); return; }
        if (cancelled || endedRef.current) { endIncomingCallNative(id); return; }
      }

      // CallKit must actually activate audio before iOS opens the microphone.
      if (Platform.OS === 'ios') {
        const audioReady = await waitForWebRtcAudioSession();
        if (cancelled || endedRef.current) return;
        if (!audioReady) { void endCall('Audio session unavailable'); return; }
      }
      // Android owns its audio mode through InCallManager.
      startNativeCallAudio(Platform.OS === 'web');

      // 3. Get microphone access
      const stream = await ensureMedia();
      if (!stream) {
        // ensureMedia already set errMsg; end the call
        reportCallDiag('media_failed').catch(() => {});
        setTimeout(() => endCall('No microphone'), 1500);
        return;
      }
      if (cancelled || endedRef.current) {
        stream.getTracks?.().forEach((track: any) => track.stop());
        return;
      }
      stream.getAudioTracks?.().forEach((track: any) => { track.enabled = !mutedRef.current; });
      localStreamRef.current = stream;
      reportCallDiag('local_media_ready').catch(() => {});

      // Android must own a microphone foreground service before the app can
      // move behind the lock screen. Waiting for ICE to connect is too late:
      // Android 12+ can reject a foreground-service start from the background.
      if (Platform.OS === 'android') {
        try {
          await startActiveCallService(id, callerName);
          reportCallDiag('android_active_call_service_confirmed').catch(() => {});
        } catch {
          reportCallDiag('android_active_call_service_start_failed').catch(() => {});
          if (!cancelled && !endedRef.current) void endCall('Background audio service unavailable');
          return;
        }
      }

      if (cancelled || endedRef.current) { stopActiveCallService(id).catch(() => {}); return; }
      // 4. Setup PC
      const pc = setupPeer(stream);
      if (!pc) {
        reportCallDiag('peer_setup_failed').catch(() => {});
        setTimeout(() => endCall('WebRTC unavailable'), 1500);
        return;
      }
      pcRef.current = pc;
      negotiatorRef.current = new CallPeerNegotiator(pc, Platform.OS !== 'web');
      reportCallDiag('peer_setup_ready').catch(() => {});

      const pendingSignals = pendingSignalMessagesRef.current;
      pendingSignalMessagesRef.current = [];
      logCallEvent('REPLAYING_PENDING_SIGNALS', {
        callId: id,
        count: pendingSignals.length,
        signal_types: pendingSignals.map((s: any) => s.type).join(','),
      });
      for (const pendingSignal of pendingSignals) {
        if (cancelled || endedRef.current) return;
        await onWs(pendingSignal);
      }

      // 5. Set initial status. If the caller already learned about
      // accepted/answered while bootstrapping, do not go back to ringing.
      if (connectedRef.current || endedRef.current) return;
      if (isCaller) {
        if (peerReadyRef.current || offerSentRef.current) {
          setStatus('connecting');
        } else {
          setStatus('ringing');
          startRingback();
        }
      } else {
        setStatus('connecting');
      }

      // Acceptance may arrive before the peer is initialized. Send only once
      // the backend-confirmed acceptance and local bootstrap both completed.
      if (isCaller && peerReadyRef.current && !offerSentRef.current) {
        await sendCallerOffer('bootstrap_complete', readyPeerIdRef.current || peerIdRef.current);
      }

      // 7. Callee: notify caller we're ready (will retry)
      if (!isCaller) {
        sendReadyWithRetry().catch(() => {});
      }
    };

    // 6. Safety timeout: must never stay in ringing/connecting forever.
    timeoutTimerRef.current = setTimeout(() => {
      if (endedRef.current || connectedRef.current) return;
      logCallEvent(isCaller ? 'CALLER_CONNECTING_TIMEOUT_ENFORCED' : 'CALLEE_CONNECTING_TIMEOUT_ENFORCED', {
        callId: id,
        status: statusRef.current,
        peerReady: peerReadyRef.current,
        offerSent: offerSentRef.current,
        answerSent: answerSentRef.current,
      });
      endCall(isCaller ? 'No answer' : 'Call setup failed');
    }, CALL_TIMEOUT_MS);

    bootstrap().catch(() => {
      if (!cancelled && !endedRef.current) void endCall('Call setup failed');
    });

    return () => {
      cancelled = true;
      endedRef.current = true;
      signalQueueRef.current.close();
      endIncomingCallNative(id);
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------------
  // UI actions
  // ---------------------------------------------------------------------------
  const toggleMute = () => {
    setMuted((m) => {
      const next = !m;
      mutedRef.current = next;
      try {
        localStreamRef.current?.getAudioTracks?.().forEach((t: any) => {
          t.enabled = !next;
        });
        if (Platform.OS === 'ios') setNativeCallMuted(id, next);
        else if (Platform.OS === 'android') InCall.setMicrophoneMute(next);
      } catch {}
      return next;
    });
  };

  const toggleSpeaker = () => {
    setSpeakerOn((s) => {
      const next = !s;
      try {
        if (Platform.OS === 'ios') {
          void setNativeCallSpeaker(id, next).catch(() => setSpeakerOn(s));
        } else if (Platform.OS === 'android') {
          InCall.setForceSpeakerphoneOn(next);
          InCall.setSpeakerphoneOn(next);
        }
      } catch {}
      return next;
    });
  };

  const handleEndPress = () => {
    if (endedRef.current) { returnToChat(); return; }
    if (status === 'ringing' && isCaller && peerIdRef.current) {
      // Caller cancels before pickup
      try {
        wsSendRef.current?.({
          type: 'call:cancel',
          to: peerIdRef.current,
          call_id: id,
          conversation_id: conversationIdParam,
        });
      } catch {}
    }
    endCall('Hung up');
  };

  // ---------------------------------------------------------------------------
  // Initial peer name (caller fetches call info)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    (async () => {
      try {
        const { data: call } = await api.get<CallInfo>(`/calls/${id}`);
        if (!call) return;
        const participantById = normalizeParticipantMap(call.participants);
        if (!isCaller) {
          const caller = call.caller_id ? participantById[call.caller_id] : null;
          setCallerName(
            contactDisplayName(caller) ||
              call.caller_name ||
              'Incoming call'
          );
          return;
        }
        const peerId = resolvePeerId(call, user?.id);
        if (peerId) {
          const participant = participantById[peerId];
          const participantName = contactDisplayName(participant);
          if (participantName) {
            setCallerName(participantName);
            return;
          }
          try {
            const { data: contacts } = await api.get('/contacts');
            const peer = Array.isArray(contacts)
              ? (contacts as ContactInfo[]).find((c) => c.id === peerId)
              : null;
            setCallerName(contactDisplayName(peer, 'Calling…'));
          } catch {
            setCallerName('Calling…');
          }
        }
      } catch (e) {
        console.warn('call info fetch', formatApiErrorDetail(e));
      }
    })();
  }, [id, isCaller, user?.id]);

  return {
    id, isCaller, callerName, status, muted, speakerOn, elapsedSec, errMsg,
    remoteStreamUrl, RTCViewComponent, debugLine, toggleMute, toggleSpeaker, handleEndPress,
  };
}

export type CallEngineSnapshot = ReturnType<typeof useCallEngine>;


