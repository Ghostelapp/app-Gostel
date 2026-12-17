import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handoffNativeAnswer, resolveNativeAnswer, classifyNativeEnd } from '../src/nativeCallHandoff.ts';

const id = '1c3d7117-e992-43f3-a983-f05c3ef6bab0';
const account = 'callee';
const status = { id, caller_id: 'caller', member_ids: ['caller', account], direction: 'incoming', conversation_id: 'auth-conv', status: 'ringing' };
const deps = (overrides = {}) => ({ status: async () => status, isCurrent: () => true, isTerminal: async () => false, start: async () => true, ...overrides });
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('only authenticated backend metadata enters media owner, independent of navigation', async () => {
  const calls = [];
  assert.equal(await handoffNativeAnswer(id, account, deps({ start: async p => { calls.push(p); return true; } })), 'started');
  assert.deepEqual(calls, [{ id, role:'callee', caller_id:'caller', conversation_id:'auth-conv' }]);
});

test('wrong participant, outgoing, mismatched UUID, expired or unknown state never opens media', () => {
  for (const patch of [
    {member_ids: ['caller','other']}, {caller_id: account}, {direction:'outgoing'},
    {id:'other'}, {ended_at:'now'}, {status:'timeout'}, {status:'other'}, {conversation_id:''},
  ]) assert.equal(resolveNativeAnswer(id, account, {...status, ...patch}), null);
  assert.equal(resolveNativeAnswer('../wrong', account, status), null);
});

test('device ownership denial discarded; auth/network outage retryable', async () => {
  for (const code of [403,404,410,401,503]) {
    const result = await handoffNativeAnswer(id, account, deps({status: async () => { throw {response:{status:code}}; }}));
    assert.equal(result, [403,404,410].includes(code) ? 'discarded' : 'retry');
  }
});

test('auth change while lookup in flight prevents engine start', async () => {
  let current = true, started = false;
  const result = await handoffNativeAnswer(id, account, deps({
    status: async () => { current = false; return status; }, isCurrent: () => current,
    start: async () => { started = true; return true; },
  }));
  assert.equal(result,'retry');
  assert.equal(started,false);
});

test('terminal event during lookup wins and busy engine rejects handoff', async () => {
  let terminal = false;
  assert.equal(await handoffNativeAnswer(id, account, deps({
    status: async () => { terminal = true; return status; }, isTerminal: async () => terminal,
    start: async () => assert.fail('terminal call started'),
  })), 'discarded');
  assert.equal(await handoffNativeAnswer(id, account, deps({start: async () => false})), 'discarded');
});

test('native end chooses server-authorized action; stale decline cannot end answered call', () => {
  assert.equal(classifyNativeEnd(id, account, status, true),'decline');
  assert.equal(classifyNativeEnd(id, account, {...status,status:'answered',answered_at:'now'}, true),null);
  assert.equal(classifyNativeEnd(id, account, {...status,status:'answered'}, false),'end');
  assert.equal(classifyNativeEnd(id, 'caller', status, false),'cancel');
  assert.equal(classifyNativeEnd(id, 'unknown', status, false),null);
});

