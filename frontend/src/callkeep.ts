/**
 * iOS CallKit integration. Android uses its own full-screen notification
 * implementation and never enters this module's native call path.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import type { HandoffResult } from './nativeCallHandoff';
import {
  activateWebRtcAudioSession,
  deactivateWebRtcAudioSession,
} from './webrtcAudioSession';
import {
  cacheTerminatedCallId,
  clearActiveCallState,
  getActiveCallState,
  getCachedTerminatedCallStatus,
  isTerminalCallStatus,
  logCallEvent,
  mapBackendCallStatus,
} from './callState';

let initialized = false;
let setupPromise: Promise<boolean> | null = null;
const activeCalls = new Map<string, IncomingCallInfo>();
const outgoingCalls = new Set<string>();
const displayedCalls = new Set<string>();
const answeredCalls = new Set<string>();
const suppressedEndEvents = new Set<string>();
const mountedCallScreens = new Set<string>();
const actionListeners = new Set<(action: CallKeepAction) => void>();
let nativeActionQueue: Promise<void> = Promise.resolve();
const handledAnswers = new Set<string>();
const handledEnds = new Set<string>();

function enqueueNativeAction(action: () => Promise<void>): Promise<void> {
  const work = nativeActionQueue.then(action);
  nativeActionQueue = work.catch((error) => {
    console.warn("[callkeep] native action failed", error);
  });
  return work;
}

const ACTIVE_CALL_PREFIX = 'ghostel_active_call_v1:';
const PENDING_ANSWERED_CALL_KEY = 'ghostel_pending_answered_call_v1';
const PENDING_END_PREFIX = 'ghostel_pending_native_end_v1:';

let startAnswer: ((id: string, isActionCurrent?: () => Promise<boolean>) => Promise<HandoffResult>) | null = null;
let bindingVersion = 0;
let flushingAnswer = false;
let flushEnd: ((id: string) => Promise<HandoffResult>) | null = null;

const ANSWER_ROUTE_RETRY_MS = [100, 250, 500, 1000, 2000, 4000, 8000, 12000, 20000, 30000];
const ANSWER_ROUTE_MAX_AGE_MS = 90_000;
const SUPPRESSED_NATIVE_END_TTL_MS = 30_000;

export type IncomingCallInfo = {
  callId: string;
  conversationId: string;
  callerId: string;
  callerName: string;
  callerAvatar?: string | null;
  outgoing?: boolean;
};

export type CallKeepAction = {
  callId: string;
  action: 'answer' | 'end' | 'mute' | 'audioRoute';
  speaker?: boolean;
  muted?: boolean;
};

const callKeepOptions = {
  ios: {
    appName: 'ghostel.app',
    handleType: 'generic',
    supportsVideo: false,
    includesCallsInRecents: false,
    maximumCallGroups: '1',
    maximumCallsPerCallGroup: '1',
    audioSession: {
      categoryOptions: 0x4,
      mode: 'AVAudioSessionModeVoiceChat',
    },
  },
  android: {
    selfManaged: false,
  },
};

export function bindCallKeepBridge(opts: {
  startAnswer: (id: string, isActionCurrent?: () => Promise<boolean>) => Promise<HandoffResult>;
  endCall: (id: string) => Promise<HandoffResult>;
}): () => void {
  if (Platform.OS !== 'ios') return () => {};
  const version = ++bindingVersion;
  startAnswer = opts.startAnswer;
  flushEnd = opts.endCall;
  enqueueNativeAction(flushPendingNativeActions);
  return () => {
    if (bindingVersion !== version) return;
    ++bindingVersion;
    startAnswer = null;
    flushEnd = null;
  };
}

export function subscribeToCallKeepActions(
  listener: (action: CallKeepAction) => void,
): () => void {
  actionListeners.add(listener);
  return () => actionListeners.delete(listener);
}

export function registerMountedCallScreen(callId: string): () => void {
  const key = normalizeCallId(callId);
  mountedCallScreens.add(key);
  return () => { mountedCallScreens.delete(key); };
}

export function isIncomingCallNativeDisplayed(callId: string): boolean {
  return Platform.OS === 'ios' && displayedCalls.has(normalizeCallId(callId));
}

export async function hydrateIncomingCallNative(info: IncomingCallInfo): Promise<void> {
  if (Platform.OS !== 'ios') return;
  const key = normalizeCallId(info.callId);
  if (!key) return;
  displayedCalls.add(key);
  await rememberIncomingCall(info);
}

function emitCallKeepAction(action: CallKeepAction): void {
  for (const listener of actionListeners) {
    try {
      listener(action);
    } catch {
      /* one consumer must not block the others */
    }
  }
}

