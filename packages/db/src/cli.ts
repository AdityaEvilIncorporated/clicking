// pnpm --filter @clinic-os/db run <migrate|seed|dev-roles>
// Uses DATABASE_URL (the migration owner role), defaulting to the local docker compose database.
import postgres from 'postgres';
import { enableDevLogins } from './dev';
import { DEV_DATABASE_URL } from './index';
import { migrateAll, seedDocks } from './migrate';
import { seed } from './seed';

const command = process.argv[2];
const url = process.env.DATABASE_URL || DEV_DATABASE_URL;
const sql = postgres(url, { max: 1, onnotice: () => undefined });

try {
  if (command === 'migrate') {
    const applied = await migrateAll(sql);
    process.stdout.write(`migrations applied: ${applied.length ? applied.join(', ') : 'none'}\n`);
  } else if (command === 'seed') {
    await seed(sql);
    await seedDocks(sql);
    process.stdout.write('synthetic seed done\n');
  } else if (command === 'dev-roles') {
    await enableDevLogins(sql, url);
    process.stdout.write(
      'clinic_app and clinic_auth can log in locally (dev placeholder password)\n',
    );
  } else {
    process.stderr.write('usage: cli.ts migrate | seed | dev-roles\n');
    process.exitCode = 2;
  }
} catch (err) {
  // Error messages only: never row data (AGENTS A1.3).
  process.stderr.write(`${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
