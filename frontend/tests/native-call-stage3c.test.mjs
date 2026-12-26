import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { CallPeerNegotiator } from '../src/callPeerNegotiator.ts';
import { CallSignalQueue, CallSignalQueueOverflow } from '../src/callSignalQueue.ts';
import { handoffNativeAnswer } from '../src/nativeCallHandoff.ts';

const require = createRequire(import.meta.url);
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const candidate = { candidate: 'candidate:1 1 udp 1 1.2.3.4 1234 typ relay', sdpMid:'0' };
function peer() {
  let phase = 'stable';
  const events = [];
  const pc = {
    signalingState: 'stable', localDescription: null,
    async createOffer(opts) {events.push(['createOffer',opts]); return {type:'offer',sdp:'web-offer'};},
    async createAnswer() {events.push(['createAnswer']); return {type:'answer',sdp:'web-answer'};},
    async setLocalDescription(...args) {
      events.push(['local',...args]);
      const desc = args[0] || {type: phase === 'have-remote-offer' ? 'answer' : 'offer', sdp:'native-committed'};
      pc.localDescription = {...desc,sdp:desc.sdp+'-applied'};
      phase = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    },
    async setRemoteDescription(desc) {events.push(['remote',desc.type]); phase=desc.type==='offer'?'have-remote-offer':'stable';},
    async addIceCandidate(c) {events.push(['ice',c]);},
    restartIce(){events.push(['restart']);},
    close(){events.push(['close']); pc.signalingState='closed';}
  };
  return {pc,events};
}

test('native offer is generated+committed in one bridge operation; retry reuses exact SDP', async () => {
  const {pc,events}=peer(); const n=new CallPeerNegotiator(pc,true);
  const local=await n.local('offer');
  assert.deepEqual(local,{type:'offer',sdp:'native-committed-applied'});
  assert.deepEqual(await n.local('offer'),local);
  assert.deepEqual(events,[['local']]);
});

test('native answer and ICE are serialized after remote offer even if JS signalingState event lags', async () => {
  const {pc,events}=peer();const n=new CallPeerNegotiator(pc,true);
  const remote=n.remote({type:'offer',sdp:'remote'});
  const ice=n.ice(candidate);const answer=n.local('answer');
  await Promise.all([remote,ice,answer]);
  assert.deepEqual(await answer,{type:'answer',sdp:'native-committed-applied'});
  assert.deepEqual(events,[['remote','offer'],['ice',candidate],['local']]);
  assert.equal(n.state,'stable');
});

test('ICE restart uses native restartIce then implicit SDP; web keeps createOffer option', async () => {
  const a=peer(); const n=new CallPeerNegotiator(a.pc,true);
  await n.local('offer',true); assert.deepEqual(a.events,[['restart'],['local']]);
  const b=peer();const w=new CallPeerNegotiator(b.pc,false);
  await w.local('offer',true);assert.deepEqual(b.events,[['createOffer',{offerToReceiveAudio:true,iceRestart:true}],['local',{type:'offer',sdp:'web-offer'}]]);
});

test('wrong SDP phase, malformed candidate and wrong committed description are rejected', async () => {
  const a=peer();const n=new CallPeerNegotiator(a.pc,true);
  await assert.rejects(n.local('answer'),/state/);
  await assert.rejects(n.ice({candidate:''}),/candidate/);
  await assert.rejects(n.remote({type:'answer',sdp:'answer'}),/state/);
  a.pc.setLocalDescription=async()=>{a.pc.localDescription={type:'answer',sdp:'wrong'};};
  await assert.rejects(n.local('offer'),/expected local SDP/);
});

test('closing a peer cancels queued operations even when native callback completes late', async () => {
  const a=peer();const n=new CallPeerNegotiator(a.pc,true);
  let release;
  a.pc.setLocalDescription=()=>new Promise(resolve=>{release=resolve;});
  const first=n.local('offer'); const next=n.ice(candidate);
  await Promise.resolve();n.close();release();
  await assert.rejects(first,/closed/);await assert.rejects(next,/closed/);
  assert.deepEqual(a.events,[['close']]);
});

