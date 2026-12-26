import test from 'node:test';
import assert from 'node:assert/strict';
import { startOutgoingCall } from '../src/outgoingCallStart.ts';
const id='7aa69e26-f678-436f-a4b6-e067619950be';
const good={id,caller_id:'caller',conversation_id:'chat',status:'ringing'};
test('a lost start response aborts the same reservation before releasing the caller',async()=>{
 const paths=[];
 const post=async(path,payload)=>{paths.push(path);if(path==='/calls/start'){assert.equal(payload.call_id,id);throw new Error('timeout after commit');}return {data:{cancelled:true}};};
 await assert.rejects(startOutgoingCall(id,'chat','caller','audio',{post,isCurrent:()=>true,claim:()=>assert.fail()}),/timeout/);
 assert.deepEqual(paths,['/calls/start',`/calls/${id}/abort-start`]);
});
test('successful start claims exactly the reserved call without aborting',async()=>{
 const paths=[],claimed=[];
 const result=await startOutgoingCall(id,'chat','caller','audio',{post:async path=>{paths.push(path);return {data:good};},isCurrent:()=>true,claim:p=>{claimed.push(p);return true;}});
 assert.equal(result.id,id);assert.deepEqual(claimed,[result]);assert.deepEqual(paths,['/calls/start']);
});
test('failed local ownership cleans up and transient cleanup errors are retried',async()=>{
 let aborts=0;
 await assert.rejects(startOutgoingCall(id,'chat','caller','audio',{post:async path=>{if(path==='/calls/start')return {data:good};if(++aborts<3)throw new Error('network');return {data:{}};},isCurrent:()=>true,claim:()=>false}));
 assert.equal(aborts,3);
});
test('account change never sends cleanup under a different account',async()=>{
 const paths=[];
 await assert.rejects(startOutgoingCall(id,'chat','caller','audio',{post:async path=>{paths.push(path);return {data:good};},isCurrent:()=>false,claim:()=>assert.fail()}));
 assert.deepEqual(paths,['/calls/start']);
});
test('terminal or unrelated server call cannot enter the local engine',async()=>{
 for(const data of [{...good,id:'other'},{...good,status:'ended'}]){
  const paths=[];
  await assert.rejects(startOutgoingCall(id,'chat','caller','audio',{post:async path=>{paths.push(path);return {data};},isCurrent:()=>true,claim:()=>assert.fail()}));
  assert.equal(paths[1],`/calls/${id}/abort-start`);
 }
});
