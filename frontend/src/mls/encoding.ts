const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const values = new Int16Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) values[alphabet.charCodeAt(i)] = i;

export function b64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += alphabet[(n >>> 18) & 63] + alphabet[(n >>> 12) & 63] + (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : '=') + (i + 2 < bytes.length ? alphabet[n & 63] : '=');
  }
  return out;
}
export function unb64(value: string): Uint8Array {
  if (value.length % 4 !== 0) throw new Error('Invalid base64');
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const end = value.length - padding;
  const out = new Uint8Array(value.length / 4 * 3 - padding);
  let offset = 0;
  for (let i = 0; i < value.length; i += 4) {
    const a = values[value.charCodeAt(i)] ?? -1;
    const b = values[value.charCodeAt(i + 1)] ?? -1;
    const c = i + 2 < end ? (values[value.charCodeAt(i + 2)] ?? -1) : 0;
    const d = i + 3 < end ? (values[value.charCodeAt(i + 3)] ?? -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('Invalid base64');
    // Canonical padding bits must be zero. This is equivalent to re-encoding
    // and comparing the whole input, without another large allocation.
    if (i + 4 === value.length && ((padding === 2 && (b & 15) !== 0) || (padding === 1 && (c & 3) !== 0))) throw new Error('Non-canonical base64');
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[offset++] = (n >>> 16) & 255;
    if (offset < out.length) out[offset++] = (n >>> 8) & 255;
    if (offset < out.length) out[offset++] = n & 255;
  }
  return out;
}
export function utf8(value: string): Uint8Array { return Uint8Array.from(unescape(encodeURIComponent(value)), c => c.charCodeAt(0)); }
export function text(value: Uint8Array): string { return decodeURIComponent(escape(Array.from(value, c => String.fromCharCode(c)).join(''))); }