test('signal queue deduplicates inflight messages and retries unsuccessful handling', async () => {
  const q=new CallSignalQueue();let calls=0;
  const first=q.enqueue('id',async()=>{calls++;return false;});
  const second=q.enqueue('id',async()=>{calls++;});
  assert.equal(first,second);await first;await q.enqueue('id',async()=>{calls++;});
  await q.enqueue('id',async()=>{calls++;});
  assert.equal(calls,2);
});

test('bounded lane rejects overload, and close prevents queued handlers', async () => {
  const q=new CallSignalQueue();let release;let invoked=0;
  const promises=[q.enqueue('first',()=>new Promise(resolve=>{release=resolve;}))];
  for(let i=1;i<256;i++)promises.push(q.enqueue(String(i),async()=>{invoked++;}));
  await assert.rejects(q.enqueue('overflow',async()=>{}),CallSignalQueueOverflow);
  await Promise.resolve();q.close();release();await Promise.all(promises);
  assert.equal(invoked,0);
});

test('native action replacement during status lookup cannot start media', async () => {
  const id='1c3d7117-e992-43f3-a983-f05c3ef6bab0';
  const result=await handoffNativeAnswer(id,'callee',{
    status:async()=>({id,caller_id:'caller',member_ids:['caller','callee'],direction:'incoming',conversation_id:'conv',status:'ringing'}),
    isCurrent:()=>true,isTerminal:async()=>false,isActionCurrent:async()=>false,
    start:async()=>assert.fail('stale answer started'),
  });
  assert.equal(result,'discarded');
});

test('native journal patch hooks CallKit before emit, preserves end precedence and exact ACK', () => {
  const {patchCallKeepIos}=require('../scripts/patch-callkeep-ios.js');
  const fixture = [
    '@implementation RNCallKeep','RCT_EXPORT_MODULE()',
    'BOOL isSetted = [myAudioSession setPreferredInput:(AVAudioSessionPortDescription *)port error:&err];',
    '    BOOL isCategoryActivated = [myAudioSession setActive:YES error:&err];\n    if (!isCategoryActivated)\n    {\n        NSLog(@"[RNCallKeep][getAudioInputs] setActive failed");\n        [NSException raise:@"setActive failed" format:@"error: %@", err];\n    }',
    '- (void)configureAudioSession\n{\n    [audioSession setActive:TRUE error:nil];\n}\n',
    '    NSMutableArray *_delayedEvents;',
    '- (void)provider:(CXProvider *)provider performEndCallAction:(CXEndCallAction *)action\n{',
    '[self sendEventWithNameWrapper:RNCallKeepPerformEndCallAction body:@{ @"callUUID": [action.callUUID.UUIDString lowercaseString] }];',
    '[self sendEventWithNameWrapper:RNCallKeepPerformAnswerCallAction body:@{ @"callUUID": [action.callUUID.UUIDString lowercaseString] }];',
    '[RNCallKeep endCallWithUUID: uuidString reason:reason];',
  ].join('\n');
  const patched=patchCallKeepIos(fixture);
  assert.equal(patched,patchCallKeepIos(patched));
  assert.match(patched,/GhostelRecordAction\(action.callUUID, action.UUID, @"answer"\)[\s\S]*?\[action fail\][\s\S]*?RNCallKeepPerformAnswerCallAction/);
  assert.match(patched,/GhostelRecordAction\(action.callUUID, action.UUID, @"end"\)[\s\S]*?RNCallKeepPerformEndCallAction/);
  assert.match(patched,/NSDataWritingAtomic \| NSDataWritingFileProtectionCompleteUntilFirstUserAuthentication/);
  assert.match(patched,/old\[@"event_id"\] isEqual:eventID/);
  assert.match(patched,/\[old\[@"action"\] isEqual:@"end"\] && \[kind isEqual:@"answer"\]/);
  assert.throws(()=>patchCallKeepIos(fixture.replace('[RNCallKeep endCallWithUUID: uuidString reason:reason];','changed')),/journal anchor/);
});

