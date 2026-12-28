import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import nacl from 'tweetnacl';
import { api } from './api';
import { hasMLSApproval } from './mls/client';
import { b64 as mlsBase64, unb64 as mlsBytes } from './mls/encoding';

const ALGORITHM = 'nacl-box-v1' as const;
// Release-time policy cannot be downgraded by server response metadata.
const MLS_ONLY_CLIENT = process.env.EXPO_PUBLIC_MLS_REQUIRE_FOR_MESSAGES === '1';
// SecureStore keys may contain only alphanumeric characters, ".", "-" and "_".
const IDENTITY_PREFIX = 'ghostel_e2ee_identity_v1.';
const LEGACY_IDENTITY_PREFIX = 'ghostel_e2ee_identity_v1:';
// v3 contains only explicitly confirmed keys. Never import old TOFU pins.
const TRUST_PREFIX = 'ghostel_e2ee_verified_keys_v3.';
const LEGACY_TRUST_PREFIX = 'ghostel_e2ee_trusted_keys_v1:';
const PLACEHOLDER = '[encrypted message]';
export const E2EE_UNAVAILABLE_TEXT = 'Encrypted message unavailable on this device';
export const SERVER_EVENT_TEXT = 'Server event (not end-to-end authenticated)';

type Algorithm = typeof ALGORITHM;

export type E2EEIdentity = {
  algorithm: Algorithm;
  publicKey: string;
  secretKey: string;
  createdAt: string;
};

export type E2EEUser = {
  id: string;
  e2ee_public_key?: string | null;
};

export type E2EEConversation = {
  id?: string;
  e2ee_protocol?: string;
  legacy_messages_read_only?: boolean;
  type: 'direct' | 'group';
  members: E2EEUser[];
};

export type E2EEKeyTrustStatus = {
  ready: boolean;
  trusted: boolean;
  missingMemberIds: string[];
  changedMemberIds: string[];
  fingerprints: Record<string, string>;
};

export type E2EEPayload = {
  version: 1;
  algorithm: Algorithm;
  sender_public_key: string;
  sender_user_id?: string;
  recipients: Record<string, { nonce: string; ciphertext: string }>;
};

export type E2EEAttachmentPayload = {
  version: 1 | 2;
  key?: string;
  algorithm: 'nacl-secretbox-v1';
  nonce: string;
  mime: string;
  size?: number | null;
  key_recipients: Record<string, { nonce: string; ciphertext: string }>;
};

export type E2EECallSignalPayload = {
  version: 1;
  algorithm: Algorithm;
  sender_public_key: string;
  nonce: string;
  ciphertext: string;
};

export type E2EEMessageLike = {
  sender_id: string;
  conversation_id?: string;
  legacy_unverified?: boolean;
  content: string;
  kind?: string;
  encrypted?: boolean;
  e2ee?: E2EEPayload | null;
  e2ee_attachment?: E2EEAttachmentPayload | null;
  e2ee_decrypted?: boolean;
  e2ee_version?: number | null;
};

const migratedLockedKeys = new Set<string>();
const canUseSecureStore = Platform.OS !== 'web';
const b64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function identityKey(userId: string): string {
  return `${IDENTITY_PREFIX}${userId}`;
}

function legacyIdentityKey(userId: string): string {
  return `${LEGACY_IDENTITY_PREFIX}${userId}`;
}

function trustedKeysKey(userId: string): string {
  return `${TRUST_PREFIX}${userId}`;
}

function legacyTrustedKeysKey(userId: string): string {
  return `${LEGACY_TRUST_PREFIX}${userId}`;
}

