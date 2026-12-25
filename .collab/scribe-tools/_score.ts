// Per-line detail of the same pipeline the bake-off runs. Made-up clips only.
import { appendFileSync, writeFileSync } from 'node:fs';
import { COMMON_BRANDS, createListMatcher, extractEncounter } from '@clinic-os/scribe';
import { createDb } from '../../packages/db/src/client';
import { createDbDrugMatcher } from '../../packages/scribe/src/db';
import { createScribeProvider } from '@clinic-os/station/ai';
import { retryingFetch } from '../src/compare';
import { loadFormulary } from '../src/load';
import { scoreCase } from '../src/metrics';
import { loadLocalClipItems } from './cli';
import { buildMasterDrugs, OWNER_SET_SAFETY_RULES } from './safety-rules';
const out = process.env.OUT!; writeFileSync(out, '');
const items = loadLocalClipItems(process.env.CLIPS!);
const master = buildMasterDrugs(loadFormulary().brands, items.map((i) => i.clip));
const matcher = createListMatcher(master);
if (process.env.HOLD) { // the test's own medicines taken out of the list
  const k = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, ''); const bare = (x: string) => k(x.replace(/\s\d+K?$/, ''));
  const gold = new Set(items.flatMap((i) => i.clip.expected.medications.flatMap((m) => [k(m.brand ?? ''), bare(m.brand ?? '')])));
  const keep = COMMON_BRANDS.filter((b) => !gold.has(k(b))); const all = COMMON_BRANDS as string[]; console.log('kept', keep.length, 'of', all.length); all.splice(0, all.length, ...keep);
}
if (process.env.BARE) (COMMON_BRANDS as string[]).length = 0;
const db = process.env.REAL ? createDb('postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5434/clinic_os_patients', { max: 1 }) : null;
const names = process.env.NOFORM ? undefined : master.map((d) => d.brand);
// drugs_master answers only a signed-in user: without this every search came back empty.
const real = db ? createDbDrugMatcher(db.db as any) : null;
const use = real ? { match: async (t: string, n: number) => { await (db as any).db.execute("select set_config('app.user_id','00000000-0000-4000-8000-000000000001',false)"); return real.match(t, n); } } : matcher;
if (db && (await use.match('Dolo 650', 3)).length === 0) throw new Error('the medicine list is not being read');
const row = (m: any) => [m.brand, m.dose, m.frequency, m.duration && `${m.duration.value} ${m.duration.unit}`, m.source_quote];
const base = createScribeProvider(process.env as any, { provider: 'gemini_dev', fetch: retryingFetch() } as any);
for (const { clip, audioBytes } of items) {
  if (process.env.IDS && !process.env.IDS.split(',').includes(clip.id)) continue;
  let raw: any; const provider = Object.create(base);
  provider.extractFromAudio = async (...a: any[]) => (raw = await (base as any).extractFromAudio(...a));
  let o: any, err = '';
  try { o = await extractEncounter({ provider, oneStep: true, source: { kind: 'audio', bytes: audioBytes, mimeType: clip.mimeType }, matcher: use, ...(names ? { formulary: names } : {}), rules: OWNER_SET_SAFETY_RULES } as any); } catch (e) { err = String(e); }
  for (const m of o?.rx.medications ?? []) m.generic_salt = null;
  const gold: any = { id: clip.id, expected: clip.expected, rx: o?.rx, transcript: clip.referenceTranscript ?? [] };
  appendFileSync(out, JSON.stringify({ id: clip.id, way: 'one', err, s: scoreCase(gold, o?.rx ?? {}), rawS: scoreCase(gold, raw ?? {}), raw: raw?.medications?.map(row), rows: o?.rx.medications.map(row), gold: clip.expected.medications.map(row), review: o?.review, prior: o?.rx.prior_meds_mentioned_not_prescribed, rx: o?.rx, transcript: clip.referenceTranscript }) + '\n');
}
await db?.sql.end();
