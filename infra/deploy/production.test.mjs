// node --test infra/deploy/
// Runs the real steps of deploy-production.yml against stand-ins: a server, a Cloudflare, a build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  dailyProblems,
  previewProblem,
  serverProblem,
  settingsProblems,
  sitesProblems,
} from './production.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(join(here, '../../.github/workflows/deploy-production.yml'), 'utf8');

const env = {
  CLOUDFLARE_API_TOKEN: 'cf-token',
  CLOUDFLARE_ACCOUNT_ID: 'cf-account',
  PROD_API_PROXY_KEY: 'p'.repeat(64),
  PREVIEW_API_PROXY_KEY: 't'.repeat(64),
  PROD_API_ORIGIN: 'https://api.soma-clinic.in',
  PROD_WEB_ORIGIN: 'https://app.soma-clinic.in',
  PROD_ADMIN_ORIGIN: 'https://admin.soma-clinic.in',
  PROD_PUBLIC_ORIGIN: 'https://soma-clinic.in',
};
const COMMIT = 'a'.repeat(40);

/** The server and the three sites in front of it, as `fetch`. Also written to a file, see below. */
function world(state, env) {
  const sites = { web: env.PROD_WEB_ORIGIN, admin: env.PROD_ADMIN_ORIGIN };
  sites.public = env.PROD_PUBLIC_ORIGIN;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const api = (path, headers) => {
    if (path === '/health?disk') return json({ ok: state.healthy, disk: state.disk ?? 'ok' });
    if (path === '/health') return json({ ok: state.healthy }, state.healthy ? 200 : 503);
    if (headers.get('x-soma-proxy-key') !== state.key) return json({ code: 'PROXY_ONLY' }, 403);
    if (path === '/api/version' && headers.get('x-soma-release-key') === state.key) {
      const { commit, tag, data } = state;
      return json({ ok: true, commit, tag, data, sites: state.sites ?? Object.values(sites) });
    }
    return json({ code: state.bookCode ?? 'CLINIC_NOT_FOUND' }, state.bookStatus ?? 404);
  };
  return async (url, init = {}) => {
    const { origin, pathname, search } = new URL(url);
    const headers = new Headers(init.headers);
    if (origin === env.PROD_API_ORIGIN) return api(pathname, headers);
    const app = Object.keys(sites).find((a) => sites[a] === origin);
    const live = state.live[app];
    if (!live) return new Response('no site', { status: 522 });
    if (pathname === '/soma-version.txt') return new Response(`${live.version}\n`);
    if (!pathname.startsWith('/api/')) return new Response(live.page);
    headers.set('x-soma-proxy-key', live.key);
    return api(pathname === '/api/health' ? `/health${search}` : pathname, headers);
  };
}
const good = () => ({
  healthy: true,
  key: env.PROD_API_PROXY_KEY,
  commit: COMMIT,
  tag: 'v1.1.0',
  data: 'real',
  live: {},
});

