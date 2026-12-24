// The admin's side of invitation emails (T-126): what is recorded after a send.
import { withUser } from '@clinic-os/db/client';
import { markEmailed, sendInviteEmail, type InviteEmail, type MailResult } from '../invite-email';
import { writeAudit } from './audit';
import type { needControlDb } from './shared';

/** Sends a started email. That it was started is already in History, with the invitation itself. */
export function deliverFromAdmin(
  control: ReturnType<typeof needControlDb>,
  userId: string,
  clinicId: string,
  email: InviteEmail,
  inviteId: string | null,
): Promise<MailResult> {
  return sendInviteEmail(email, {
    sent: async () => {
      if (inviteId) await withUser(control, { userId }, (tx) => markEmailed(tx, inviteId));
    },
    failed: () =>
      withUser(control, { userId }, (tx) =>
        writeAudit(tx, {
          actorId: userId,
          action: 'clinic.staff_invite_email_failed',
          target: `clinic:${clinicId}`,
          before: null,
          after: null,
        }),
      ),
  });
}
