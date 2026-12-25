// Which admin level the signed-in person has, and taking up an invitation (T-070).
import { getAdminWhoAmI } from './auth';
import { ApiClientError, requestJson } from './client';

export type AdminLevel = 'super_admin' | 'editor' | 'support';

/**
 * The person's level. Someone who is not in the admin yet may have an invitation waiting, so it is
 * taken up here. Throws TWO_FACTOR_REQUIRED or FORBIDDEN when the admin stays closed.
 */
export async function loadAdminLevel(): Promise<AdminLevel> {
  try {
    await getAdminWhoAmI();
    return 'super_admin';
  } catch (err) {
    if (!(err instanceof ApiClientError && err.code === 'FORBIDDEN')) throw err;
  }
  await requestJson('/api/admin/access/accept', { method: 'POST' });
  const access = await requestJson<{ level: AdminLevel }>('/api/admin/access', { method: 'GET' });
  return access.level;
}