describe('checks before the release', () => {
  it('names what is missing or wrong in the settings, and never a value', () => {
    assert.deepEqual(settingsProblems(env), []);
    const none = settingsProblems({});
    assert.equal(none.length, 7);
    const wrong = (change, reason) => {
      const said = settingsProblems({ ...env, ...change }).join();
      assert.match(said, reason);
      for (const v of Object.values(change)) assert.equal(v !== '' && said.includes(v), false);
    };
    wrong({ PROD_API_PROXY_KEY: env.PREVIEW_API_PROXY_KEY }, /test site’s key/);
    wrong({ PROD_API_PROXY_KEY: '' }, /PROD_API_PROXY_KEY is missing/);
    wrong({ PROD_WEB_ORIGIN: 'http://app.soma-clinic.in' }, /PROD_WEB_ORIGIN/);
    wrong({ PROD_WEB_ORIGIN: 'https://app.soma-clinic.in/' }, /PROD_WEB_ORIGIN/);
    wrong({ PROD_ADMIN_ORIGIN: 'https://dev.clinic-os-admin.pages.dev' }, /PROD_ADMIN_ORIGIN/);
    wrong({ PROD_PUBLIC_ORIGIN: env.PROD_WEB_ORIGIN }, /same/);
  });

  it('stops unless the server runs this version with real data for these sites', async () => {
    const said = (change) => serverProblem(env, COMMIT, world({ ...good(), ...change }, env));
    assert.equal(await said({}), null);
    assert.match(await said({ healthy: false }), /not well/);
    assert.match(await said({ commit: 'b'.repeat(40), tag: 'v1.0.0' }), /runs v1\.0\.0, not this/);
    const madeUp = await said({ data: 'synthetic' });
    assert.match(madeUp, /not marked as real/);
    // Never send anybody straight to the script that deletes both databases (T-077, fault 1).
    assert.doesNotMatch(madeUp, /start-real/);
    assert.match(await said({ sites: ['https://other.in'] }), /other sites/);
    assert.match(await said({ key: 'x'.repeat(64) }), /refuses PROD_API_PROXY_KEY/);
    assert.match(await said({ key: env.PREVIEW_API_PROXY_KEY }), /test site’s key, but said 200/);
    const down = async () => {
      throw new Error('down');
    };
    assert.match(await serverProblem(env, COMMIT, down), /not well \(0\)/);
  });

  it('checks each site down to the databases afterwards', async () => {
    const page = '<script src="/assets/index-abc123.js"></script>';
    const live = { page, key: env.PROD_API_PROXY_KEY, version: COMMIT };
    const pages = { web: page, admin: page, public: page };
    const said = (change, one = {}) => {
      const state = { ...good(), live: { web: live, admin: live, public: { ...live, ...one } } };
      const get = world({ ...state, ...change }, env);
      return sitesProblems(pages, env, COMMIT, { get, tries: 2, wait: 1 });
    };
    assert.deepEqual(await said({}), []);
    assert.match((await said({}, { page: '<html></html>' })).join(), /^public: .*another version$/);
    // The same file names, but the site itself is still the older version.
    const older = await said({}, { version: 'b'.repeat(40) });
    assert.match(older.join(), /^public: .*another version$/);
    // Cloudflare may add its own lines to a page.
    assert.deepEqual(await said({}, { page: `${page}<script>added</script>` }), []);
    assert.match((await said({}, { key: 'old' })).join(), /^public: it does not say its version/);
    assert.equal((await said({ healthy: false })).length, 3);
    assert.match((await said({ bookStatus: 500 })).join(), /cannot use its database/);
  });

  it('asks through every site once a day, so a refused site is noticed (T-141)', async () => {
    const live = { page: '<p>Soma</p>', key: env.PROD_API_PROXY_KEY };
    const said = async (change, one = {}) => {
      const state = { ...good(), live: { web: { ...live, ...one }, admin: live, public: live } };
      const get = world({ ...state, ...change }, env);
      return (await dailyProblems(env, { get, tries: 2, wait: 1 })).join('\n');
    };
    assert.equal(await said({}), '');
    assert.match(await said({ disk: 'filling' }), /^server: its disk is over 80% full[^\n]*$/);
    assert.match(await said({ disk: 'filling' }, { key: 'old' }), /over 80% full/);
    assert.match(await said({ disk: 'unknown' }), /^server: it does not say how full/);
    // The server has a new key and the sites do not: /api/health still says ok.
    const refused = await said({ key: 'n'.repeat(64) });
    assert.equal(refused.match(/the server refuses this site \(403\)/g).length, 3);
    assert.match(await said({}, { key: 'old' }), /^web: the server refuses this site[^\n]*$/);
    assert.match(await said({ healthy: false }), /not well \(503\)/);
    assert.match(await said({ bookStatus: 500 }), /cannot use its database \(500\)/);
    assert.match(await said({ bookCode: 'NOT_FOUND' }), /cannot use its database \(404\)/);
    const none = world(good(), env);
    assert.match(
      (await dailyProblems(env, { get: none, tries: 1 })).join(),
      /does not open \(522\)/,
    );
    // One slow answer is not an alarm.
    let first = true;
    const get = async (url, init) => {
      if (first) {
        first = false;
        throw new Error('slow');
      }
      return world({ ...good(), live: { web: live, admin: live, public: live } }, env)(url, init);
    };
    assert.deepEqual(await dailyProblems(env, { get, tries: 2, wait: 1 }), []);
  });

  it('runs that check from the daily workflow, also when the backup check is not set up', () => {
    const file = readFileSync(join(here, '../../.github/workflows/backup-check.yml'), 'utf8');
    const job = file.match(/^ {2}sites:\n[\s\S]*?(?=^ {2}\w|(?![\s\S]))/m)[0];
    assert.match(file, /^ {2}schedule:/m);
    assert.match(job, /node infra\/deploy\/production\.mjs daily/);
    assert.doesNotMatch(job, /needs:|BACKUP_GPG|secrets\./);
    for (const name of ['PROD_WEB_ORIGIN', 'PROD_ADMIN_ORIGIN', 'PROD_PUBLIC_ORIGIN']) {
      assert.ok(job.includes(`${name}: \${{ vars.${name} }}`), name);
    }
  });

  it('keeps the test site away from the live server, and off an API of another version', async () => {
    const said = (change, origin = env.PROD_API_ORIGIN, live = 'https://api.other.in') =>
      previewProblem(
        { ...env, PREVIEW_API_ORIGIN: origin, PROD_API_ORIGIN: live },
        COMMIT,
        world({ ...good(), key: env.PREVIEW_API_PROXY_KEY, data: 'synthetic', ...change }, env),
      );
    assert.equal(await said({}), null);
    assert.match(await said({ data: 'real' }), /real data/);
    assert.match(await said({ key: env.PROD_API_PROXY_KEY }), /refuses the test site’s key/);
    assert.match(await said({}, env.PROD_API_ORIGIN, env.PROD_API_ORIGIN), /is the live server/);
    const other = await said({ commit: 'b'.repeat(40) });
    assert.match(other, /another version \(b{10}\).*migrate\.sh && infra\/server\/deploy-api\.sh/);
    const preview = { ...env, PREVIEW_API_ORIGIN: 'https://a.in' };
    const old = async () => new Response('{}', { status: 404 });
    assert.match(await previewProblem(preview, COMMIT, old), /older than these sites/);
    const down = async () => new Response('', { status: 502 });
    assert.match(await previewProblem(preview, COMMIT, down), /did not say its version/);
  });

  it('checks the test server before the first site is published', () => {
    const file = readFileSync(join(here, '../../.github/workflows/deploy-preview.yml'), 'utf8');
    const check = file.indexOf('production.mjs preview "$GITHUB_SHA"');
    assert.ok(check > 0 && check < file.indexOf('pages deploy'));
  });
});

