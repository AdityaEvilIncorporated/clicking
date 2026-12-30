/** Opening WhatsApp for staff to press Send themselves. Nothing here sends a message. */

/** A patient whose details were erased keeps this number. */
const ERASED_PHONE = '+910000000000';

/** The patient's chat, with the message typed if one is given. null when there is no number. */
export function whatsAppUrl(phone: string, message?: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (!digits || phone === ERASED_PHONE) return null;
  return `https://wa.me/${digits}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}

/**
 * Call inside the tap, before anything is awaited: browsers block a tab opened later, so the tab is
 * opened now and sent to WhatsApp once the address is known. `close` drops a tab that wasn't used.
 */
export function whatsAppTab(): { open: (url: string) => void; close: () => void } {
  let tab = typeof window === 'undefined' ? null : window.open('', '_blank');
  return {
    open(url) {
      if (tab && !tab.closed) {
        tab.opener = null;
        tab.location.href = url;
        tab = null;
      } else if (typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    close() {
      tab?.close();
      tab = null;
    },
  };
}

/** The patient's chat with their bill typed out: number and money only, nothing about the visit. */
export function billWhatsAppUrl(
  clinicName: string,
  bill: {
    patient_phone: string;
    invoice_number: string;
    total_paise: number;
    due_paise: number;
    status: string;
  },
): string | null {
  const rupees = (paise: number) =>
    `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;
  const state =
    bill.due_paise > 0
      ? ` Still due: ${rupees(bill.due_paise)}.`
      : bill.status === 'paid'
        ? ' Paid in full.'
        : '';
  return whatsAppUrl(
    bill.patient_phone,
    `Bill ${bill.invoice_number} from ${clinicName.trim() || 'your clinic'}: ${rupees(bill.total_paise)}.${state}`,
  );
}
