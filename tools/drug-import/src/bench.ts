// How fast is finding a brand with a full list? (T-057: under 100 ms for 95% of searches.)
//   docker run -d --rm --name soma-bench --memory=1g --cpus=1 -p 127.0.0.1:5499:5432 \
//     -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16
//   BENCH_ADMIN_URL=postgres://postgres@127.0.0.1:5499/postgres \
//     pnpm --filter @clinic-os/drug-import exec tsx src/bench.ts
// Fills an EMPTY throwaway database with 100,000 made-up brands and searches as the app does.
import { randomUUID } from 'node:crypto';
import { createDb, matchDrug, migratePatient, withClinic } from '@clinic-os/db';
import postgres from 'postgres';
import { enableDevLogins, isLoopbackUrl, PATIENT_LOGIN_ROLES } from '../../../packages/db/src/dev';
import type { CdciBrand } from './cdci';
import { activateList, uploadList } from './upload';

const BRANDS = Number(process.env.BENCH_BRANDS ?? 100_000);
const SEARCHES = 400;
const url = process.env.BENCH_ADMIN_URL ?? '';
if (!isLoopbackUrl(url)) throw new Error('BENCH_ADMIN_URL must be a throwaway local Postgres');

// The same made-up names every run.
let seed = 42;
const random = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
const START =
  'a be ce do e fe gly ka lo ma ne o pan ra se te vi zo am cef lev mox tel az cip'.split(' ');
const MIDDLE = 'ba ci do fen gli ka li mo na pro ra si ta vo xi zo ther min lo me'.split(' ');
const END = 'l n x m r cin mol pam ril tan zole dex fast in ide am 0 plus'.split(' ');
const word = (): string => {
  const w = pick(START) + pick(MIDDLE) + (random() < 0.6 ? pick(MIDDLE) : '') + pick(END);
  return w.replace('0', '');
};

const admin = postgres(url, { max: 1, onnotice: () => undefined });
const mem = await admin`SHOW shared_buffers`;
if ((await admin`SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app'`).length > 0) {
  throw new Error('this database is not empty');
}
await migratePatient(admin);
await enableDevLogins(admin, url, PATIENT_LOGIN_ROLES);

const salts = Array.from({ length: 3000 }, (_, i) => `${word()} ${i}ate`);
const names = new Set<string>();
const list: CdciBrand[] = [];
while (list.length < BRANDS) {
  const strength = pick([5, 10, 20, 40, 100, 250, 500, 650]);
  const short = `${word()}${pick(['', '', '-d', ' h', ' plus', ' sr'])} ${strength}`;
  const brand_name = names.has(short.replace(/[^a-z0-9]/g, '')) ? `${short} ${word()}` : short;
  const key = brand_name.replace(/[^a-z0-9]/g, '');
  if (names.has(key)) continue;
  names.add(key);
  push(brand_name, strength);
}
function push(brand_name: string, strength: number): void {
  const mine = [...new Set([pick(salts), ...(random() < 0.4 ? [pick(salts)] : [])])];
  list.push({
    brand_name,
    product_name: null,
    cdci_code: String(1_000_000 + list.length),
    generic_salt: mine.join(' + '),
    strength: mine.map(() => `${strength} mg`).join(' + '),
    dosage_form: 'oral tablet',
    manufacturer: `Test Company ${Math.floor(random() * 2000)}`,
    ingredients: mine.map((salt) => ({ salt, strength_mg: strength })),
  });
}

const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t = performance.now();
  const out = await fn();
  process.stdout.write(`${label}: ${((performance.now() - t) / 1000).toFixed(1)} s\n`);
  return out;
};
process.stdout.write(`${list.length} brands, shared_buffers ${String(mem[0]?.shared_buffers)}\n`);
const id = await timed('upload', () =>
  uploadList(admin, 'Made-up', { brands: list, leftOut: [], inactive: 0 }),
);
await timed(
  'compare',
  () => admin`SELECT DISTINCT change, total FROM app.drug_list_changes(${id}, 50)`,
);
await timed('activate', () => activateList(admin, id));
await admin`VACUUM ANALYZE drugs_master`;

const clinicId = randomUUID();
const doctorId = randomUUID();
await admin`INSERT INTO clinic_mirror (clinic_id, version, snapshot_at) VALUES (${clinicId}, 1, now())`;
await admin`INSERT INTO clinic_members_cache (clinic_id, user_id, role) VALUES (${clinicId}, ${doctorId}, 'doctor')`;
await admin`
  INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
  SELECT ${clinicId}, ${doctorId}, id, 1 + (random() * 50)::int
    FROM drugs_master ORDER BY md5(brand_name) LIMIT 150`;

const app = new URL(url);
app.username = 'clinic_app';
app.password = 'dev_only_not_secret';
const handle = createDb(app.toString(), { max: 1 });
/** Whole names, half-typed names, short beginnings and misheard names, a quarter each. */
const query = (i: number): string => {
  const name = pick(list).brand_name;
  if (i % 4 === 0) return name;
  if (i % 4 === 1) return name.slice(0, Math.ceil(name.length / 2));
  if (i % 4 === 2) return name.slice(0, 3);
  const at = 1 + Math.floor(random() * (name.length - 2));
  return name.slice(0, at) + pick(['a', 'i', 'o', 'n', 's']) + name.slice(at + 1);
};
const times: number[][] = [[], [], [], []];
for (let i = 0; i < SEARCHES; i++) {
  const text = query(i);
  const t = performance.now();
  await withClinic(handle.db, { userId: doctorId, clinicId }, (tx) =>
    matchDrug(tx, { text, doctorId, limit: 8 }),
  );
  times[i % 4]?.push(performance.now() - t);
}
const at = (ms: number[], p: number): string =>
  `${([...ms].sort((a, b) => a - b)[Math.floor(ms.length * p)] ?? 0).toFixed(0)} ms`;
for (const [label, ms] of [
  ['all', times.flat()],
  ['whole name', times[0] ?? []],
  ['half typed', times[1] ?? []],
  ['three letters', times[2] ?? []],
  ['misheard', times[3] ?? []],
] as const) {
  process.stdout.write(
    `${label}: half under ${at(ms, 0.5)}, 95% under ${at(ms, 0.95)}, slowest ${at(ms, 0.999)}\n`,
  );
}
const [size] = await admin`
  SELECT pg_size_pretty(pg_database_size(current_database())) AS db,
         pg_size_pretty(pg_total_relation_size('drugs_master')) AS brands,
         pg_size_pretty(pg_total_relation_size('drug_list_rows')) AS kept_lists`;
process.stdout.write(`size: ${JSON.stringify(size)}\n`);
await Promise.all([handle.sql.end(), admin.end()]);