function normalizeCallId(callId: string): string {
  return String(callId || '').toLowerCase();
}

function activeCallKey(callId: string): string {
  return `${ACTIVE_CALL_PREFIX}${normalizeCallId(callId)}`;
}

function suppressedNativeEndKey(callId: string): string {
  return `ghostel_suppressed_callkeep_end_v1:${normalizeCallId(callId)}`;
}

async function rememberIncomingCall(info: IncomingCallInfo): Promise<void> {
  const key = normalizeCallId(info.callId);
  if (!key) return;
  activeCalls.set(key, info);
  await AsyncStorage.setItem(activeCallKey(info.callId), JSON.stringify(info));
}

async function getIncomingCallInfo(callId: string): Promise<IncomingCallInfo | null> {
  const key = normalizeCallId(callId);
  if (!key) return null;
  const cached = activeCalls.get(key);
  if (cached) return cached;

  const raw = await AsyncStorage.getItem(activeCallKey(callId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as IncomingCallInfo;
    if (parsed.callId && parsed.conversationId && parsed.callerId) {
      activeCalls.set(key, parsed);
      return parsed;
    }
  } catch {
    await AsyncStorage.removeItem(activeCallKey(callId));
  }
  return null;
}

function extractCallKeepUuid(event: any): string {
  return String(
    event?.callUUID ||
      event?.callUuid ||
      event?.uuid ||
      event?.data?.callUUID ||
      event?.data?.callUuid ||
      event?.data?.uuid ||
      event?.data?.call_id ||
      event?.payload?.call_id ||
      '',
  );
}

type NativeJournalEvent = { call_id: string; event_id: string; action: 'answer' | 'end'; created_at: number };
type NativeJournal = { ghostelPeekActions: () => Promise<NativeJournalEvent[]>; ghostelAckAction: (id: string) => Promise<boolean> };
function nativeJournal(): NativeJournal | null {
  try {
    const mod = require('react-native').NativeModules?.RNCallKeep;
    return mod?.ghostelPeekActions && mod?.ghostelAckAction ? mod : null;
  } catch { return null; }
}

function journaledAction(event: any): boolean {
  return !!nativeJournal() && (event?.data?.ghostelJournaled ?? event?.ghostelJournaled) === true;
}

async function acknowledgeJournalAction(journal: NativeJournal, id: string): Promise<void> {
  if (!await journal.ghostelAckAction(id)) throw new Error('CallKit journal ACK failed');
}

// Stop local media and persist the backend end intent before acknowledging the
// native event. A replacement event with another UUID survives the old ACK.
async function drainNativeEnds(journal: NativeJournal): Promise<void> {
  for (const event of await journal.ghostelPeekActions()) {
    if (event.action !== 'end') continue;
    await handleEndCall(event.call_id, { defer: true, fromInitialEvent: true, createdAt: event.created_at * 1000 });
    await acknowledgeJournalAction(journal, event.event_id);
  }
}

// Native answers remain in the native file until authenticated handoff.
// Re-check the exact action after the backend lookup: an end may have won.
async function drainNativeAnswers(journal: NativeJournal): Promise<void> {
  const dispatch = startAnswer;
  if (!dispatch) return;
  for (const event of await journal.ghostelPeekActions()) {
    if (dispatch !== startAnswer) return;
    if (event.action !== 'answer') continue;
    const id = normalizeCallId(event.call_id);
    const isCurrent = async () => dispatch === startAnswer &&
      (await journal.ghostelPeekActions()).some(item => item.event_id === event.event_id && item.action === 'answer');
    if (!await isCurrent()) continue;
    if (handledEnds.has(id) || await getCachedTerminatedCallStatus(id)) {
      await acknowledgeJournalAction(journal, event.event_id);
      continue;
    }
    const result = await dispatch(id, isCurrent);
    if (dispatch !== startAnswer) return;
    if (result === 'retry') continue;
    const current = await isCurrent();
    await acknowledgeJournalAction(journal, event.event_id);
    if (result === 'started') {
      answeredCalls.add(id);
      handledAnswers.add(id);
      logCallEvent('IOS_NATIVE_JOURNAL_HANDOFF', { callId: id });
    } else if (current) endIncomingCallNative(id);
  }
}

async function replayCallKeepEvent(event: any, defer = false): Promise<void> {
  const name = String(event?.name || event?.type || '');
  if (name.includes('DidActivateAudioSession')) { activateWebRtcAudioSession(); return; }
  if (name.includes('DidDeactivateAudioSession')) { deactivateWebRtcAudioSession(); return; }
  const callUUID = extractCallKeepUuid(event);
  if (name.includes('DidDisplayIncomingCall')) {
    await hydrateFromCallKeepDisplay(event?.data || event);
    return;
  }
  if (!callUUID || journaledAction(event)) return;
  if (name.includes('PerformAnswerCallAction') || name === 'answerCall') {
    await handleAnswerCall(callUUID, defer);
  } else if (name.includes('PerformEndCallAction') || name === 'endCall') {
    await handleEndCall(callUUID, { fromInitialEvent: true, defer });
  }
}

async function forgetIncomingCall(callId: string): Promise<void> {
  const key = normalizeCallId(callId);
  if (!key) return;
  activeCalls.delete(key);
  outgoingCalls.delete(key);
  displayedCalls.delete(key);
  await AsyncStorage.removeItem(activeCallKey(callId));
}

async function clearPendingIncomingCall(callId: string): Promise<void> {
  try {
    const store = require('./incomingCallStore');
    await store.clearPendingIncomingCall(callId);
  } catch {
    /* best-effort state cleanup */
  }
}

export async function clearPendingAnsweredCall(callId?: string): Promise<void> {
  const raw = await AsyncStorage.getItem(PENDING_ANSWERED_CALL_KEY);
  if (!raw) return;
  if (!callId) {
    await AsyncStorage.removeItem(PENDING_ANSWERED_CALL_KEY);
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    const pendingCallId = String(parsed?.callId || '');
    if (!pendingCallId || normalizeCallId(pendingCallId) === normalizeCallId(callId)) {
      await AsyncStorage.removeItem(PENDING_ANSWERED_CALL_KEY);
    }
  } catch {
    if (raw.includes(`/call/${callId}`)) {
      await AsyncStorage.removeItem(PENDING_ANSWERED_CALL_KEY);
    }
  }
}

// Persist the explicit action before attempting authenticated handoff. No
// cached caller metadata, WS accept, or navigation is used as authority.
async function flushPendingAnsweredCall(): Promise<void> {
  const dispatch = startAnswer;
  if (!dispatch || flushingAnswer) return;
  flushingAnswer = true;
  try {
    const raw = await AsyncStorage.getItem(PENDING_ANSWERED_CALL_KEY);
    if (!raw) return;
    let pending: { callId?: string; createdAt?: number } | null;
    try { pending = JSON.parse(raw); } catch { await AsyncStorage.removeItem(PENDING_ANSWERED_CALL_KEY); return; }
    const id = String(pending?.callId || '');
    const age = Date.now() - Number(pending?.createdAt || 0);
    if (!id || age < 0 || age > ANSWER_ROUTE_MAX_AGE_MS || handledEnds.has(normalizeCallId(id))) {
      await clearPendingAnsweredCall(id);
      return;
    }
    const result = await dispatch(id);
    if (startAnswer !== dispatch) return;
    if (result === 'retry') return;
    await clearPendingAnsweredCall(id);
    if (result === 'started') {
      answeredCalls.add(normalizeCallId(id));
      logCallEvent('IOS_NATIVE_ANSWER_ENGINE_HANDOFF', { callId: id });
    } else {
      endIncomingCallNative(id);
    }
  } finally { flushingAnswer = false; }
}

async function handleAnswerCall(callUUID: string, defer = false): Promise<void> {
  const key = normalizeCallId(callUUID);
  if (!key || handledAnswers.has(key) || handledEnds.has(key) || mountedCallScreens.has(key)) return;
  if (await getCachedTerminatedCallStatus(callUUID)) { endIncomingCallNative(callUUID); return; }
  await AsyncStorage.setItem(PENDING_ANSWERED_CALL_KEY, JSON.stringify({ callId: key, createdAt: Date.now() }));
  handledAnswers.add(key);
  answeredCalls.add(key);
  logCallEvent('IOS_CALLKIT_ANSWER_INTENT_SAVED', { callId: key });
  if (!defer) await flushPendingNativeActions();
  scheduleNativeActionRetries();
}

function scheduleNativeActionRetries(): void {
  ANSWER_ROUTE_RETRY_MS.forEach(delay => {
    setTimeout(() => { enqueueNativeAction(flushPendingNativeActions); }, delay);
  });
}

async function markSuppressedNativeEnd(callId: string): Promise<void> {
  const key = normalizeCallId(callId);
  if (!key) return;
  await AsyncStorage.setItem(suppressedNativeEndKey(callId), String(Date.now()));
}

async function consumeSuppressedNativeEnd(callId: string): Promise<boolean> {
  const key = normalizeCallId(callId);
  if (!key) return false;
  const storageKey = suppressedNativeEndKey(callId);
  const raw = await AsyncStorage.getItem(storageKey);
  if (!raw) return false;
  await AsyncStorage.removeItem(storageKey);
  const timestamp = Number(raw);
  return Number.isFinite(timestamp) && Date.now() - timestamp <= SUPPRESSED_NATIVE_END_TTL_MS;
}

async function hydrateFromCallKeepDisplay(event: any): Promise<void> {
  const payload = event?.payload;
  if (!payload || typeof payload !== 'object') return;
  const callId = String(payload.call_id || payload.uuid || event?.callUUID || '');
  const conversationId = String(payload.conversation_id || '');
  const callerId = String(payload.caller_id || event?.handle || '');
  if (!callId || !conversationId || !callerId) return;
  const cachedTerminalStatus = await getCachedTerminatedCallStatus(callId);
  if (cachedTerminalStatus) {
    logCallEvent('STALE_PUSH_IGNORED', {
      callId,
      terminalStatus: cachedTerminalStatus,
      source: 'callkeep_display_cached_terminal',
    });
    endIncomingCallNative(callId);
    return;
  }

  const info: IncomingCallInfo = {
    callId,
    conversationId,
    callerId,
    callerName: String(payload.caller_name || event?.localizedCallerName || 'Caller'),
  };
  await hydrateIncomingCallNative(info);
  try {
    const { showIncomingCallFromPush } = require('./incomingCallStore');
    await showIncomingCallFromPush({
      ...payload,
      call_id: callId,
      received_at: Date.now(),
    });
  } catch {
    /* active incoming-call recovery remains available */
  }
}

async function flushPendingNativeActions(): Promise<void> {
  const journal = nativeJournal();
  if (journal) await drainNativeEnds(journal);
  const dispatch = flushEnd;
  if (dispatch) {
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(PENDING_END_PREFIX));
    for (const key of keys) {
      if (dispatch !== flushEnd) return;
      const id = key.slice(PENDING_END_PREFIX.length);
      const age = Date.now() - Number(await AsyncStorage.getItem(key));
      if (age < 0 || age > ANSWER_ROUTE_MAX_AGE_MS) { await AsyncStorage.removeItem(key); continue; }
      const result = await dispatch(id);
      if (dispatch !== flushEnd) return;
      if (result !== 'retry') await AsyncStorage.removeItem(key);
    }
  }
  if (journal) await drainNativeAnswers(journal);
  await flushPendingAnsweredCall();
}

