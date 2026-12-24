// pnpm --filter @clinic-os/drug-import run import                    the made-up SAMPLE
// pnpm --filter @clinic-os/drug-import run import -- --cdci <folder> --release <name> [--activate]
// The medicine list lives in each patient DB (D-024): PATIENT_OWNER_DATABASE_URL must be that DB's
// migration owner URL (defaults to the local dev patient database). For the shared database use
// admin > Medicines, which also writes to History.
import { parseArgs } from 'node:util';
import { DEV_PATIENT_DATABASE_URL } from '@clinic-os/db';
import postgres from 'postgres';
import { readDrugMaster } from './files';
import { importDrugMaster } from './load';
import { activateList, readCdciFolder, uploadList } from './upload';

const { values } = parseArgs({
  // pnpm passes the "--" on.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    cdci: { type: 'string' },
    release: { type: 'string' },
    activate: { type: 'boolean', default: false },
  },
});
const say = (line: string): void => void process.stdout.write(`${line}\n`);

const sql = postgres(process.env.PATIENT_OWNER_DATABASE_URL ?? DEV_PATIENT_DATABASE_URL, {
  max: 1,
  onnotice: () => undefined,
});
try {
  if (values.cdci === undefined) {
    const counts = await importDrugMaster(sql, await readDrugMaster());
    say(
      `drug master (SYNTHETIC SAMPLE) imported: ${String(counts.salts)} salts, ` +
        `${String(counts.allergyGroups)} allergy groups, ${String(counts.brands)} brands, ` +
        `${String(counts.aliases)} new aliases`,
    );
  } else {
    if (!values.release) throw new Error('--release is needed, for example "31 August 2026"');
    const list = await readCdciFolder(values.cdci);
    for (const l of list.leftOut) say(`left out: ${l.file} line ${String(l.line)}: ${l.reason}`);
    const id = await uploadList(sql, values.release, list);
    const changes = await sql<{ change: string; total: string }[]>`
      SELECT DISTINCT change, total FROM app.drug_list_changes(${id}, 1)`;
    say(`${String(list.brands.length)} brands read, ${String(list.leftOut.length)} left out`);
    for (const c of changes) say(`${c.change}: ${c.total}`);
    if (values.activate) await activateList(sql, id);
    say(values.activate ? 'The list is live.' : 'Not live yet: run again with --activate.');
  }
} finally {
  await sql.end();
}
