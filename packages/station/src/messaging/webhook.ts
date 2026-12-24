import { metaErrorReason } from '../integrations/whatsapp';

/*
 * Reads Meta's callback. The signature is checked on the raw bytes before anything is parsed, and
 * only the few fields used here ever leave this file: message texts and names do not.
 */

const encoder = new TextEncoder();

function hmacKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/** Checks `X-Hub-Signature-256: sha256=<hex>`; subtle.verify compares in constant time. */
export async function verifySignature(
  appSecret: string,
  body: Uint8Array<ArrayBuffer>,
  header: string | undefined,
): Promise<boolean> {
  const hex = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1];
  if (!hex || !appSecret) return false;
  const signature = Uint8Array.from({ length: 32 }, (_, i) =>
    Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16),
  );
  return crypto.subtle.verify('HMAC', await hmacKey(appSecret, 'verify'), signature, body);
}

/** Compares two secrets in constant time, whatever their lengths. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(b, 'sign'), encoder.encode(b));
  return crypto.subtle.verify('HMAC', await hmacKey(b, 'verify'), mac, encoder.encode(a));
}

export interface StatusUpdate {
  providerMessageId: string;
  /** Our own message id, which Meta sends back. */
  messageId: string | null;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  reason: string | null;
  userId: string | null;
}

export interface ReplyUpdate {
  /** +<digits>, or null when the person hides their number. */
  phone: string | null;
  userId: string | null;
  stop: boolean;
  at: Date;
}

const STOP_FIRST = new Set(['stop', 'stopall', 'unsubscribe', 'बंद', 'रोकें', 'रोको', 'रोक', 'बन्द']);
const STOP_ALL = new Set(['cancel', 'end', 'quit', 'band', 'band karo', 'band karen', 'band kare']);
const START_ALL = new Set(['start', 'unstop', 'शुरू', 'शुरू करें', 'शुरू करो', 'चालू', 'चालू करें']);

/** true = STOP, false = START, null = anything else. A message that begins with STOP counts. */
export function readReply(text: string): boolean | null {
  const words = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  if (STOP_FIRST.has(words.split(' ')[0] ?? '') || STOP_ALL.has(words)) return true;
  return START_ALL.has(words) ? false : null;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown, max = 300): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['sent', 'delivered', 'read', 'failed']);

/** The updates meant for our number. Anything unknown or malformed is left out. */
export function parseWebhook(
  body: unknown,
  phoneNumberId: string,
): { statuses: StatusUpdate[]; replies: ReplyUpdate[] } {
  const statuses: StatusUpdate[] = [];
  const replies: ReplyUpdate[] = [];
  for (const entry of list(obj(body).entry)) {
    for (const change of list(entry.changes)) {
      const value = obj(change.value);
      if (change.field !== 'messages') continue;
      if (obj(value.metadata).phone_number_id !== phoneNumberId) continue;

      for (const s of list(value.statuses)) {
        const id = str(s.id);
        const status = str(s.status);
        if (!id || !status || !STATUSES.has(status)) continue;
        const ours = str(s.biz_opaque_callback_data);
        statuses.push({
          providerMessageId: id,
          messageId: ours && UUID.test(ours) ? ours : null,
          status: status as StatusUpdate['status'],
          reason: status === 'failed' ? metaErrorReason(list(s.errors)[0]?.code) : null,
          userId: str(s.recipient_user_id, 200),
        });
      }

      for (const m of list(value.messages)) {
        const text = str(obj(m.text).body, 5000) ?? str(obj(m.button).text, 5000);
        const stop = text === null ? null : readReply(text);
        const seconds = Number(m.timestamp);
        const digits = str(m.from, 20);
        const phone = digits && /^[1-9][0-9]{7,14}$/.test(digits) ? `+${digits}` : null;
        const userId = str(m.from_user_id, 200);
        if (stop === null || !(seconds > 0 && seconds < 1e11) || (!phone && !userId)) continue;
        replies.push({ phone, userId, stop, at: new Date(seconds * 1000) });
      }
    }
  }
  return { statuses, replies };
}
