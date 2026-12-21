// `pnpm lint:manifests` (part of `pnpm lint`, so CI runs it): validates every docks/<id>/ against
// its manifest and AGENTS A1, checks the generated registries are current, and scans app code for
// plan-name branching. Exit 1 on any error. Run with tsx (L-021).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DockManifest } from '@clinic-os/schemas';
import { listDocks, REPO_ROOT, staleRegistries } from '../create-dock/lib.mjs';
import { checkAcross, checkDock, planBranches, type DockFacts } from './checks';

const root = process.env.MANIFEST_LINT_ROOT ?? REPO_ROOT;
const errors: string[] = [];
const warnings: string[] = [];
const read = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf8') : null);

async function load(rel: string): Promise<Record<string, unknown> | null> {
  const abs = path.join(root, rel);
  if (!existsSync(abs)) return null;
  return (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
}

const manifests: DockManifest[] = [];
for (const id of listDocks(root)) {
  const dir = `docks/${id}`;
  try {
    const mod = (await load(`${dir}/manifest.ts`)) ?? {};
    const api = await load(`${dir}/api/index.ts`);
    const pkg = read(path.join(root, dir, 'package.json'));
    const migDir = path.join(root, dir, 'db/migrations');
    const migrations = existsSync(migDir)
      ? readdirSync(migDir)
          .filter((f) => f.endsWith('.sql'))
          .sort()
          .map((file) => ({ file, sql: readFileSync(path.join(migDir, file), 'utf8') }))
      : [];
    const subs = api?.subscriptions;
    const facts: DockFacts = {
      folder: id,
      packageName: pkg ? ((JSON.parse(pkg) as { name?: string }).name ?? null) : null,
      manifest: mod.manifest,
      settings: mod.settings,
      subscriptionTypes:
        subs && typeof subs === 'object'
          ? Object.entries(subs)
              .filter(([, v]) => typeof v === 'function')
              .map(([k]) => k)
          : null,
      migrations,
      catalog: read(path.join(root, dir, 'db/catalog.sql')),
      isolationTest: read(path.join(root, dir, 'tests/isolation.db.test.ts')),
      hasUi: existsSync(path.join(root, dir, 'ui/index.ts')),
    };
    const errs = checkDock(facts);
    errors.push(...errs.map((e) => `${dir}: ${e}`));
    if (errs.length === 0) manifests.push(mod.manifest as DockManifest);
  } catch (err) {
    errors.push(`${dir}: failed to load: ${(err as Error).message}`);
  }
}

const [crossErrs, crossWarns] = checkAcross(manifests);
errors.push(...crossErrs);
warnings.push(...crossWarns);

for (const f of staleRegistries(root)) {
  errors.push(`${f} is out of date with docks/: run \`pnpm dock:registry\` and \`pnpm install\``);
}

// AGENTS A1.2: entitlements only via dock-sdk / has_dock, never `plan === '...'`.
const SKIP = new Set(['node_modules', 'dist', 'fixtures', 'manifest-lint']);
function* sources(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name)) yield p;
  }
}
for (const top of ['apps', 'packages', 'docks', 'tools']) {
  for (const file of sources(path.join(root, top))) {
    for (const hit of planBranches(readFileSync(file, 'utf8'))) {
      errors.push(
        `${path.relative(root, file)}:${hit.line}: branches on a plan name; ask @clinic-os/dock-sdk instead (AGENTS A1.2): ${hit.text}`,
      );
    }
  }
}

for (const w of warnings) console.warn(`manifest-lint warning: ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`manifest-lint: ${e}`);
  process.exit(1);
}
console.log(`manifest-lint: ${listDocks(root).length} dock(s) ok`);