async function handleEndCall(
  callUUID: string,
  { fromInitialEvent = false, defer = false, createdAt = Date.now() }: { fromInitialEvent?: boolean; defer?: boolean; createdAt?: number } = {},
): Promise<void> {
  const key = normalizeCallId(callUUID);
  if (!key || handledEnds.has(key)) return;
  const persistentSuppressedEnd = await consumeSuppressedNativeEnd(callUUID);
  if (suppressedEndEvents.delete(key) || persistentSuppressedEnd) {
    answeredCalls.delete(key);
    await forgetIncomingCall(callUUID);
    return;
  }

  // Write before clearing the pending answer or disconnecting local media.
  // The backend operation is replayed only after authentication is available.
  await AsyncStorage.setItem(PENDING_END_PREFIX + key, String(createdAt));
  handledEnds.add(key);
  await clearPendingAnsweredCall(key).catch(() => {});
  emitCallKeepAction({ callId: key, action: 'end' });
  answeredCalls.delete(key);
  await forgetIncomingCall(key);
  await clearPendingIncomingCall(key);
  await clearActiveCallState(key).catch(() => {});
  await cacheTerminatedCallId(key, 'ENDED').catch(() => {});
  logCallEvent('IOS_NATIVE_END_INTENT_SAVED', { callId: key, fromInitialEvent });
  if (!defer) await flushPendingNativeActions();
  scheduleNativeActionRetries();
}

