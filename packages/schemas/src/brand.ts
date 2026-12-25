// Brand facts for every screen, email, message, printed page and legal text (T-058).
// The one place these are written. Change them here only.
// Soma is a brand of AnAtom, not a company (D-042). Keep Soma self-contained so it can be moved or sold.

export const brand = {
  /** The product name, in lowercase as the logo is written. Use `productName` in text. */
  productName: 'Soma',
  /** Shown in page footers, sign-in and emails. */
  productLine: 'Soma by AnAtom',
  /** The business behind Soma. No logo yet: write the name in plain text. */
  company: 'AnAtom',
  /** Legal name on the Udyam certificate (D-042, owner 2026-12-24). */
  legalName: 'AnAtom Labs',
  /** Public site. Owner-confirmed domain: anatomlabs.in (replaces anatomtech.in). */
  websiteUrl: 'https://soma.anatomlabs.in',
  /** Support mailbox. Not yet confirmed by the owner: check before real clinics use it. */
  supportEmail: 'support@anatomlabs.in',
  /** Sender name for sign-in and invitation emails. */
  emailFromName: 'Soma',
} as const;

export type Brand = typeof brand;
