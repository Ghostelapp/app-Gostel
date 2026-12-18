import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';

const activeKey = 'ghostel_active_call_state_v1';
const first = '1c3d7117-e992-43f3-a983-f05c3ef6bab0';
const second = '53ea9df8-019a-42af-bffd-e9911b7c1313';
const makeState = id => ({activeCallId:id, callStatus:'CONNECTING', callerId:'caller', conversationId:'conversation', mode:'audio'});

function harness() {
  const values = new Map();
  const storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
    async removeItem(key) { values.delete(key); },
  };
  const ctx = vm.createContext({AsyncStorage:storage,console:{log(){}}});
  const source = fs.readFileSync(new URL('../src/callState.ts',import.meta.url),'utf8');
  const js = stripTypeScriptTypes(source)
    .replace(/^import .*?;\s*$/gm,'').replace(/^export /gm,'');
  vm.runInContext(js+'\nglobalThis.stateAPI={saveActiveCallState,getActiveCallState,clearActiveCallState,cacheTerminatedCallId,getCachedTerminatedCallStatus};',ctx);
  return {...ctx.stateAPI,values,storage};
}

test('late cleanup of old call cannot delete a concurrently persisted replacement', async () => {
  const h=harness();
  await h.saveActiveCallState(makeState(first));
  await Promise.all([h.clearActiveCallState(first),h.saveActiveCallState(makeState(second))]);
  assert.equal((await h.getActiveCallState())?.activeCallId,second);
});

test('expired-state read cannot remove a concurrently persisted new call', async () => {
  const h=harness();
  h.values.set(activeKey,JSON.stringify({...makeState(first),callStatus:'INCOMING_RINGING',lastSyncedAt:Date.now()-180_000}));
  await Promise.all([h.getActiveCallState(),h.saveActiveCallState(makeState(second))]);
  assert.equal((await h.getActiveCallState())?.activeCallId,second);
});

test('simultaneous terminal events retain both call IDs', async () => {
  const h=harness();
  await Promise.all([h.cacheTerminatedCallId(first,'ENDED'),h.cacheTerminatedCallId(second,'DECLINED')]);
  assert.equal(await h.getCachedTerminatedCallStatus(first),'ENDED');
  assert.equal(await h.getCachedTerminatedCallStatus(second),'DECLINED');
});

test('delayed active-state writes cannot resurrect a cached terminal call', async () => {
  const h=harness();
  await h.saveActiveCallState(makeState(first));
  await Promise.all([h.cacheTerminatedCallId(first),h.saveActiveCallState(makeState(first))]);
  assert.equal(await h.getActiveCallState(),null);
  await h.saveActiveCallState(makeState(second));
  await h.saveActiveCallState(makeState(first));
  assert.equal((await h.getActiveCallState())?.activeCallId,second);
});

test('a failed storage operation does not poison subsequent operations', async () => {
  const h=harness();
  const write=h.storage.setItem;
  h.storage.setItem=async()=>{throw new Error('disk write failed');};
  await assert.rejects(h.saveActiveCallState(makeState(first)),/disk write failed/);
  h.storage.setItem=write;
  await h.saveActiveCallState(makeState(second));
  assert.equal((await h.getActiveCallState())?.activeCallId,second);
});

test('failure pruning expired terminal entries must not erase valid entries', async () => {
  const h=harness();
  const key='ghostel_terminated_call_ids_v1';
  const original=JSON.stringify({
    [first]:{status:'ENDED',timestamp:Date.now()},
    [second]:{status:'ENDED',timestamp:Date.now()-660_000},
  });
  h.values.set(key,original);
  const write=h.storage.setItem;
  h.storage.setItem=async()=>{throw new Error('disk write failed');};
  await assert.rejects(h.getCachedTerminatedCallStatus(first),/disk write failed/);
  assert.equal(h.values.get(key),original);
  h.storage.setItem=write;
  assert.equal(await h.getCachedTerminatedCallStatus(first),'ENDED');
  assert.equal(await h.getCachedTerminatedCallStatus(second),null);
});
