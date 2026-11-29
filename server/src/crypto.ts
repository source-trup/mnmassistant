const enc = new TextEncoder();

export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

export async function sha256(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
}

async function hmacKey(secret: string, use: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [use]);
}

/** A value only we can make: "<payload>.<signature>". */
export async function seal(secret: string, value: unknown): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify(value)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(payload));
  return `${payload}.${b64url(new Uint8Array(sig))}`;
}

export async function unseal<T>(secret: string, sealed: string): Promise<T | null> {
  try {
    const [payload, sig, extra] = sealed.split('.');
    if (!payload || !sig || extra !== undefined) return null;
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), fromB64url(sig) as BufferSource, enc.encode(payload)))) return null;
    return JSON.parse(new TextDecoder().decode(fromB64url(payload))) as T;
  } catch {
    return null;
  }
}

function fromHex(hex: string): Uint8Array | null {
  if (!/^([0-9a-f]{2})+$/i.test(hex)) return null;
  return Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
}

/** Whether Discord signed this body (Ed25519 over the timestamp and the body). */
export async function verifyDiscord(publicKey: string, signature: string, timestamp: string, body: string): Promise<boolean> {
  const key = fromHex(publicKey);
  const sig = fromHex(signature);
  if (key?.length !== 32 || sig?.length !== 64) return false;
  try {
    const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, k, sig as BufferSource, enc.encode(timestamp + body));
  } catch {
    return false;
  }
}
