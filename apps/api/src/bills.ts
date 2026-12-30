// The bills that clinics get for their payments to AnAtom (T-183, control 0043).
import type { Tx } from '@clinic-os/db/client';
import { brand } from '@clinic-os/schemas';
import type { PlainEmail } from '@clinic-os/station/auth';
import { billText, type ClinicBill } from '@clinic-os/station/bills';
import { sql } from 'drizzle-orm';
import { plainName } from './invite-email';

/** Newest first. The database gives them to the clinic's owner and to a Super Admin only. */
export async function billsOf(tx: Tx, clinicId: string): Promise<ClinicBill[]> {
  const [row] = await tx.execute<{ bills: ClinicBill[] | null }>(
    sql`SELECT app.clinic_bill_list(${clinicId}::uuid) AS bills`,
  );
  return row?.bills ?? [];
}

const escape = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${String(ch.charCodeAt(0))};`);

/** The whole bill as an email, so that it can be kept and printed without signing in. */
export function billMail(bill: ClinicBill, to: string, signInAt: string): PlainEmail {
  // The clinic typed its own name and address: no mail program may turn them into a link.
  const t = billText({
    ...bill,
    clinic_name: plainName(bill.clinic_name) || 'Your clinic',
    clinic_address: bill.clinic_address
      ? bill.clinic_address.split('\n').map(plainName).join('\n')
      : null,
    reference: bill.reference ? plainName(bill.reference) : null,
  });
  const what = t.title.toLowerCase();
  const subject = t.cancelled
    ? `Your ${what} ${t.number} was cancelled`
    : `Your ${what} ${t.number} for ${t.amount}, ${brand.productLine}`;
  const lead = t.cancelled
    ? `Your ${what} ${t.number} was cancelled. If you did pay this money, please write to ${bill.seller?.email ?? brand.legalName}.`
    : `Thank you. We received your payment of ${t.amount}.`;
  const where = `You can download it as a PDF in Soma, under Settings, Features and plan: ${signInAt}`;
  const text = [
    lead,
    [`${t.title} ${t.number}`, t.status, `Date: ${t.issued}`].join('\n'),
    ['From:', ...t.from].join('\n'),
    ['To:', ...t.to].join('\n'),
    [`${t.item}: ${t.amount}`, `Total paid: ${t.total}`].join('\n'),
    t.paid.map(([name, value]) => `${name}: ${value}`).join('\n'),
    t.notes.join('\n'),
    where,
  ].join('\n\n');

  const block = (name: string, rows: string[]) =>
    `<td style="padding:16px 0;vertical-align:top;width:50%"><span style="color:#565D6B">${name}</span><br>${rows
      .map((row, i) => (i === 0 ? `<strong>${escape(row)}</strong>` : escape(row)))
      .join('<br>')}</td>`;
  const row = (name: string, value: string, strong = false) =>
    `<tr><td style="padding:8px 0;border-top:1px solid #ECEEF2">${strong ? `<strong>${escape(name)}</strong>` : escape(name)}</td><td style="padding:8px 0;border-top:1px solid #ECEEF2;text-align:right">${strong ? `<strong>${escape(value)}</strong>` : escape(value)}</td></tr>`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#FFFFFF;color:#14171F;font:16px/1.5 Arial,Helvetica,sans-serif"><div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 24px">${escape(lead)}</p>
<table role="presentation" width="100%" style="border-collapse:collapse;border-top:2px solid #1D3FA8"><tr><td style="padding:16px 0 0"><strong style="font-size:20px">${escape(t.title)}</strong><br>${escape(t.number)}</td><td style="padding:16px 0 0;text-align:right"><strong style="color:${t.cancelled ? '#B3261E' : '#1D3FA8'}">${escape(t.status)}</strong><br>${escape(t.issued)}</td></tr><tr>${block('From', t.from)}${block('To', t.to)}</tr></table>
<table role="presentation" width="100%" style="border-collapse:collapse">${row(t.item, t.amount)}${row('Total paid', t.total, true)}${t.paid.map(([name, value]) => row(name, value)).join('')}</table>
<p style="margin:24px 0 0;color:#565D6B;font-size:14px">${t.notes.map(escape).join('<br>')}</p>
<p style="margin:16px 0 0;color:#565D6B;font-size:14px">You can download it as a PDF in <a href="${escape(signInAt)}" style="color:#1D3FA8">Soma</a>, under Settings, Features and plan.</p>
</div></body></html>`;
  return { to, subject, text, html };
}