describe('soma-check', () => {
  it('knows every service that is only for tests', () => {
    const read = (path) => readFileSync(join(here, '../..', path), 'utf8');
    const found = [
      ...read('packages/station/src/integrations/catalog.ts').matchAll(
        /^ {4}kind: '(\w+)',\n {4}providerId: '(\w[\w-]*)',[\s\S]*?^ {4}allowedInRealMode: (true|false),/gm,
      ),
    ];
    assert.ok(found.length > 10);
    const onlyTests = found.filter((m) => m[3] === 'false').map((m) => `'${m[1]} ${m[2]}'`);
    const list = read('infra/server/common.sh').match(/provider_id IN \(([^)]*)\)/)[1];
    assert.deepEqual(list.match(/'[^']+'/g).sort(), onlyTests.sort());
  });
});

/** The `run:` text of each step, by its name, in order. */
const steps = [...workflow.matchAll(/^ {6}- name: (.*)\n([\s\S]*?)(?=^ {6}- |(?![\s\S]))/gm)].map(
  ([, name, body]) => {
    const [, block, line] = body.match(/^ {8}run: (?:\|\n([\s\S]*)|(.*))/m);
    return { name, run: block?.replace(/^ {10}/gm, '') ?? line };
  },
);

describe('the workflow itself', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  const [repo, bin, runner, stateFile, log] = ['repo', 'bin', 'runner', 'state.json', 'log'].map(
    (n) => join(dir, n),
  );
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commits = {};
  const state = (change) => {
    const old = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : good();
    writeFileSync(stateFile, JSON.stringify({ ...old, ...change }));
  };
  const script = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/usr/bin/env bash\nset -eu\n${text}\n`);
    chmodSync(path, 0o755);
  };

  before(() => {
    for (const d of [repo, bin, runner]) mkdirSync(d);
    cpSync(here, join(repo, 'infra/deploy'), { recursive: true });
    writeFileSync(join(repo, '.gitignore'), 'dist\nnode_modules\n');
    git('init', '-q', '-b', 'main');
    for (const tag of ['v1.0.0', 'v1.1.0']) {
      writeFileSync(join(repo, 'version'), tag);
      git('add', '-A');
      git('-c', 'commit.gpgsign=false', 'commit', '-qm', tag);
      git('-c', 'tag.gpgsign=false', 'tag', tag);
      commits[tag] = git('rev-parse', 'HEAD');
    }
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', '-b', 'side');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'side');
    git('-c', 'tag.gpgsign=false', 'tag', 'v9.0.0');
    // The build: a page that names the version.
    script(
      join(bin, 'pnpm'),
      `case "$*" in *build) app=\${2#@clinic-os/app-}; mkdir -p "apps/$app/dist"
        printf '<script src="/assets/%s-%s.js"></script>' "$app" "$(cat version)" > "apps/$app/dist/index.html" ;; esac`,
    );
    // Cloudflare: remembers the key, and a deployed folder goes live with it.
    script(
      join(repo, 'apps/api/node_modules/.bin/wrangler'),
      `echo "$*" >> '${log}'
      case "$1 $2" in
        'pages secret') cat > '${dir}/secret' ;;
        'pages project') echo 'already exists' >&2; exit 1 ;;
        'pages deploy') node -e '
          const fs = require("fs"), [file, project, secret] = process.argv.slice(1);
          const s = JSON.parse(fs.readFileSync(file, "utf8"));
          s.live[project.split("-").pop()] = { page: fs.readFileSync("dist/index.html", "utf8"), version: fs.readFileSync("dist/soma-version.txt", "utf8").trim(), key: fs.readFileSync(secret, "utf8"),
            api: JSON.parse(fs.readFileSync("wrangler.json", "utf8")).vars.API_ORIGIN };
          fs.writeFileSync(file, JSON.stringify(s));' '${stateFile}' "$4" '${dir}/secret' ;;
      esac`,
    );
    // The internet, for production.mjs.
    writeFileSync(
      join(dir, 'net.mjs'),
      `import { readFileSync } from 'node:fs';\n${world}\nglobalThis.fetch = (url, init) =>
        world(JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8')), process.env)(url, init);`,
    );
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => {
    rmSync(stateFile, { force: true });
    state({});
    writeFileSync(log, '');
    git('checkout', '-q', 'main');
  });

  /** Runs every step in order, as GitHub does. Returns the step that stopped it, and its words. */
  function release(tag, change = {}) {
    const githubEnv = join(dir, 'env');
    writeFileSync(githubEnv, '');
    let said = '';
    for (const { name, run } of steps) {
      const more = readFileSync(githubEnv, 'utf8').trim().split('\n').filter(Boolean);
      const r = spawnSync('bash', ['-e', '-c', run], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          ...env,
          API_PROXY_KEY: env.PROD_API_PROXY_KEY,
          TAG: tag,
          GITHUB_ENV: githubEnv,
          RUNNER_TEMP: runner,
          PATH: `${bin}:${process.env.PATH}`,
          NODE_OPTIONS: `--import=${join(dir, 'net.mjs')}`,
          ...Object.fromEntries(more.map((l) => l.split(/=(.*)/s))),
          ...change,
        },
      });
      said += r.stdout + r.stderr;
      if (r.status !== 0) return { stoppedAt: name, said };
    }
    return { stoppedAt: null, said };
  }
  const deployed = () => readFileSync(log, 'utf8');

  it('puts the three sites live, and going back one version is the same command', () => {
    state({ commit: commits['v1.1.0'] });
    const r = release('v1.1.0');
    assert.equal(r.stoppedAt, null, r.said);
    const { live } = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.deepEqual(Object.keys(live), ['web', 'admin', 'public']);
    for (const site of Object.values(live)) {
      assert.match(site.page, /v1\.1\.0/);
      assert.equal(site.api, env.PROD_API_ORIGIN);
      assert.equal(site.key, env.PROD_API_PROXY_KEY);
    }
    assert.equal(deployed().match(/pages deploy .*--branch main/g).length, 3);
    assert.equal(r.said.includes(env.PROD_API_PROXY_KEY), false);

    // deploy-api.sh --rollback has put the server back first.
    state({ commit: commits['v1.0.0'], tag: 'v1.0.0' });
    const back = release('v1.0.0');
    assert.equal(back.stoppedAt, null, back.said);
    assert.match(JSON.parse(readFileSync(stateFile, 'utf8')).live.web.page, /v1\.0\.0/);
  });

  it('changes nothing when the tag, the settings or the server are not right', () => {
    state({ commit: commits['v1.0.0'], tag: 'v1.0.0' });
    const stops = (tag, step, reason, change) => {
      const r = release(tag, change);
      assert.equal(r.stoppedAt, step, r.said);
      assert.match(r.said, reason);
      assert.equal(deployed(), '');
    };
    const server = 'Check that the server runs this version';
    stops('v1.1.0', server, /runs v1\.0\.0, not this version/);
    stops('v1.0.0\nx', 'Check the tag’s form'.replace('’', "'"), /must look like/);
    stops('main', "Check the tag's form", /must look like/);
    const onMain = 'Check that the tag is on main, and take that version';
    stops('v9.0.0', onMain, /not on main/);
    stops('v3.0.0', onMain, /does not exist/);
    stops('v1.0.0', 'Check the settings', /PROD_WEB_ORIGIN/, { PROD_WEB_ORIGIN: '' });
    state({ data: 'synthetic' });
    stops('v1.0.0', server, /not marked as real/);
  });

  it('is only for the owner, by hand, from main, and holds no database address', () => {
    assert.match(workflow, /^on:\n {2}workflow_dispatch:\n/m);
    assert.equal(
      /^ {2}(push|schedule|workflow_run|pull_request|workflow_call)/m.test(workflow),
      false,
    );
    for (const guard of ['github.actor ==', 'github.triggering_actor ==']) {
      assert.ok(workflow.includes(`${guard} 'AdityaEvilIncorporated'`), guard);
    }
    assert.ok(workflow.includes("github.ref == 'refs/heads/main'"));
    const secrets = [...new Set([...workflow.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))].sort();
    assert.deepEqual(secrets, [
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'PREVIEW_API_PROXY_KEY',
      'PROD_API_PROXY_KEY',
    ]);
    // A value typed by hand reaches a step only as a variable, never as part of its text.
    assert.equal(
      steps.some((s) => s.run.includes('${{')),
      false,
    );
  });
});
