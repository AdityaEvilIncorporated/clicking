#!/usr/bin/env node
// `pnpm dock:new <id> [--name "Display name"] [--tier mvp|v1|v2|shell] [--description "..."]`
// Generates docks/<id>/ (manifest, api, ui, db/migrations, db/seed.sql, tests, README) and
// refreshes the dock registries (apps/api/src/docks.gen.ts, apps/web/src/docks.gen.ts).
// Never hand-wire a dock (AGENTS.md A1.1).
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createDock, REPO_ROOT, writeRegistries } from './lib.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    tier: { type: 'string' },
    description: { type: 'string' },
  },
});
const id = positionals[0];
if (!id) {
  console.error(
    'usage: pnpm dock:new <id> [--name "Display name"] [--tier shell] [--description "..."]',
  );
  process.exit(2);
}
try {
  const { files } = createDock(REPO_ROOT, id, values);
  const changed = writeRegistries(REPO_ROOT);
  // Line breaks depend on the dock's name, so let Prettier have the last word (CI checks it).
  execFileSync('pnpm', ['exec', 'prettier', '--log-level', 'warn', '--write', `docks/${id}`], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  console.log(`created docks/${id}/ (${files.length} files)`);
  for (const f of changed) console.log(`updated ${f}`);
  console.log('next: pnpm install && pnpm test docks/' + id + ' && pnpm test:db');
} catch (err) {
  console.error(`dock:new: ${err.message}`);
  process.exit(1);
}