test('UI is read-only, all three outgoing routes dial through root, push open never accepts', () => {
  assert.doesNotMatch(read('app/call/[id].tsx'), /\bstart\(|\/accept/);
  for (const path of ['app/(tabs)/calls.tsx','app/(tabs)/contacts.tsx','app/chat/[id].tsx']) {
    assert.match(read(path), /await dial\(/);
    assert.doesNotMatch(read(path), /\/calls\/start/);
  }
  assert.doesNotMatch(read('src/push.ts'), /router\.push\([\s\S]{0,40}\/call\//);
  assert.match(read('src/useCallEngine.ts'), /if \(data\?\.accepted !== true\)[\s\S]*?saveActiveCallState/);
});

test('native Android peek is non-destructive; ACK matches unique event and is after handoff', () => {
  const journal = read('android/app/src/main/java/app/ghostel/GhostelNativeActionJournal.kt');
  assert.match(journal, /MAX_EVENTS = 16/);
  assert.match(journal, /TTL_MS = 90_000L/);
  assert.match(journal, /prefs\(context\)\.edit\(\).*?\.commit\(\)/);
  assert.match(journal, /fun peek[\s\S]*?return events\.firstOrNull\(\)/);
  assert.match(journal, /events\.removeAll \{ it\.optString\("event_id"\) == eventId \}/);
  assert.match(read('src/IncomingCallProvider.tsx'), /outcome !== 'retry' && raw\?\.event_id\) await acknowledgeNativeIncomingCall/);
});

test('CallKit stores answer and end before dispatch; no optimistic acceptance or routing', () => {
  const bridge = read('src/callkeep.ts');
  assert.match(bridge, /AsyncStorage\.setItem\(PENDING_ANSWERED_CALL_KEY[\s\S]*?await flushPendingNativeActions/);
  assert.match(bridge, /AsyncStorage\.setItem\(PENDING_END_PREFIX \+ key[\s\S]*?clearPendingAnsweredCall/);
  assert.match(bridge, /if \(result === 'retry'\) return;/);
  assert.doesNotMatch(bridge, /\/accept|router\.replace|wsSend/);
});

import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
function callKitHarness() {
  const values = new Map(), events = [];
  const AsyncStorage = {
    async setItem(k,v) { values.set(k,v); }, async getItem(k) { return values.get(k) ?? null; },
    async removeItem(k) { values.delete(k); }, async getAllKeys() { return [...values.keys()]; },
  };
  const ctx = vm.createContext({
    AsyncStorage, Platform: {OS:'ios'}, AppState: {currentState:'background'}, console,
    setTimeout() {}, clearTimeout() {},
    getCachedTerminatedCallStatus: async () => null,
    clearActiveCallState: async () => {}, cacheTerminatedCallId: async () => {},
    logCallEvent() {}, require: () => ({clearPendingIncomingCall:async () => {}}),
    activateWebRtcAudioSession() {}, deactivateWebRtcAudioSession() {},
  });
  const js = stripTypeScriptTypes(read('src/callkeep.ts'), {mode:'strip'})
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];\s*/gm, '').replace(/^export /gm,'');
  vm.runInContext(js + '\nglobalThis.h = {handleAnswerCall,handleEndCall,bindCallKeepBridge,flushPendingNativeActions,enqueueNativeAction};', ctx);
  const bind = (result = 'started') => ctx.h.bindCallKeepBridge({
    startAnswer: async id => { events.push(['answer',id]); return result; },
    endCall: async id => { events.push(['end',id]); return result; },
  });
  return { ...ctx.h, bind, values, events };
}

test('cold CallKit answer is persisted before auth and retried after binding', async () => {
  const h = callKitHarness();
  await h.handleAnswerCall(id);
  assert.equal(h.events.length,0);
  assert.ok(h.values.get('ghostel_pending_answered_call_v1'));
  const unbind = h.bind('retry');
  await h.enqueueNativeAction(async () => {});
  assert.equal(h.events.length,1);
  assert.ok(h.values.get('ghostel_pending_answered_call_v1'));
  unbind();
  h.bind();
  await h.enqueueNativeAction(async () => {});
  assert.deepEqual(h.events,[['answer',id],['answer',id]]);
  assert.equal(h.values.get('ghostel_pending_answered_call_v1'),undefined);
});

test('cold answer followed by end cancels persisted answer; authenticated replay sends only end', async () => {
  const h = callKitHarness();
  await h.handleAnswerCall(id,true);
  await h.handleEndCall(id,{defer:true});
  assert.equal(h.values.get('ghostel_pending_answered_call_v1'),undefined);
  assert.ok(h.values.get('ghostel_pending_native_end_v1:'+id));
  h.bind();
  await h.enqueueNativeAction(async () => {});
  assert.deepEqual(h.events,[['end',id]]);
  assert.equal(h.values.get('ghostel_pending_native_end_v1:'+id),undefined);
});