export async function setupCallKeep(): Promise<boolean> {
  if (initialized) return true;
  if (Platform.OS !== 'ios') return false;
  if (setupPromise) return setupPromise;

  setupPromise = (async () => {
    try {
      const RNCallKeep = require('react-native-callkeep').default;
      await RNCallKeep.setup(callKeepOptions);
      // No custom ringtone is configured; CallKit uses the system ringtone.
      logCallEvent('IOS_CALLKIT_SYSTEM_RINGTONE_USED');

      RNCallKeep.addEventListener(
        'answerCall',
        (event: { callUUID: string; ghostelJournaled?: boolean }) => {
          if (journaledAction(event)) { enqueueNativeAction(flushPendingNativeActions); scheduleNativeActionRetries(); }
          else enqueueNativeAction(() => handleAnswerCall(event.callUUID));
        },
      );
      RNCallKeep.addEventListener(
        'endCall',
        (event: { callUUID: string; ghostelJournaled?: boolean }) => {
          if (journaledAction(event)) { enqueueNativeAction(flushPendingNativeActions); scheduleNativeActionRetries(); }
          else enqueueNativeAction(() => handleEndCall(event.callUUID));
        },
      );
      RNCallKeep.addEventListener('didDisplayIncomingCall', (event: any) => {
        logCallEvent('IOS_LOCK_SCREEN_INCOMING_CALL_REPORTED', {
          callId: event?.callUUID || event?.payload?.call_id || '',
        });
        enqueueNativeAction(() => hydrateFromCallKeepDisplay(event));
      });
      RNCallKeep.addEventListener('didPerformSetMutedCallAction', (event: { callUUID: string; muted: boolean }) => {
        emitCallKeepAction({ callId: event.callUUID, action: 'mute', muted: event.muted });
      });
      RNCallKeep.addEventListener('didChangeAudioRoute', (event: { output: string; callUUID?: string }) => {
        const ids = event.callUUID ? [event.callUUID] : [...activeCalls.keys()];
        for (const callId of ids) emitCallKeepAction({ callId, action: 'audioRoute', speaker: event.output === 'Speaker' });
      });
      RNCallKeep.addEventListener('didResetProvider', () => {
        for (const callId of activeCalls.keys()) {
          enqueueNativeAction(() => handleEndCall(callId));
        }
        deactivateWebRtcAudioSession();
      });
      RNCallKeep.addEventListener('didActivateAudioSession', () => {
        logCallEvent('IOS_CALLKIT_DID_ACTIVATE_AUDIO_SESSION');
        logCallEvent('IOS_AUDIO_SESSION_CATEGORY_SET', { categoryOptions: 0x4 });
        logCallEvent('IOS_AUDIO_SESSION_MODE_SET', { mode: 'AVAudioSessionModeVoiceChat' });
        logCallEvent('IOS_AUDIO_SESSION_ACTIVATE_REQUEST');
        try {
          activateWebRtcAudioSession();
          logCallEvent('IOS_AUDIO_SESSION_ACTIVATED_SUCCESS');
        } catch {
          logCallEvent('IOS_AUDIO_SESSION_ACTIVATED_FAILED');
        }

      });
      RNCallKeep.addEventListener('didDeactivateAudioSession', () => {
        logCallEvent('IOS_CALLKIT_DID_DEACTIVATE_AUDIO_SESSION');
        deactivateWebRtcAudioSession();
      });
      RNCallKeep.addEventListener('didLoadWithEvents', (events: any[]) => {
        enqueueNativeAction(async () => {
          for (const event of Array.isArray(events) ? events : []) await replayCallKeepEvent(event, true);
          await flushPendingNativeActions();
        });
      });

      AppState.addEventListener('change', async (state) => {
        if (state !== 'active') return;

        logCallEvent('APP_RESUME_CALL_SYNC_START');
        try {
          const activeState = await getActiveCallState();
          if (activeState?.activeCallId) {
            const status = String(activeState.callStatus || '').toUpperCase();
            logCallEvent('APP_RESUME_CALL_SYNC_RESULT', {
              callId: activeState.activeCallId,
              status,
            });
            if (status === 'ACCEPTED' || status === 'ANSWERED') {
              logCallEvent('APP_RESUME_ACCEPTED_CALL_FOUND', { callId: activeState.activeCallId });
              logCallEvent('APP_RESUME_DO_NOT_CLEAR_ACTIVE_CALL', { callId: activeState.activeCallId });
            } else if (status === 'CONNECTING') {
              logCallEvent('APP_RESUME_CONNECTING_CALL_FOUND', { callId: activeState.activeCallId });
              logCallEvent('APP_RESUME_DO_NOT_CLEAR_ACTIVE_CALL', { callId: activeState.activeCallId });
            } else if (status === 'ACTIVE' || status === 'CONNECTED') {
              logCallEvent('APP_RESUME_ACTIVE_CALL_FOUND', { callId: activeState.activeCallId });
              logCallEvent('APP_RESUME_DO_NOT_CLEAR_ACTIVE_CALL', { callId: activeState.activeCallId });
            } else if (isTerminalCallStatus(mapBackendCallStatus(status))) {
              logCallEvent('APP_RESUME_CLEAR_ONLY_TERMINAL_CALL', { callId: activeState.activeCallId });
            }
          } else {
            logCallEvent('APP_RESUME_CALL_SYNC_RESULT', { activeCallId: null });
          }
        } catch {}
        enqueueNativeAction(flushPendingNativeActions);

      });

      initialized = true;

      // Replay a CallKit action made before the JavaScript bridge was ready.
      try {
        const events = await RNCallKeep.getInitialEvents?.();
        await enqueueNativeAction(async () => {
          for (const event of Array.isArray(events) ? events : []) await replayCallKeepEvent(event, true);
          await flushPendingNativeActions();
          RNCallKeep.clearInitialEvents?.();
        });
      } catch {
        /* live event listeners remain available */
      }
      scheduleNativeActionRetries();
      return true;
    } catch (error) {
      console.warn('[callkeep] setup failed', error);
      setupPromise = null;
      return false;
    }
  })();

  return setupPromise;
}

