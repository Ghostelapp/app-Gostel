type Transport = (input: string) => Promise<string>;
let transport: Transport | null = null;
export function setMLSTransport(next: Transport | null) { transport = next; }
// Cleanup only the transport installed by this host, not a later replacement.
export function installMLSTransport(next: Transport) {
  setMLSTransport(next);
  return () => { if (transport === next) setMLSTransport(null); };
}
export async function invokeMLS(input: unknown): Promise<{ state: string; output: any }> {
  if (!transport) throw new Error('MLS runtime is not ready. Reopen the application.');
  const raw = await transport(JSON.stringify(input));
  let result: any;
  try { result = JSON.parse(raw); } catch { throw new Error('Invalid MLS runtime response'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid MLS runtime response');
  if (typeof result.error === 'string' && result.error) throw new Error(result.error);
  if ('error' in result || typeof result.state !== 'string' || !result.state || !Object.prototype.hasOwnProperty.call(result, 'output')) throw new Error('Invalid MLS runtime response');
  return result;
}
