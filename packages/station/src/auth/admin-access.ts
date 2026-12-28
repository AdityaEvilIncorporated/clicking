// Admin levels (T-070). This says what each level may do; control migration 0014 enforces the
// same rules in the database. An action that is not listed here is for a Super Admin only: guard
// it with assertSuperAdmin().

export const ADMIN_LEVELS = ['super_admin', 'editor', 'support'] as const;
export type AdminLevel = (typeof ADMIN_LEVELS)[number];

export const ADMIN_PERMISSIONS = {
  /** Open the admin at all. */
  'admin.open': ['super_admin', 'editor', 'support'],
  'clinics.view': ['super_admin', 'support'],
  'requests.view': ['super_admin', 'support'],
  /** Approving a request switches a feature on, so that stays with a Super Admin. */
  'requests.decline': ['super_admin', 'support'],
  'support.view': ['super_admin', 'support'],
  'support.manage': ['super_admin', 'support'],
  'safety.view': ['super_admin', 'support'],
  /** Save drafts of texts and branding (used by the content store, T-071). */
  'content.draft': ['super_admin', 'editor'],
} as const satisfies Record<string, readonly AdminLevel[]>;

export type AdminPermission = keyof typeof ADMIN_PERMISSIONS;