export async function displayIncomingCallNative(
  info: IncomingCallInfo,
): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  const key = normalizeCallId(info.callId);
  if (!key || displayedCalls.has(key)) return !!key;
  displayedCalls.add(key);

  try {
    if (!(await setupCallKeep())) throw new Error('CallKeep unavailable');
    const RNCallKeep = require('react-native-callkeep').default;
    await rememberIncomingCall(info);
    await RNCallKeep.displayIncomingCall(
      info.callId,
      info.callerId,
      info.callerName,
      'generic',
      false,
    );
    return true;
  } catch (error) {
    displayedCalls.delete(key);
    console.warn('[callkeep] displayIncomingCall failed', error);
    return false;
  }
}

export async function answerIncomingCallNative(callId: string): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  const key = normalizeCallId(callId);
  if (!key) return false;

  try {
    if (!(await setupCallKeep())) return false;
    const RNCallKeep = require('react-native-callkeep').default;
    answeredCalls.add(key);
    await RNCallKeep.answerIncomingCall(callId);
    return true;
  } catch {
    return false;
  }
}

/** End CallKit UI without treating the resulting native event as a rejection. */
export function endIncomingCallNative(callId: string): void {
  if (Platform.OS !== 'ios') return;
  const key = normalizeCallId(callId);
  if (!key) return;

  try {
    const RNCallKeep = require('react-native-callkeep').default;
    suppressedEndEvents.add(key);
    markSuppressedNativeEnd(callId).catch(() => {});
    // Report termination; requesting an end transaction would emit a user action.
    RNCallKeep.reportEndCallWithUUID(callId, 2);
    handledEnds.add(key);
    clearPendingAnsweredCall(callId).catch(() => {});
    forgetIncomingCall(callId).catch(() => {});
    answeredCalls.delete(key);
      setTimeout(() => suppressedEndEvents.delete(key), 5_000);
  } catch {
    suppressedEndEvents.delete(key);
  }
}

