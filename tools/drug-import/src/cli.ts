// pnpm --filter @clinic-os/drug-import run import [-- --salts f --allergies f --brands f]
// With no flags it loads the committed SYNTHETIC sample files. The drug master lives in each
// patient DB (D-024): PATIENT_OWNER_DATABASE_URL must be that DB's migration owner URL (defaults
// to the local dev patient database). Run it once per patient DB (shared and each BYO).
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { DEV_PATIENT_DATABASE_URL } from '@clinic-os/db';
import { readDrugMaster, SAMPLE_FILES } from './files';
import { importDrugMaster } from './load';

const { values } = parseArgs({
  options: {
    salts: { type: 'string' },
    allergies: { type: 'string' },
    brands: { type: 'string' },
  },
});

const custom =
  values.salts !== undefined || values.allergies !== undefined || values.brands !== undefined;
if (
  custom &&
  (values.salts === undefined || values.allergies === undefined || values.brands === undefined)
) {
  process.stderr.write(
    'give all three of --salts, --allergies and --brands, or none for the samples\n',
  );
  process.exit(2);
}

const files = custom
  ? {
      salts: values.salts ?? '',
      allergyGroups: values.allergies ?? '',
      brands: values.brands ?? '',
    }
  : SAMPLE_FILES;
const data = await readDrugMaster(files, !custom);
const sql = postgres(process.env.PATIENT_OWNER_DATABASE_URL ?? DEV_PATIENT_DATABASE_URL, {
  max: 1,
  onnotice: () => undefined,
});
try {
  const counts = await importDrugMaster(sql, data);
  process.stdout.write(
    `drug master ${custom ? '' : '(SYNTHETIC SAMPLE) '}imported: ${String(counts.salts)} salts, ` +
      `${String(counts.allergyGroups)} allergy groups, ${String(counts.brands)} brands, ` +
      `${String(counts.aliases)} new aliases\n`,
  );
} finally {
  await sql.end();
}
