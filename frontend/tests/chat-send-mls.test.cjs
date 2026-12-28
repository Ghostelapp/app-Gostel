const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../app/chat/[id].tsx'),'utf8');
const file=ts.createSourceFile('chat.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let initializer;
function find(node){if(ts.isVariableDeclaration(node)&&node.name.getText(file)==='sendMessage')initializer=node.initializer;ts.forEachChild(node,find);}
find(file);assert.ok(initializer);
const code=ts.transpileModule('exports.send = '+initializer.getText(file),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
function fixture(overrides={}){
 const calls={vaultPrechecks:0,mls:0,legacyWrites:0,errors:[],sending:[],messages:[]};
 const scope={exports:{},id:'synthetic-room',user:{id:'alice'},conv:{id:'synthetic-room',e2ee_protocol:'mls-v1'},
  setSending:x=>calls.sending.push(x),isConversationE2EEReady:()=>true,legacyHistoryOnly:()=>true,
  assertMLSProtocol:async()=>{calls.vaultPrechecks++;},ensureTrustedEncryption:async()=>{calls.vaultPrechecks++;return true;},
  sendMLS:async(user,room,payload)=>{calls.mls++;assert.equal(user,'alice');assert.equal(room,'synthetic-room');return {id:'synthetic-message',...payload};},
  setMessages:fn=>{calls.messages=fn(calls.messages);},scrollToLatest:()=>{},t:x=>x,
  api:{post:async()=>{calls.legacyWrites++;throw Error('Legacy send must remain blocked');}},
  Alert:{alert:(_,message)=>calls.errors.push(message)},formatApiErrorDetail:e=>e.message,...overrides};
 vm.runInNewContext(code,scope);return {send:scope.exports.send,calls};
}
test('MLS send uses the guarded MLS client without repeated vault prechecks',async()=>{
 const {send,calls}=fixture();assert.equal(await send('synthetic text'),true);
 assert.equal(calls.mls,1);assert.equal(calls.vaultPrechecks,0);assert.equal(calls.legacyWrites,0);
 assert.equal(calls.messages[0].content,'synthetic text');assert.deepEqual(calls.sending,[true,false]);
});
test('MLS client approval rejection remains an error with no legacy fallback',async()=>{
 const {send,calls}=fixture({sendMLS:async()=>{throw Error('Verify the MLS device roster first');}});
 assert.equal(await send('blocked'),false);assert.equal(calls.legacyWrites,0);assert.equal(calls.messages.length,0);
 assert.deepEqual(calls.errors,['Verify the MLS device roster first']);assert.deepEqual(calls.sending,[true,false]);
});
test('unmigrated room cannot send through a strict client',async()=>{
 const {send,calls}=fixture({conv:{id:'synthetic-room',e2ee_protocol:'nacl-box-v1'}});
 assert.equal(await send('blocked'),false);assert.equal(calls.mls,0);assert.equal(calls.legacyWrites,0);
 assert.deepEqual(calls.errors,['chat.mls_required_for_messages']);
});
test('one-time MLS payload remains blocked before any message is published',async()=>{
 const {send,calls}=fixture();assert.equal(await send('blocked','image','synthetic-file',undefined,undefined,5),false);
 assert.equal(calls.mls,0);assert.equal(calls.legacyWrites,0);
});
