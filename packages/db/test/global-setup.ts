import postgres from 'postgres';
import { enableDevLogins, isLoopbackUrl } from '../src/dev';
import { migrateAll } from '../src/migrate';
import { ADMIN_URL, OWNER_URL, TEST_DB_NAME } from './env';

/** Recreates the throwaway test database, applies every migration and enables dev logins. */
export default async function setup(): Promise<void> {
  if (!isLoopbackUrl(ADMIN_URL)) {
    throw new Error('DB tests only run against a 127.0.0.1/localhost Postgres');
  }
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }
  const owner = postgres(OWNER_URL, { max: 1, onnotice: () => undefined });
  try {
    await migrateAll(owner);
    await enableDevLogins(owner, OWNER_URL);
  } finally {
    await owner.end();
  }
}