export function markCallActive(callId: string): void {
  if (Platform.OS !== 'ios') return;
  const key = normalizeCallId(callId);
  if (key) answeredCalls.add(key);
  if (outgoingCalls.has(key)) {
    try { require('react-native-callkeep').default.reportConnectedOutgoingCallWithUUID(callId); } catch {}
  }
}

export async function startOutgoingCallNative(info: IncomingCallInfo): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  const key = normalizeCallId(info.callId);
  if (outgoingCalls.has(key)) return true;
  if (!(await setupCallKeep())) return false;
  await rememberIncomingCall({ ...info, outgoing: true });
  outgoingCalls.add(key);
  try {
    const native = require('react-native-callkeep').default;
    native.startCall(info.callId, info.callerId, info.callerName, 'generic', false);
    native.reportConnectingOutgoingCallWithUUID(info.callId);
    return true;
  } catch {
    await forgetIncomingCall(info.callId);
    return false;
  }
}

export function setNativeCallMuted(callId: string, muted: boolean): void {
  if (Platform.OS !== 'ios') return;
  try { require('react-native-callkeep').default.setMutedCall(callId, muted); } catch {}
}

export async function setNativeCallSpeaker(callId: string, speaker: boolean): Promise<void> {
  if (Platform.OS !== 'ios') return;
  const native = require('react-native-callkeep').default;
  const routes = await native.getAudioRoutes();
  const route = routes.find((item: { type: string; name: string }) => speaker ? item.name === 'Speaker' : item.type === 'Phone');
  if (!route) throw new Error('Audio route unavailable');
  await native.setAudioRoute(callId, route.name);
}