test('engine cannot bypass native negotiation lane and terminal events skip signal queue', () => {
  const engine=read('src/useCallEngine.ts');
  assert.doesNotMatch(engine,/\bpc\.(createOffer|createAnswer|setLocalDescription|setRemoteDescription|addIceCandidate)\(/);
  assert.match(engine,/new CallPeerNegotiator\(pc, Platform.OS !== 'web'\)/);
  assert.match(engine,/if \(terminal\) return handleSignal\(msg\)/);
  assert.match(engine,/await negotiator\.local\('offer', true\)/);
  assert.match(read('src/callkeep.ts'),/await drainNativeEnds\(journal\)[\s\S]*?await drainNativeAnswers\(journal\)/);
  assert.match(read('src/IncomingCallProvider.tsx'),/await answerIncomingCallNative\(call.id\);\n      return;/);
});

import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
const callId='1c3d7117-e992-43f3-a983-f05c3ef6bab0';
const answerEvent={call_id:callId,event_id:'53ea9df8-019a-42af-bffd-e9911b7c1313',action:'answer',created_at:Date.now()/1000};
const endEvent={...answerEvent,event_id:'9c09051a-95af-4bbd-8507-49b87ac0ffe9',action:'end'};
function nativeJournalHarness(initial) {
  let records=[...initial]; const storage=new Map(), seen=[];
  const native={
    async ghostelPeekActions(){return [...records];},
    async ghostelAckAction(id){seen.push(['ack',id]);records=records.filter(e=>e.event_id!==id);return true;}
  };
  const ctx=vm.createContext({
    AsyncStorage:{async getItem(k){return storage.get(k)??null;},async setItem(k,v){storage.set(k,v);},async removeItem(k){storage.delete(k);},async getAllKeys(){return [...storage.keys()];}},
    Platform:{OS:'ios'},AppState:{currentState:'background'},console,setTimeout(){},clearTimeout(){},
    getCachedTerminatedCallStatus:async()=>null,clearActiveCallState:async()=>{},cacheTerminatedCallId:async()=>{},logCallEvent(){},
    require(name){return name==='react-native'?{NativeModules:{RNCallKeep:native}}:{clearPendingIncomingCall:async()=>{}};},
    activateWebRtcAudioSession(){},deactivateWebRtcAudioSession(){},
  });
  const js=stripTypeScriptTypes(read('src/callkeep.ts'),{mode:'strip'})
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];\s*/gm,'').replace(/^export /gm,'');
  vm.runInContext(js+'\nglobalThis.h={bindCallKeepBridge,flushPendingNativeActions,enqueueNativeAction,replayCallKeepEvent};',ctx);
  return {...ctx.h,storage,seen,replace(next){records=[...next];},records:()=>records};
}

test('pre-JS answer survives absent auth and temporary failure, ACK only follows successful handoff', async()=>{
  const h=nativeJournalHarness([answerEvent]);
  await h.flushPendingNativeActions();
  assert.equal(h.records().length,1);assert.equal(h.seen.length,0);
  // Delayed RN event must not refresh age or make an extra JS intent.
  await h.replayCallKeepEvent({name:'RNCallKeepPerformAnswerCallAction',data:{callUUID:callId,ghostelJournaled:true}},true);
  assert.equal(h.storage.size,0);
  const unbind=h.bindCallKeepBridge({startAnswer:async()=> 'retry',endCall:async()=>assert.fail()});
  await h.enqueueNativeAction(async()=>{});assert.equal(h.records().length,1);assert.equal(h.seen.length,0);
  unbind();
  h.bindCallKeepBridge({startAnswer:async(id,guard)=>{assert.equal(id,callId);assert.equal(await guard(),true);h.seen.push(['start',id]);return 'started';},endCall:async()=>assert.fail()});
  await h.enqueueNativeAction(async()=>{});
  assert.deepEqual(h.seen,[['start',callId],['ack',answerEvent.event_id]]);assert.equal(h.records().length,0);
});

test('native end replacing answer during lookup wins and stale ACK cannot delete end',async()=>{
  const h=nativeJournalHarness([answerEvent]);
  h.bindCallKeepBridge({startAnswer:async(id,guard)=>{
    h.replace([endEvent]);assert.equal(await guard(),false);return 'discarded';
  },endCall:async id=>{h.seen.push(['end',id]);return 'started';}});
  await h.enqueueNativeAction(async()=>{});
  assert.deepEqual(h.records(),[endEvent]);
  await h.enqueueNativeAction(h.flushPendingNativeActions);
  assert.deepEqual(h.seen,[['ack',answerEvent.event_id],['ack',endEvent.event_id],['end',callId]]);
  assert.equal(h.records().length,0);
});
