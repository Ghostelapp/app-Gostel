// Explicit test entry only, never imported by the normal product. Synthetic
// credentials are injected into an ignored fixture by the local build runner.
import React, { useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, Text } from 'react-native';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import nacl from 'tweetnacl';
import { api, BASE_URL } from '../api';
import RuntimeHost from './RuntimeHost';
import { approveMLS, directoryMLS, enrollMLS, initializeMLS, messagesMLS, sendMLS } from './client';
import { b64, unb64, utf8, text } from './encoding';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type Fixture = { api: string; run: string; conversation_id: string; accounts: Record<string, { email: string; password: string; id: string }> };
async function report(result: any) {
  const safe = JSON.stringify({ run: result.run, platform: Platform.OS, engine: 'native', ...result });
  await FileSystem.writeAsStringAsync(FileSystem.documentDirectory + 'ghostel-physical-interop.json', safe);
  console.log('GHOSTEL_PHYSICAL_INTEROP', safe);
  return safe;
}
async function execute(fixture: Fixture) {
  if (Constants.expoConfig?.extra?.appVariant !== 'staging' || BASE_URL !== 'https://staging.ghostel.app' || fixture.api !== BASE_URL) throw Error('Staging isolation required');
  const account = fixture.accounts[Platform.OS];
  if (!account || !account.email.endsWith('@example.com')) throw Error('Synthetic staging account required');
  const login = await api.post('/auth/login', { email: account.email, password: account.password });
  if (login.data.user.id !== account.id) throw Error('Synthetic account binding mismatch');
  api.interceptors.request.clear(); // Only this isolated process; never changes persisted sessions.
  api.defaults.headers.common.Authorization = `Bearer ${login.data.access_token}`;
  const capability = (await api.get('/mls/capabilities')).data;
  if (!capability.enabled || !capability.require_mls_for_messages) throw Error('Strict staging required');
  for (let i = 0; ; i++) {
    try { await enrollMLS(account.id); break; }
    catch (error: any) { if (i >= 30 || !String(error?.message).includes('not ready')) throw error; await sleep(200); }
  }
  const directory = await directoryMLS(account.id, fixture.conversation_id);
  const url = await Linking.getInitialURL();
  const plan = url?.includes('plan=') ? JSON.parse(decodeURIComponent(url.split('plan=')[1].split('&')[0])) : null;
  if (!plan) return report({ run: fixture.run, status: 'ENROLLED', own: directory.own });
  if (plan.run !== fixture.run || plan.roster.length !== 2) throw Error('Invalid independently pinned test plan');
  const own = plan.roster.find((d: any) => d.user_id === account.id);
  if (JSON.stringify(own) !== JSON.stringify(directory.own)) throw Error('Local identity changed across restart');
  for (const pinned of plan.roster) {
    if (!directory.devices.some((d: any) => d.user_id === pinned.user_id && d.device_id === pinned.device_id && d.signature_key === pinned.signature_key)) throw Error('Directory differs from independently collected fingerprints');
  }
  await approveMLS(account.id, fixture.conversation_id, plan.roster);
  if (Platform.OS === 'ios') await initializeMLS(account.id, fixture.conversation_id);
  else {
    for (let i = 0; ; i++) {
      const current = (await api.get(`/conversations/${fixture.conversation_id}`)).data;
      if (current.e2ee_protocol === 'mls-v1') break;
      if (i > 120) throw Error('Peer bootstrap timed out');
      await sleep(1000);
    }
  }
  const mine = fixture.run + ':' + Platform.OS;
  const peer = fixture.run + ':' + (Platform.OS === 'ios' ? 'android' : 'ios');
  async function sendOnce(marker: string, payload: any) {
    for (let attempt = 0; ; attempt++) {
      if ((await messagesMLS(account.id, fixture.conversation_id)).some((m: any) => m.content === marker)) return;
      try { await sendMLS(account.id, fixture.conversation_id, { ...payload, content: marker }); return; }
      catch (error: any) { if (attempt > 15 || !String(error?.message).includes('advanced this conversation')) throw error; await sleep(1000 + (Platform.OS === 'android' ? 350 : 0)); }
    }
  }
  // Stagger sends; the integration suite covers commit races separately.
  if (Platform.OS === 'android') {
    for (let i = 0; ; i++) {
      if ((await messagesMLS(account.id, fixture.conversation_id)).some((m: any) => m.content === peer + ':file')) break;
      if (i > 120) throw Error('Peer message timed out');
      await sleep(1000);
    }
  }
  await sendOnce(mine + ':text', { kind: 'text' });
  const current = await messagesMLS(account.id, fixture.conversation_id);
  if (!current.some((m: any) => m.content === mine + ':file')) {
    const key = await Crypto.getRandomBytesAsync(32), nonce = await Crypto.getRandomBytesAsync(24);
    const bytes = utf8('Synthetic physical interop zażółć 👻 日本語 ' + mine);
    const cipher = nacl.secretbox(bytes, nonce, key);
    const uploaded = (await api.post('/uploads', { filename: 'synthetic.ghostel', mime: 'application/octet-stream', data: b64(cipher), size: cipher.length })).data;
    await sendOnce(mine + ':file', { kind: 'file', attachment_id: uploaded.id,
      e2ee_attachment: { version: 2, key: b64(key), nonce: b64(nonce), mime: 'text/plain', filename: 'synthetic.txt' } });
  }
  let received: any[] = [];
  for (let i = 0; ; i++) {
    received = await messagesMLS(account.id, fixture.conversation_id);
    if (received.some(m => m.content === peer + ':text') && received.some(m => m.content === peer + ':file')) break;
    if (i > 120) throw Error('Encrypted peer reply timed out');
    await sleep(1000);
  }
  const file = received.find(m => m.content === peer + ':file');
  const download = (await api.get('/uploads/' + file.attachment_id)).data;
  const plain = nacl.secretbox.open(unb64(download.data), unb64(file.e2ee_attachment.nonce), unb64(file.e2ee_attachment.key));
  if (!plain || text(plain) !== 'Synthetic physical interop zażółć 👻 日本語 ' + peer) throw Error('Peer attachment mismatch');
  const legacy = await api.post('/messages', { conversation_id: fixture.conversation_id, kind: 'text', content: 'synthetic legacy rejection' }, { validateStatus: () => true });
  if (legacy.status !== 409) throw Error('Legacy write was not rejected');
  return report({ run: fixture.run, status: 'PASS', independently_pinned_roster: true, tls: true, messages: received.length,
    identity_unchanged: true, peer_text: true, peer_encrypted_file: true, legacy_rejected: true });
}
export default function PhysicalInteropCheck({ fixture }: { fixture: Fixture }) {
  const [result, setResult] = useState('Running isolated physical staging check');
  useEffect(() => { void (async () => {
    await sleep(750);
    try { setResult(await execute(fixture)); }
    catch (error: any) { setResult(await report({ run: fixture.run, status: 'FAIL', error: error?.response ? `HTTP ${error.response.status}` : String(error?.message || 'Native interop failed') })); }
  })(); }, [fixture]);
  return <><RuntimeHost /><ScrollView style={{ backgroundColor: '#0f1419', flex: 1, padding: 28 }}><Text selectable style={{ color: 'white' }}>{result}</Text></ScrollView></>;
}
