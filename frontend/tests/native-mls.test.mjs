import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNativeTransport, selectMLSMode } from '../src/mls/nativeTransport.ts';
import { installMLSTransport, setMLSTransport, invokeMLS } from '../src/mls/runtime.ts';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { nativeMLSConfig } = require('../config/native-mls.cjs');
const { stageModule } = require('../../scripts/stage-native-mls-module.cjs');
const staging = { extra: { appVariant: 'staging' }, ios: { bundleIdentifier: 'app.ghostel.staging' }, android: { package: 'app.ghostel.staging' } };
const env = { APP_VARIANT: 'staging', EXPO_PUBLIC_APP_VARIANT: 'staging', EXPO_PUBLIC_GHOSTEL_NATIVE_MLS: '1' };

test('native mode requires explicit staging metadata and correct platform', () => {
  const extra = { appVariant: 'staging', nativeMLS: true, nativeMLSPlatform: 'ios' };
  assert.equal(selectMLSMode(false, undefined, 'ios'), 'wasm');
  assert.equal(selectMLSMode(true, extra, 'ios'), 'native');
  for (const [enabled, meta, platform] of [
    [false, extra, 'ios'], [true, undefined, 'ios'], [true, {...extra, appVariant: 'production'}, 'ios'],
    [true, extra, 'android'], [true, extra, 'web'],
  ]) assert.equal(selectMLSMode(enabled, meta, platform), 'blocked');
});

test('native requests serialize and ABI is checked once', async () => {
  const events = [];
  const native = createNativeTransport({
    async abiVersion() { events.push('abi'); return 1; },
    async invoke(input) { events.push('start ' + input); await new Promise(r => setTimeout(r, 5)); events.push('end ' + input); return input; }
  });
  assert.deepEqual(await Promise.all([native.invoke('a'), native.invoke('b')]), ['a', 'b']);
  assert.deepEqual(events, ['abi', 'start a', 'end a', 'start b', 'end b']);
  native.close();
  await assert.rejects(native.invoke('c'), /unavailable/);
});

test('missing or incompatible ABI never executes native commands', async () => {
  let calls = 0;
  const native = createNativeTransport({ async abiVersion() { return 2; }, async invoke() { calls++; return ''; } });
  await assert.rejects(native.invoke('synthetic'), /unavailable/);
  await assert.rejects(native.invoke('again'), /unavailable/);
  await assert.rejects(createNativeTransport(null).invoke('synthetic'), /unavailable/);
  assert.equal(calls, 0);
});

test('timeout poisons queue; late response is discarded', async () => {
  let calls = 0, release;
  const native = createNativeTransport({
    async abiVersion() { return 1; },
    async invoke() { calls++; return new Promise(r => { release = r; }); }
  }, 15);
  const a = native.invoke('first');
  const b = native.invoke('second');
  await Promise.all([assert.rejects(a, /unavailable/), assert.rejects(b, /unavailable/)]);
  release('late');
  await assert.rejects(native.invoke('third'), /unavailable/);
  assert.equal(calls, 1);
});

test('close rejects active and queued requests, hides native exception', async () => {
  let started;
  const running = new Promise(r => { started = r; });
  const native = createNativeTransport({
    async abiVersion() { return 1; },
    async invoke() { started(); return new Promise(() => {}); }
  });
  const a = native.invoke('first'), b = native.invoke('second');
  await running;
  native.close();
  await Promise.all([assert.rejects(a, /unavailable/), assert.rejects(b, /unavailable/)]);
  const secret = createNativeTransport({ async abiVersion() { return 1; }, async invoke() { throw new Error('synthetic sensitive payload'); } });
  await assert.rejects(secret.invoke('input'), e => /unavailable/.test(e.message) && !e.message.includes('sensitive'));
});

test('bounded queue prevents unlimited secret-bearing request retention', async () => {
  const native = createNativeTransport({ async abiVersion() { return 1; }, async invoke() { return new Promise(() => {}); } });
  const queued = Array.from({length: 16}, (_, i) => assert.rejects(native.invoke(String(i)), /unavailable/));
  await assert.rejects(native.invoke('overflow'), /queue is full/);
  native.close();
  await Promise.all(queued);
});

test('transport install cleanup never removes a newer transport; response validated', async () => {
  const cleanup = installMLSTransport(async () => '{"state":"a","output":null}');
  const cleanup2 = installMLSTransport(async () => '{"state":"b","output":null}');
  cleanup();
  assert.equal((await invokeMLS({})).state, 'b');
  cleanup2();
  await assert.rejects(invokeMLS({}), /not ready/);
  for (const reply of ['null', '[]', 'not json', '{"state":"x"}', '{"state":"","output":null}', '{"state":"x","output":null,"error":false}']) {
    setMLSTransport(async () => reply);
    await assert.rejects(invokeMLS({}), /Invalid MLS runtime response/);
  }
  setMLSTransport(async () => '{"error":"invalid input"}');
  await assert.rejects(invokeMLS({}), /invalid input/);
  setMLSTransport(null);
});

test('staging module assembly is platform-specific and production config rejects it', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostel-native-test-'));
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}));
  const dest = path.join(tmp, 'module');
  assert.equal(nativeMLSConfig(staging, {}, dest), staging);
  assert.throws(() => nativeMLSConfig(staging, env, dest));
  const fixture = path.join(tmp, 'jniLibs', 'arm64-v8a');
  fs.mkdirSync(fixture, {recursive:true});
  // Placeholder for testing the file layout only; never treated as a compiled library.
  fs.writeFileSync(path.join(fixture, 'libghostel_mls_jni.so'), 'fake test artifact');
  assert.deepEqual(stageModule('android', path.dirname(fixture), dest), {platform:'android', abis:['arm64-v8a']});
  assert.equal(nativeMLSConfig(staging, env, dest).extra.nativeMLSPlatform, 'android');
  assert.throws(() => nativeMLSConfig(staging, {}, dest), /staging-only/);
  assert.throws(() => nativeMLSConfig({...staging, android:{package:'app.ghostel'}}, env, dest), /staging-only/);
  assert.throws(() => stageModule('android', path.dirname(fixture), dest), /exists/);
  assert.ok(fs.existsSync(path.join(dest,'android/src/main/java/app/ghostel/mls/NativeMls.kt')));
  const ios = path.join(tmp, 'GhostelMLSNative.xcframework');
  fs.mkdirSync(ios);
  fs.writeFileSync(path.join(ios,'Info.plist'), 'fake layout only');
  const iosDest = path.join(tmp, 'ios-module');
  stageModule('ios', ios, iosDest);
  assert.equal(nativeMLSConfig(staging, env, iosDest).extra.nativeMLSPlatform, 'ios');
  assert.ok(fs.existsSync(path.join(iosDest,'ios/GhostelMLSBridge.swift')));
});
