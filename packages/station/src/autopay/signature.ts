/** HMAC-SHA256 of `text`, compared in constant time. Anything unreadable or empty is refused. */
export async function verifyHmac(
  secret: string,
  text: string,
  signature: string,
  encoding: 'hex' | 'base64',
): Promise<boolean> {
  if (!secret || !signature) return false;
  let given: Uint8Array<ArrayBuffer>;
  if (encoding === 'hex') {
    if (!/^(?:[0-9a-f]{2})+$/i.test(signature)) return false;
    given = Uint8Array.from(signature.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  } else {
    try {
      given = Uint8Array.from(atob(signature), (ch) => ch.charCodeAt(0));
    } catch {
      return false;
    }
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, given, enc.encode(text));
}
