/*
 * Packs the API for our own server (T-118): one file of code and a note about it.
 *
 *   node infra/server/build-api.mjs <new file.tgz> [other start file]
 *
 * The package holds server.mjs and release.json: a name, the commit and its release tag, the Node version to run it with (.nvmrc)
 * and the table changes (migrations) that it needs. soma-api-release checks all of it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** From https://nodejs.org/dist/v<version>/SHASUMS256.txt. Change it together with .nvmrc. */
const NODE = {
  version: '22.23.5',
  sha256: 'cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8', // linux-x64.tar.xz
};

const root = fileURLToPath(new URL('../../', import.meta.url));
const [target, start = join(root, 'apps/api/src/node.ts')] = process.argv.slice(2);
if (!target) throw new Error('usage: build-api.mjs <new file.tgz>');
if (readFileSync(join(root, '.nvmrc'), 'utf8').trim() !== NODE.version) {
  throw new Error('.nvmrc changed: put the new version and its checksum into build-api.mjs');
}
// esbuild comes with wrangler, which builds the Worker with it too.
const api = createRequire(join(root, 'apps/api/package.json'));
const { build } = createRequire(api.resolve('wrangler'))('esbuild');

const work = mkdtempSync(join(tmpdir(), 'soma-api-'));
try {
  await build({
    entryPoints: [start],
    outfile: join(work, 'server.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minify: true,
    legalComments: 'none',
    logLevel: 'error',
    // Some packages still call require().
    banner: {
      js: "import{createRequire as __r}from'node:module';const require=__r(import.meta.url);",
    },
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', 'HEAD');
  const [tag = ''] = git('tag', '--points-at', 'HEAD', '--list', 'v*').split('\n');
  const stamp = new Date().toISOString().replace(/[-:]|\..*/g, '');
  const migrations = (plane) =>
    readdirSync(join(root, 'packages/db/migrations', plane)).filter((f) => f.endsWith('.sql'));
  writeFileSync(
    join(work, 'release.json'),
    JSON.stringify({
      name: `${stamp}-${commit.slice(0, 10)}`,
      commit,
      tag,
      node: NODE,
      migrations: { control: migrations('control'), patient: migrations('patient') },
    }),
  );
  execFileSync('tar', ['-C', work, '-czf', target, 'server.mjs', 'release.json'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
