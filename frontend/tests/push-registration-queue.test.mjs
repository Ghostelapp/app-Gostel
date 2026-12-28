import test from 'node:test';
import assert from 'node:assert/strict';
import { createPushRegistrationRunner } from '../src/pushRegistrationQueue.ts';

test('late PushKit readiness queues a retry behind an in-flight registration', async () => {
  let release, calls = 0;
  const firstWait = new Promise(resolve => { release = resolve; });
  const runner = createPushRegistrationRunner(async () => { if (++calls === 1) await firstWait; });
  const first = runner.request();
  await runner.request();
  await runner.request();
  assert.equal(calls, 1);
  release(); await first;
  assert.equal(calls, 2);
});
test('an initial provider failure still allows the queued transport registration', async () => {
  let fail, calls = 0;
  const firstWait = new Promise((_, reject) => { fail = reject; });
  const runner = createPushRegistrationRunner(async () => { if (++calls === 1) await firstWait; });
  const first = runner.request(); await runner.request(); fail(Error('synthetic provider timeout'));
  await first; assert.equal(calls, 2);
});
test('logout cancels queued work and prevents registration for a closed account', async () => {
  let release, calls = 0;
  const firstWait = new Promise(resolve => { release = resolve; });
  const runner = createPushRegistrationRunner(async () => { calls++; await firstWait; });
  const first = runner.request(); await runner.request(); runner.close(); release(); await first;
  await runner.request(); assert.equal(calls, 1);
});
test('a later token refresh runs after the previous registration finishes', async () => {
  let calls = 0; const runner = createPushRegistrationRunner(async () => { calls++; });
  await runner.request(); await runner.request(); assert.equal(calls, 2);
});
