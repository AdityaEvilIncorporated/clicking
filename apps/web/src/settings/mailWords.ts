import type { InviteMail } from '../lib/clinic-api';

/** Why an invitation email was not sent, and what to do. null = it was sent. */
export function notSent(mail: InviteMail, address: string): string | null {
  switch (mail) {
    case 'sent':
      return null;
    case 'wait':
      return `No email was sent: ${address} got one less than a minute ago. Wait a minute, then use Send again.`;
    case 'limit':
      return `No email was sent: the most for one day is reached. Tell ${address} to sign in with that address, or use Send again tomorrow.`;
    case 'not_set_up':
      return `No email was sent: email is not switched on yet. Tell ${address} to sign in with that address.`;
    case 'failed':
      return `The email to ${address} was not sent. Use Send again in a minute, or tell them to sign in with that address.`;
  }
}
