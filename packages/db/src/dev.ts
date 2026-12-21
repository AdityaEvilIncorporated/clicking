import type { Sql } from 'postgres';
import { DB_ROLES } from './roles';

/** Dev/test-only password for the app roles. A non-secret placeholder like docker-compose.dev.yml's. */
export const DEV_ROLE_PASSWORD = 'dev_only_not_secret' as const;

/**
 * Dev/test-only CLINIC_DB_ENCRYPTION_KEY (32 bytes of 0x01, base64). A published placeholder like
 * the passwords above: never use it outside a loopback database. Real environments set their own.
 */
export const DEV_CLINIC_DB_ENCRYPTION_KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=' as const;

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

/** Login roles per database (D-024). */
export const CONTROL_LOGIN_ROLES = [DB_ROLES.app, DB_ROLES.auth, DB_ROLES.sync] as const;
export const PATIENT_LOGIN_ROLES = [
  DB_ROLES.app,
  DB_ROLES.outbox,
  DB_ROLES.storageSweeper,
] as const;

/**
 * Lets the given roles log in locally with the placeholder password. Refuses anything but a
 * loopback database: real environments set these passwords from secrets.
 */
export async function enableDevLogins(
  sql: Sql,
  ownerUrl: string,
  roles: readonly string[] = [...CONTROL_LOGIN_ROLES, ...PATIENT_LOGIN_ROLES],
): Promise<void> {
  if (!isLoopbackUrl(ownerUrl)) {
    throw new Error('enableDevLogins only runs against a 127.0.0.1/localhost database');
  }
  const existing = new Set(
    (await sql<{ rolname: string }[]>`SELECT rolname FROM pg_roles`).map((r) => r.rolname),
  );
  for (const role of roles.filter((r) => existing.has(r))) {
    await sql.unsafe(`ALTER ROLE ${role} LOGIN PASSWORD '${DEV_ROLE_PASSWORD}'`);
  }
}
