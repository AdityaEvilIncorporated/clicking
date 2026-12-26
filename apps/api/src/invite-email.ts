// Invitation emails to clinic staff (T-126), for the clinic's Settings and for the admin.
//
// Two steps, so that nothing is lost: startInviteEmail() runs in the transaction that saves the
// invitation and its audit row, and counts the email in the database. sendInviteEmail() runs after
// that has committed. A failed email never undoes an invitation. Nothing here logs.
import type { Tx } from '@clinic-os/db/client';
import { clinicInvites } from '@clinic-os/db/schema';
import { brand, type Role } from '@clinic-os/schemas';
import type { EmailOtpProvider, PlainEmail } from '@clinic-os/station/auth';
import { eq, sql } from 'drizzle-orm';
import type { AuthRouteVariables } from './auth-routes';

/** What the screen is told. Only `sent` means that the email provider accepted the email. */
export type MailResult = 'sent' | 'failed' | 'not_set_up' | 'wait' | 'limit';

type From = 'clinic' | 'admin';

interface Mailer {
  provider: EmailOtpProvider;
  /** The clinic site's address, from the server's own settings and never from the request. */
  signInAt: string;
  from: From;
}

export type InviteEmail =
  | { state: 'sending'; role: Role; provider: EmailOtpProvider; mail: PlainEmail }
  | { state: 'not_set_up' | 'wait' | 'limit' | 'not_found' };

/** null when no email can go out: no provider chosen, or its key can't be read. */
export async function inviteMailer(
  c: { get<K extends 'emailProvider' | 'authConfig'>(key: K): AuthRouteVariables[K] },
  from: From,
): Promise<Mailer | null> {
  // The first address in WEB_ORIGIN is the clinic site (docs/EMAIL.md).
  const signInAt = c.get('authConfig')?.trustedOrigins[0];
  const provider = await c
    .get('emailProvider')?.()
    .catch(() => undefined);
  return signInAt && provider?.isConfigured() ? { provider, signInAt, from } : null;
}

/** Counts one email about an invitation, or to someone who was added at once, and writes it. */
export async function startInviteEmail(
  tx: Tx,
  mailer: Mailer | null,
  clinicId: string,
  to: { invite_id: string | null; member_user_id: string | null },
): Promise<InviteEmail> {
  if (!mailer) return { state: 'not_set_up' };
  const [row] = await tx.execute<{
    outcome: 'sending' | 'wait' | 'limit' | 'not_found';
    email: string;
    full_name: string;
    role: Role;
    clinic_name: string;
    sender_name: string;
  }>(sql`
    SELECT * FROM app.start_invite_email(
      ${clinicId}::uuid, ${to.invite_id}::uuid, ${to.member_user_id}::uuid)`);
  if (!row) return { state: 'not_found' };
  if (row.outcome !== 'sending') return { state: row.outcome };
  return {
    state: 'sending',
    role: row.role,
    provider: mailer.provider,
    mail: inviteMail({
      to: row.email,
      name: row.full_name,
      role: row.role,
      clinic: row.clinic_name,
      sender: row.sender_name,
      from: mailer.from,
      signInAt: mailer.signInAt,
      added: to.invite_id === null,
    }),
  };
}

/** Sends it. The records in `then` are extra: if one can't be saved, the answer stays true. */
export async function sendInviteEmail(
  email: InviteEmail,
  then: { sent: () => Promise<unknown>; failed: () => Promise<unknown> },
): Promise<MailResult> {
  if (email.state === 'not_found') return 'failed';
  if (email.state !== 'sending') return email.state;
  let result: MailResult = 'sent';
  try {
    await email.provider.sendPlain(email.mail);
  } catch {
    result = 'failed';
  }
  await (result === 'sent' ? then.sent() : then.failed()).catch(() => undefined);
  return result;
}

export async function markEmailed(tx: Tx, inviteId: string): Promise<void> {
  await tx
    .update(clinicInvites)
    .set({ emailed_at: sql`now()` })
    .where(eq(clinicInvites.id, inviteId));
}

// ───────────── The words ─────────────

const ROLE_WORDS: Record<Role, string> = {
  owner: 'an owner',
  doctor: 'a doctor',
  receptionist: 'a receptionist',
  nurse: 'a nurse',
  lab: 'a lab technician',
};

/**
 * A name that somebody typed, as one line that no mail program turns into a link: a space goes
 * after each dot or colon inside a word, and `@` and `//` go. "Dr.Rao" becomes "Dr. Rao".
 */
export function plainName(raw: string): string {
  return (
    raw
      .normalize('NFKC')
      .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
      // Invisible characters that can hide or reorder text. Hindi needs the two joiners.
      .replace(/(?![\u200c\u200d])\p{Cf}/gu, '')
      .replace(/[。]/g, '.')
      .replace(/@/g, ' at ')
      .replace(/[/\\]{2,}/g, ' ')
      .replace(/([.:])(?=[^\s.:])/g, '$1 ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
  );
}

export function inviteMail(v: {
  to: string;
  name: string;
  role: Role;
  clinic: string;
  sender: string;
  from: From;
  signInAt: string;
  /** They had an account, so they are in the clinic already. */
  added: boolean;
}): PlainEmail {
  const clinic = plainName(v.clinic) || 'your clinic';
  // An account made by an email code is called "New user" until it is named.
  const known = (name: string) => (name === 'New user' ? '' : plainName(name));
  const name = known(v.name);
  const sender =
    v.from === 'admin'
      ? [known(v.sender), 'AnAtom'].filter(Boolean).join(' from ')
      : known(v.sender) || 'The owner';
  const as = ROLE_WORDS[v.role];
  return {
    to: v.to,
    subject: v.added
      ? `You were added to ${clinic} on ${brand.productLine}`
      : `You are invited to ${clinic} on ${brand.productLine}`,
    text: [
      name ? `Hello ${name},` : 'Hello,',
      '',
      v.added
        ? `${sender} added you to ${clinic} as ${as}. The clinic uses ${brand.productLine}.`
        : `${sender} invited you to join ${clinic} as ${as}. The clinic uses ${brand.productLine}.`,
      '',
      `Sign in at: ${v.signInAt}`,
      `Use this email address: ${v.to}`,
      '',
      'You will get a code by email each time you sign in. Never give that code to anyone.',
      'If you did not expect this email, you can ignore it.',
    ].join('\n'),
  };
}
