import type { Sql } from 'postgres';
import { DB_ROLES } from './roles';

/** Dev/test-only password for the app roles. A non-secret placeholder like docker-compose.dev.yml's. */
export const DEV_ROLE_PASSWORD = 'dev_only_not_secret' as const;

export function isLoopbackUrl(databaseUrl: string): boolean {
  const host = /^postgres(?:ql)?:\/\/[^@/]*@?([^:/?]+)/.exec(databaseUrl)?.[1] ?? '';
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

/** Builds a URL for `role` on the same loopback host/db as `ownerUrl`. */
export function devRoleUrl(ownerUrl: string, role: string): string {
  const u = new URL(ownerUrl);
  u.username = role;
  u.password = DEV_ROLE_PASSWORD;
  return u.toString();
}

/**
 * Lets clinic_app, clinic_auth and clinic_outbox log in locally with the placeholder password. Refuses anything
 * but a loopback database: real environments set these passwords from secrets (T-013).
 */
export async function enableDevLogins(sql: Sql, ownerUrl: string): Promise<void> {
  if (!isLoopbackUrl(ownerUrl)) {
    throw new Error('enableDevLogins only runs against a 127.0.0.1/localhost database');
  }
  for (const role of [DB_ROLES.app, DB_ROLES.auth, DB_ROLES.outbox]) {
    await sql.unsafe(`ALTER ROLE ${role} LOGIN PASSWORD '${DEV_ROLE_PASSWORD}'`);
  }
}
