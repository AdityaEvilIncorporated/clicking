// The people who can open the admin, and invitations (T-070).
import type { AdminLevel } from './access';
import { requestJson } from './client';

export interface AdminPerson {
  user_id: string;
  name: string;
  email: string;
  level: AdminLevel;
  two_factor_enabled: boolean;
  is_you: boolean;
  /** Nobody can remove this person or change their level. */
  is_first: boolean;
}

export interface AdminInvite {
  id: string;
  email: string;
  level: AdminLevel;
  expires_at: string;
  expired: boolean;
}

export interface AdminPeopleResponse {
  ok: true;
  people: AdminPerson[];
  invites: AdminInvite[];
}

const person = (userId: string) => `/api/admin/people/${encodeURIComponent(userId)}`;

export function getAdminPeople(): Promise<AdminPeopleResponse> {
  return requestJson('/api/admin/people', { method: 'GET' });
}

export function inviteAdmin(email: string, level: AdminLevel): Promise<{ ok: true }> {
  return requestJson('/api/admin/people/invites', {
    method: 'POST',
    body: JSON.stringify({ email, level }),
  });
}

export function cancelAdminInvite(inviteId: string): Promise<{ ok: true }> {
  return requestJson(`/api/admin/people/invites/${encodeURIComponent(inviteId)}`, {
    method: 'DELETE',
  });
}

export function setAdminLevel(userId: string, level: AdminLevel): Promise<{ ok: true }> {
  return requestJson(`${person(userId)}/level`, {
    method: 'PUT',
    body: JSON.stringify({ level }),
  });
}

export function resetAdminAuthenticator(userId: string): Promise<{ ok: true }> {
  return requestJson(`${person(userId)}/reset-authenticator`, { method: 'POST' });
}

export function removeAdmin(userId: string): Promise<{ ok: true }> {
  return requestJson(person(userId), { method: 'DELETE' });
}
