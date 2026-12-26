// Functional compatibility of the shipped WASM and the compiled native C ABI.
// Uses synthetic local identities only; no server or production credentials.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const root = path.resolve(__dirname, '..');
function native(t) {
  const executable = process.env.GHOSTEL_MLS_INTEROP_BIN || path.join(root, 'crypto/ghostel-mls-native/target/release/examples/interop');
  assert.ok(fs.existsSync(executable), 'First run: node scripts/build-native-mls.cjs host');
  const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = [];
  const lines = readline.createInterface({ input: child.stdout });
  const fail = () => { for (const job of pending.splice(0)) job.reject(Error('Native interop process stopped')); };
  child.on('error', fail); child.on('exit', fail);
  lines.on('line', line => {
    const job = pending.shift();
    if (!job) return;
    try { job.resolve(JSON.parse(line)); } catch { job.reject(Error('Invalid native JSON')); }
  });
  t.after(() => { child.stdin.end(); child.kill(); lines.close(); });
  return input => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    child.stdin.write(JSON.stringify(input) + '\n', error => { if (error) fail(); });
  });
}
function wasm() {
  const generated = fs.readFileSync(path.join(root, 'frontend/src/mls/runtime.generated.ts'), 'utf8');
  const script = JSON.parse(generated.slice(generated.indexOf(' = ') + 3).trim().replace(/;$/, ''));
  let response;
  const context = { TextEncoder, TextDecoder, Uint8Array, WebAssembly, crypto: crypto.webcrypto, atob, setTimeout, clearTimeout, postMessage: value => { response = value; } };
  vm.createContext(context); vm.runInContext(script, context);
  assert.equal(response.ready, true);
  return async input => {
    context.handleMLS({ id: 1, input: JSON.stringify(input) });
    return JSON.parse(response.result);
  };
}
function device(name, engine) {
  return { device: { user_id: name, device_id: 'synthetic-phone' }, master: crypto.randomBytes(32).toString('base64'), state: null, engine };
}
async function command(user, command) {
  const response = await user.engine({ device: user.device, master: user.master, state: user.state, command });
  assert.equal(response.error, undefined, 'MLS command succeeds');
  assert.equal(typeof response.state, 'string');
  user.state = response.state;
  return response.output;
}
test('WASM/native preserve identity, welcome, messages, commits and restart state in both directions', { timeout: 90000 }, async t => {
  const compiled = native(t), browser = wasm();
  const alice = device('interop-alice', browser), bob = device('interop-bob', compiled);
  const aliceIdentity = await command(alice, { op: 'identity' });
  const bobIdentity = await command(bob, { op: 'identity' });
  alice.engine = compiled; bob.engine = browser;
  assert.deepEqual(await command(alice, { op: 'identity' }), aliceIdentity);
  assert.deepEqual(await command(bob, { op: 'identity' }), bobIdentity);
  await command(alice, { op: 'verify', peer: bobIdentity });
  await command(bob, { op: 'verify', peer: aliceIdentity });
  const roster = [alice.device, bob.device], conversation = 'synthetic-interop-group';
  const keyPackage = await command(bob, { op: 'key_package' });
  await command(alice, { op: 'create', conversation });
  const added = await command(alice, { op: 'add', conversation, packages: [keyPackage], roster });
  await command(alice, { op: 'accept', conversation, roster });
  await command(bob, { op: 'join', conversation, welcome: added.welcome, roster });
  const exchange = async (sender, receiver, body) => {
    const message = await command(sender, { op: 'encrypt', conversation, body, roster });
    const received = await command(receiver, { op: 'receive', conversation, message, roster });
    assert.equal(received.kind, 'application'); assert.equal(received.body, body);
  };
  // Stay within the existing 64 KiB plaintext limit; wire JSON exceeds the
  // former WebView chunk size and includes multibyte UTF-8 characters.
  await exchange(alice, bob, 'Zażółć gęślą jaźń 👻 日本語 '.repeat(1400));
  await exchange(bob, alice, 'Reply from WASM to native');
  // Swap runtimes again while retaining the exact sealed snapshots and keys.
  alice.engine = browser; bob.engine = native(t);
  const update = await command(alice, { op: 'update', conversation });
  await command(alice, { op: 'accept', conversation, roster });
  assert.equal((await command(bob, { op: 'receive', conversation, message: update.message, roster })).kind, 'commit');
  await exchange(bob, alice, 'Native restart after WASM commit');
  await exchange(alice, bob, 'WASM reply after runtime migration');
  assert.deepEqual(await command(alice, { op: 'identity' }), aliceIdentity);
  assert.deepEqual(await command(bob, { op: 'identity' }), bobIdentity);
});
