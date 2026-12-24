import type { InviteMail } from './admin-api';

/** What to tell the admin after an invitation email. It says "sent" only when it was. */
export function mailWords(mail: InviteMail, address: string): string {
  switch (mail) {
    case 'sent':
      return `An email was sent to ${address}.`;
    case 'wait':
      return `No email was sent: ${address} got one less than a minute ago. Wait a minute, then send again.`;
    case 'limit':
      return `No email was sent: the most for one day is reached. Send again tomorrow, or ask ${address} to sign in.`;
    case 'not_set_up':
      return `No email was sent: email is not set up under Connections. Ask ${address} to sign in with that address.`;
    case 'failed':
      return `The email to ${address} was not sent. Send again in a minute, or ask them to sign in with that address.`;
  }
}
