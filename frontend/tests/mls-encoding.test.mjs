import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { b64, unb64 } from '../src/mls/encoding.ts';

test('canonical Base64 matches Node for every one- and two-byte value', () => {
  for (let n = 0; n < 65536; n++) {
    const bytes = Buffer.from([n >> 8, n & 255]);
    const encoded = bytes.toString('base64');
    assert.deepEqual(Buffer.from(unb64(encoded)), bytes);
    assert.equal(b64(bytes), encoded);
    if (n < 256) assert.deepEqual(Buffer.from(unb64(Buffer.from([n]).toString('base64'))), Buffer.from([n]));
  }
});
test('all non-zero padding bits are rejected', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 1; i < 64; i++) {
    if (i & 15) assert.throws(() => unb64('A' + alphabet[i] + '=='), /canonical/);
    if (i & 3) assert.throws(() => unb64('AA' + alphabet[i] + '='), /canonical/);
  }
});
test('malformed padding, whitespace, URL alphabet and non-ASCII are rejected', () => {
  for (const encoded of ['A', 'AA', 'AAA', '====', 'A===', '=AAA', 'AA=A', 'AA==AAAA', 'AAAA=', 'AAA==', ' AAA', 'AAA\n', 'AA-_', 'AAąA', 'AA\u0000A', 'AA😀']) {
    assert.throws(() => unb64(encoded), /base64/);
  }
  assert.equal(unb64('').length, 0);
});
test('large vault and attachment encodings round-trip without changing input bytes', () => {
  for (const size of [3, 12287, 12288, 12289, 56000, 1048576, 10 * 1024 * 1024]) {
    const bytes = randomBytes(size); const original = Buffer.from(bytes);
    const encoded = bytes.toString('base64');
    assert.deepEqual(Buffer.from(unb64(encoded)), bytes);
    assert.equal(b64(bytes), encoded);
    assert.deepEqual(bytes, original);
  }
});