async function getStoredIdentity(userId: string): Promise<E2EEIdentity | null> {
  const key = identityKey(userId);
  let raw: string | null = null;
  if (canUseSecureStore) {
    try {
      raw = await SecureStore.getItemAsync(key);
      if (raw && Platform.OS === 'ios' && !migratedLockedKeys.has(key)) {
        await SecureStore.setItemAsync(key, raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
        migratedLockedKeys.add(key);
      }
    } catch (error) {
      throw new Error(`Secure E2EE identity storage unavailable: ${String(error)}`);
    }
  }
  if (!raw) {
    const legacyKey = legacyIdentityKey(userId);
    const currentAsync = await AsyncStorage.getItem(key);
    const legacy = currentAsync || await AsyncStorage.getItem(legacyKey);
    if (legacy && canUseSecureStore) {
      try {
        await SecureStore.setItemAsync(key, legacy, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
        await AsyncStorage.multiRemove([key, legacyKey]);
      } catch (error) {
        throw new Error(`Secure E2EE identity storage unavailable: ${String(error)}`);
      }
    }
    raw = legacy;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as E2EEIdentity;
    if (
      parsed.algorithm === ALGORITHM &&
      parsed.publicKey &&
      parsed.secretKey
    ) {
      return parsed;
    }
  } catch {
    /* regenerate below */
  }
  return null;
}

async function setStoredIdentity(userId: string, identity: E2EEIdentity): Promise<void> {
  const key = identityKey(userId);
  const raw = JSON.stringify(identity);
  if (canUseSecureStore) {
    try {
      await SecureStore.setItemAsync(key, raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
      await AsyncStorage.multiRemove([key, legacyIdentityKey(userId)]);
      return;
    } catch (error) {
      throw new Error(`Secure E2EE identity storage unavailable: ${String(error)}`);
    }
  }
  await AsyncStorage.setItem(key, raw);
}

async function getTrustedPublicKeys(userId: string): Promise<Record<string, string>> {
  const key = trustedKeysKey(userId);
  let raw: string | null = null;
  if (canUseSecureStore) {
    try {
      raw = await SecureStore.getItemAsync(key);
      if (raw && Platform.OS === 'ios' && !migratedLockedKeys.has(key)) {
        await SecureStore.setItemAsync(key, raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
        migratedLockedKeys.add(key);
      }
    } catch (error) {
      throw new Error(`Secure E2EE trust storage unavailable: ${String(error)}`);
    }
  }
  if (!raw) {
    const currentAsync = await AsyncStorage.getItem(key);
    const legacy = currentAsync; // Old automatically trusted keys require user verification.
    if (legacy && canUseSecureStore) {
      try {
        await SecureStore.setItemAsync(key, legacy, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
        await AsyncStorage.multiRemove([key, legacyTrustedKeysKey(userId)]);
      } catch (error) {
        throw new Error(`Secure E2EE trust storage unavailable: ${String(error)}`);
      }
    }
    raw = legacy;
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch {
    return {};
  }
}

async function setTrustedPublicKeys(
  userId: string,
  keys: Record<string, string>,
): Promise<void> {
  const key = trustedKeysKey(userId);
  const raw = JSON.stringify(keys);
  if (canUseSecureStore) {
    try {
      await SecureStore.setItemAsync(key, raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
      await AsyncStorage.multiRemove([key, legacyTrustedKeysKey(userId)]);
      return;
    } catch (error) {
      throw new Error(`Secure E2EE trust storage unavailable: ${String(error)}`);
    }
  }
  await AsyncStorage.setItem(key, raw);
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += b64chars[(n >> 18) & 63];
    out += b64chars[(n >> 12) & 63];
    out += i + 1 < bytes.length ? b64chars[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? b64chars[n & 63] : '=';
  }
  return out;
}

function base64ToBytes(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = b64chars.indexOf(clean[i]);
    const c2 = b64chars.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === '=' ? -1 : b64chars.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === '=' ? -1 : b64chars.indexOf(clean[i + 3]);
    if (c1 < 0 || c2 < 0) continue;
    const n = (c1 << 18) | (c2 << 12) | ((c3 < 0 ? 0 : c3) << 6) | (c4 < 0 ? 0 : c4);
    bytes.push((n >> 16) & 255);
    if (c3 >= 0) bytes.push((n >> 8) & 255);
    if (c4 >= 0) bytes.push(n & 255);
  }
  return new Uint8Array(bytes);
}

export function publicKeyFingerprint(publicKey?: string | null): string {
  const clean = (publicKey || '').trim();
  if (!clean) return '';
  const digest = nacl.hash(base64ToBytes(clean));
  const hex = Array.from(digest.slice(0, 32))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return (hex.match(/.{1,4}/g) || [hex]).join(' ');
}

function buildTrustStatus(
  conversation: E2EEConversation | null | undefined,
  currentUserId: string | null | undefined,
  trustedKeys: Record<string, string>,
): E2EEKeyTrustStatus {
  const members = conversation?.members || [];
  const missingMemberIds: string[] = [];
  const changedMemberIds: string[] = [];
  const fingerprints: Record<string, string> = {};

  if (!conversation || !currentUserId || members.length < 2) {
    return {
      ready: false,
      trusted: false,
      missingMemberIds,
      changedMemberIds,
      fingerprints,
    };
  }

  for (const member of members) {
    if (member.id === currentUserId) continue;
    const publicKey = (member.e2ee_public_key || '').trim();
    if (!publicKey) {
      missingMemberIds.push(member.id);
      continue;
    }
    fingerprints[member.id] = publicKeyFingerprint(publicKey);
    // Existing consumers use changedMemberIds for both new and changed keys.
    if (trustedKeys[member.id] !== publicKey) {
      changedMemberIds.push(member.id);
    }
  }

  const ready = missingMemberIds.length === 0;
  return {
    ready,
    trusted: ready && changedMemberIds.length === 0,
    missingMemberIds,
    changedMemberIds,
    fingerprints,
  };
}

function utf8ToBytes(value: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value);
  }
  const escaped = encodeURIComponent(value);
  const bytes: number[] = [];
  for (let i = 0; i < escaped.length; i += 1) {
    if (escaped[i] === '%') {
      bytes.push(parseInt(escaped.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(escaped.charCodeAt(i));
    }
  }
  return new Uint8Array(bytes);
}

function bytesToUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let escaped = '';
  for (const byte of bytes) {
    escaped += `%${byte.toString(16).padStart(2, '0')}`;
  }
  return decodeURIComponent(escaped);
}

export async function ensureE2EEIdentity(userId: string): Promise<E2EEIdentity> {
  const existing = await getStoredIdentity(userId);
  if (existing) return existing;

  const secretKey = await Crypto.getRandomBytesAsync(nacl.box.secretKeyLength);
  const pair = nacl.box.keyPair.fromSecretKey(secretKey);
  const identity: E2EEIdentity = {
    algorithm: ALGORITHM,
    publicKey: bytesToBase64(pair.publicKey),
    secretKey: bytesToBase64(pair.secretKey),
    createdAt: new Date().toISOString(),
  };
  await setStoredIdentity(userId, identity);
  return identity;
}

export async function registerE2EEKey(userId: string): Promise<E2EEIdentity> {
  const identity = await ensureE2EEIdentity(userId);
  await api.post('/e2ee/keys', {
    public_key: identity.publicKey,
    algorithm: identity.algorithm,
  });
  return identity;
}

export function isConversationE2EEReady(
  conversation: E2EEConversation | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (conversation?.e2ee_protocol === 'mls-v1') return true;
  if (!conversation || !currentUserId) return false;
  if ((conversation.members || []).length < 2) return false;
  return conversation.members.every(
    (member) => member.id === currentUserId || !!member.e2ee_public_key,
  );
}

export async function syncConversationKeyTrust(
  conversation: E2EEConversation | null | undefined,
  currentUserId: string | null | undefined,
): Promise<E2EEKeyTrustStatus> {
  if (conversation?.e2ee_protocol === 'mls-v1' && currentUserId && conversation.id) {
    const trusted = await hasMLSApproval(currentUserId, conversation.id);
    return { ready: trusted, trusted, fingerprints: {}, changedMemberIds: [], missingMemberIds: trusted ? [] : conversation.members.map(m => m.id) };
  }
  if (!conversation || !currentUserId) {
    return buildTrustStatus(conversation, currentUserId, {});
  }

  const trustedKeys = await getTrustedPublicKeys(currentUserId);
  return buildTrustStatus(conversation, currentUserId, trustedKeys);
}

export async function trustConversationKeys(
  conversation: E2EEConversation,
  currentUserId: string,
): Promise<E2EEKeyTrustStatus> {
  if (conversation.e2ee_protocol === 'mls-v1') throw new Error('Verify individual MLS devices on the security screen');
  const trustedKeys = await getTrustedPublicKeys(currentUserId);
  const nextTrustedKeys = { ...trustedKeys };

  for (const member of conversation.members || []) {
    if (member.id === currentUserId) continue;
    const publicKey = (member.e2ee_public_key || '').trim();
    if (publicKey) {
      nextTrustedKeys[member.id] = publicKey;
    }
  }

  await setTrustedPublicKeys(currentUserId, nextTrustedKeys);
  return buildTrustStatus(conversation, currentUserId, nextTrustedKeys);
}

// MLS is the existing authenticated delivery protocol. Never send new legacy
// chat ciphertext once the server requires MLS or this room has migrated.
export function legacyHistoryOnly(conversation: { e2ee_protocol?: string; legacy_messages_read_only?: boolean } | null | undefined): boolean {
  return MLS_ONLY_CLIENT || conversation?.legacy_messages_read_only === true || conversation?.e2ee_protocol === 'mls-v1';
}

export async function encryptTextForConversation(
  plaintext: string,
  conversation: E2EEConversation,
  currentUserId: string,
): Promise<{ content: string; encrypted: true; e2ee: E2EEPayload } | null> {
  if (legacyHistoryOnly(conversation) || !(await syncConversationKeyTrust(conversation, currentUserId)).trusted) return null;

  const identity = await ensureE2EEIdentity(currentUserId);
  await api.post('/e2ee/keys', {
    public_key: identity.publicKey,
    algorithm: identity.algorithm,
  });
  const senderSecretKey = base64ToBytes(identity.secretKey);
  const messageBytes = utf8ToBytes(plaintext);
  const recipients: E2EEPayload['recipients'] = {};

  for (const member of conversation.members) {
    const publicKey = member.id === currentUserId ? identity.publicKey : member.e2ee_public_key;
    if (!publicKey) return null;
    const nonce = await Crypto.getRandomBytesAsync(nacl.box.nonceLength);
    const ciphertext = nacl.box(
      messageBytes,
      nonce,
      base64ToBytes(publicKey),
      senderSecretKey,
    );
    recipients[member.id] = {
      nonce: bytesToBase64(nonce),
      ciphertext: bytesToBase64(ciphertext),
    };
  }

  return {
    content: PLACEHOLDER,
    encrypted: true,
    e2ee: {
      version: 1,
      algorithm: ALGORITHM,
      sender_public_key: identity.publicKey,
      recipients,
    },
  };
}

export async function encryptAttachmentForConversation(
  base64Data: string,
  mime: string,
  conversation: E2EEConversation,
  currentUserId: string,
): Promise<{ data: string; e2ee_attachment: E2EEAttachmentPayload } | null> {
  if (legacyHistoryOnly(conversation) && conversation.e2ee_protocol !== 'mls-v1') return null;
  if (!(await syncConversationKeyTrust(conversation, currentUserId)).trusted) return null;

  if (conversation.e2ee_protocol === 'mls-v1') {
    const key = await Crypto.getRandomBytesAsync(32);
    const nonce = await Crypto.getRandomBytesAsync(24);
    const bytes = mlsBytes(base64Data);
    try {
      return { data: mlsBase64(nacl.secretbox(bytes, nonce, key)), e2ee_attachment: {
        version: 2, algorithm: 'nacl-secretbox-v1', nonce: mlsBase64(nonce), key: mlsBase64(key), mime, size: bytes.length, key_recipients: {},
      } };
    } finally { key.fill(0); bytes.fill(0); }
  }

  const identity = await ensureE2EEIdentity(currentUserId);
  await api.post('/e2ee/keys', {
    public_key: identity.publicKey,
    algorithm: identity.algorithm,
  });

  const fileKey = await Crypto.getRandomBytesAsync(nacl.secretbox.keyLength);
  const fileNonce = await Crypto.getRandomBytesAsync(nacl.secretbox.nonceLength);
  const plaintextBytes = base64ToBytes(base64Data);
  const ciphertext = nacl.secretbox(plaintextBytes, fileNonce, fileKey);
  const senderSecretKey = base64ToBytes(identity.secretKey);
  const keyRecipients: E2EEAttachmentPayload['key_recipients'] = {};

  for (const member of conversation.members) {
    const publicKey = member.id === currentUserId ? identity.publicKey : member.e2ee_public_key;
    if (!publicKey) return null;
    const keyNonce = await Crypto.getRandomBytesAsync(nacl.box.nonceLength);
    const wrappedKey = nacl.box(
      fileKey,
      keyNonce,
      base64ToBytes(publicKey),
      senderSecretKey,
    );
    keyRecipients[member.id] = {
      nonce: bytesToBase64(keyNonce),
      ciphertext: bytesToBase64(wrappedKey),
    };
  }

  return {
    data: bytesToBase64(ciphertext),
    e2ee_attachment: {
      version: 1,
      algorithm: 'nacl-secretbox-v1',
      nonce: bytesToBase64(fileNonce),
      mime,
      size: plaintextBytes.length,
      key_recipients: keyRecipients,
    },
  };
}

// Enforce locally pinned identity on receive as well as on send. This does
// not authenticate first contact or replace an audited messaging protocol.
async function matchesPinnedSender(message: E2EEMessageLike, userId: string, identity: E2EEIdentity): Promise<boolean> {
  if (!message.e2ee || message.e2ee.version !== 1) return false;
  if (message.e2ee.sender_user_id && message.e2ee.sender_user_id !== message.sender_id) return false;
  const expected = message.sender_id === userId
    ? identity.publicKey
    : (await getTrustedPublicKeys(userId))[message.sender_id];
  return !!expected && expected === message.e2ee.sender_public_key;
}

export async function decryptMessageForUser<T extends E2EEMessageLike>(
  message: T,
  currentUserId: string | null | undefined,
): Promise<T> {
  // Never render server-supplied plaintext as a message, including when an
  // attacker removes the encrypted flag or changes the kind to "system".
  if (!message.e2ee) {
    return {
      ...message,
      content: message.kind === 'system' || message.sender_id === 'system'
        ? SERVER_EVENT_TEXT : E2EE_UNAVAILABLE_TEXT,
      e2ee_decrypted: false,
    };
  }
  if (!currentUserId || message.e2ee.algorithm !== ALGORITHM) {
    return { ...message, content: E2EE_UNAVAILABLE_TEXT, e2ee_decrypted: false };
  }

  const identity = await getStoredIdentity(currentUserId);
  const recipient = message.e2ee.recipients?.[currentUserId];
  if (!identity || !recipient || !(await matchesPinnedSender(message, currentUserId, identity))) {
    return { ...message, content: E2EE_UNAVAILABLE_TEXT, e2ee_decrypted: false };
  }

  try {
    const opened = nacl.box.open(
      base64ToBytes(recipient.ciphertext),
      base64ToBytes(recipient.nonce),
      base64ToBytes(message.e2ee.sender_public_key),
      base64ToBytes(identity.secretKey),
    );
    if (!opened) {
      return { ...message, content: E2EE_UNAVAILABLE_TEXT, e2ee_decrypted: false };
    }
    // v1 authenticates the ciphertext, not the message/conversation context.
    return { ...message, content: bytesToUtf8(opened), e2ee_decrypted: true, legacy_unverified: true, e2ee_version: 1 };
  } catch {
    return { ...message, content: E2EE_UNAVAILABLE_TEXT, e2ee_decrypted: false };
  }
}

export async function decryptMessagesForUser<T extends E2EEMessageLike>(
  messages: T[],
  currentUserId: string | null | undefined,
): Promise<T[]> {
  return Promise.all(messages.map((message) => decryptMessageForUser(message, currentUserId)));
}

// Legacy rows are not MLS events; never auto-decrypt them after migration.
// The requested conversation is independent of each row's server metadata.
export async function decryptConversationHistory<T extends E2EEMessageLike>(
  messages: T[], userId: string | null | undefined,
  conversation: { id: string; e2ee_protocol?: string; legacy_messages_read_only?: boolean },
  showUnverifiedArchive = false,
): Promise<T[]> {
  if (legacyHistoryOnly(conversation) && !showUnverifiedArchive) return [];
  // Never let a legacy API row claim the MLS display version, even if its
  // envelope fails to decrypt or if server-controlled metadata claims v2.
  return decryptMessagesForUser(messages.filter(m => m.conversation_id === conversation.id).map(m => ({ ...m, e2ee_version: 1, legacy_unverified: true })), userId);
}

export async function decryptAttachmentForUser(
  base64Data: string,
  payload: E2EEAttachmentPayload | null | undefined,
  message: E2EEMessageLike,
  currentUserId: string | null | undefined,
): Promise<{ data: string; mime: string } | null> {
  if (payload?.version === 2) {
    if (message.e2ee_version !== 2 || message.e2ee_decrypted !== true || !payload.key || payload.algorithm !== 'nacl-secretbox-v1') return null;
    try {
      const key = mlsBytes(payload.key);
      try {
        const opened = nacl.secretbox.open(mlsBytes(base64Data), mlsBytes(payload.nonce), key);
        return opened ? { data: mlsBase64(opened), mime: payload.mime } : null;
      } finally { key.fill(0); }
    } catch { return null; }
  }
  if (!payload || payload.version !== 1) return null;
  if (
    !currentUserId ||
    payload.algorithm !== 'nacl-secretbox-v1' ||
    !message.e2ee ||
    message.e2ee.algorithm !== ALGORITHM
  ) {
    return null;
  }

  const identity = await getStoredIdentity(currentUserId);
  const wrappedKey = payload.key_recipients?.[currentUserId];
  if (!identity || !wrappedKey || !(await matchesPinnedSender(message, currentUserId, identity))) return null;

  try {
    const fileKey = nacl.box.open(
      base64ToBytes(wrappedKey.ciphertext),
      base64ToBytes(wrappedKey.nonce),
      base64ToBytes(message.e2ee.sender_public_key),
      base64ToBytes(identity.secretKey),
    );
    if (!fileKey) return null;

    const opened = nacl.secretbox.open(
      base64ToBytes(base64Data),
      base64ToBytes(payload.nonce),
      fileKey,
    );
    if (!opened) return null;
    return { data: bytesToBase64(opened), mime: payload.mime };
  } catch {
    return null;
  }
}

export async function encryptCallSignalForUser(
  signal: Record<string, unknown>,
  peerPublicKey: string,
  currentUserId: string,
): Promise<E2EECallSignalPayload> {
  const identity = await getStoredIdentity(currentUserId);
  if (!identity) throw new Error('Call identity unavailable');
  const nonce = await Crypto.getRandomBytesAsync(nacl.box.nonceLength);
  const ciphertext = nacl.box(
    utf8ToBytes(JSON.stringify(signal)),
    nonce,
    base64ToBytes(peerPublicKey),
    base64ToBytes(identity.secretKey),
  );

  return {
    version: 1,
    algorithm: ALGORITHM,
    sender_public_key: identity.publicKey,
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function decryptCallSignalFromUser(
  payload: E2EECallSignalPayload | null | undefined,
  expectedSenderPublicKey: string | null | undefined,
  currentUserId: string | null | undefined,
): Promise<Record<string, unknown> | null> {
  if (!payload || payload.algorithm !== ALGORITHM || !currentUserId) return null;
  if (!expectedSenderPublicKey || payload.sender_public_key !== expectedSenderPublicKey) {
    return null;
  }

  const identity = await getStoredIdentity(currentUserId);
  if (!identity) return null;

  try {
    const opened = nacl.box.open(
      base64ToBytes(payload.ciphertext),
      base64ToBytes(payload.nonce),
      base64ToBytes(payload.sender_public_key),
      base64ToBytes(identity.secretKey),
    );
    if (!opened) return null;
    const parsed = JSON.parse(bytesToUtf8(opened));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
