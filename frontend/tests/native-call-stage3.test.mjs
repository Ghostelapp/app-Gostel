import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { normalizeCallControlAction } from '../src/callControlAction.ts';

const source = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('only recognized control states can affect media', () => {
  for (const [raw, normalized] of [['call:accepted','accepted'], ['ANSWERED','accepted'], ['call:ended','ended'], ['rejected','declined'], ['canceled','cancelled'], ['timed_out','timed_out']]) {
    assert.equal(normalizeCallControlAction(raw), normalized);
  }
  for (const raw of [null, '', 'call_control', 'ringing', 'reconnecting', 'unknown']) assert.equal(normalizeCallControlAction(raw), null);
});

function controlHarness(pendingId, accepted = false) {
  const events = [];
  const modules = {
    './incomingCallStore': {
      async getPendingIncomingCall() { return pendingId ? {id:pendingId} : null; },
      async wasCallLocallyAccepted() { return accepted; },
      async clearPendingIncomingCall(id) { events.push(['clear-pending',id]); },
      emitCallControlEvent(data) { events.push(['event',data.call_id,data.action]); },
    },
    './callState': {
      async cacheTerminatedCallId(id, action) { events.push(['terminal',id,action]); },
      async clearActiveCallState(id) { events.push(['clear-active',id]); },
    },
    './androidCallNotification': {
      async cancelFullScreenIncomingCallNotification(id) { events.push(['cancel',id]); },
      async stopActiveCallService(id) { events.push(['stop-service',id]); },
    },
    './callkeep': { endIncomingCallNative(id) { events.push(['end-native',id]); } },
    './sounds': { async stopRingtone() { events.push(['ringtone']); } },
  };
  const code = stripTypeScriptTypes(source('src/fcmBackground.ts'), {mode:'strip'})
    .replace(/^import .*?;\s*$/gm, '')
    .replace(/^export /gm, '');
  const context = vm.createContext({ require: name => { if (!(name in modules)) throw Error(name); return modules[name]; }, normalizeCallControlAction, console, AppState:{}, Platform:{OS:'android'} });
  vm.runInContext(code + '\nglobalThis.handle = _handleCallControlPayload;', context);
  return {events, handle: context.handle};
}

test('accepted push cancels only alert and never terminates the call', async () => {
  const h = controlHarness('A', true);
  await h.handle({call_id:'A', call_control_action:'accepted'});
  assert.deepEqual(h.events,[['clear-pending','A'],['event','A','accepted'],['cancel','A']]);
});

test('headless acceptance on other device is not fabricated as ENDED', async () => {
  const h = controlHarness('A', false);
  await h.handle({call_id:'A', call_control_action:'accepted'});
  assert.deepEqual(h.events,[['clear-pending','A'],['event','A','accepted'],['cancel','A'],['ringtone']]);
});

test('old terminal push is scoped to its call and does not silence unrelated ringtone', async () => {
  const h = controlHarness('B');
  await h.handle({call_id:'A',type:'call:ended'});
  assert.deepEqual(h.events,[['terminal','A','ended'],['clear-pending','A'],['event','A','ended'],['cancel','A'],['stop-service','A'],['end-native','A'],['clear-active','A']]);
});

test('unknown controls and missing IDs are no-ops', async () => {
  const h = controlHarness('A');
  await h.handle({call_id:'A',type:'call_control',status:'unknown'});
  await h.handle({type:'call:ended'});
  assert.deepEqual(h.events,[]);
});

test('native service wiring waits for promotion and scopes FCM teardown', () => {
  const dir='android/app/src/main/java/app/ghostel/';
  const service=source(dir+'GhostelActiveCallService.kt');
  const fcm=source(dir+'GhostelFirebaseMessagingService.kt');
  const bridge=source(dir+'GhostelCallNotificationModule.kt');
  assert.match(service,/startForeground\([\s\S]*?lifecycle\.promoted\(ticket\)[\s\S]*?resolveWaiters\(true\)/);
  assert.match(service,/EXTRA_GENERATION/);
  assert.match(service,/lifecycle\.forCall\(callId\)/);
  assert.doesNotMatch(fcm,/stopService\(/);
  assert.match(fcm,/GhostelActiveCallService\.applyControl\(this, callId, action\)/);
  assert.match(bridge,/startForCall\(reactContext, callId, peerName\) \{ ok ->\s*promise\.resolve\(ok\)/);
});

test('lock flags expire and generic pushes cannot overwrite a pending action', () => {
  const activity=source('android/app/src/main/java/app/ghostel/MainActivity.kt');
  assert.match(activity,/windowHandler\.postDelayed\(expireWindow, INCOMING_CALL_WINDOW_MS\)/);
  assert.match(activity,/setShowWhenLocked\(false\)/);
  assert.match(activity,/setTurnScreenOn\(false\)/);
  assert.match(activity,/window\.clearFlags/);
  assert.match(activity,/GhostelNativeActionJournal.offer\(this, intent\)/);
  assert.match(activity,/SystemClock\.elapsedRealtime\(\) < pendingIntentExpiresAtMs/);
});
