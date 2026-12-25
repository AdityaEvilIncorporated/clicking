/*
 * The checks around the production release (T-139). deploy-production.yml runs them in this order:
 *
 *   node infra/deploy/production.mjs settings          are all names and addresses there, and right?
 *   node infra/deploy/production.mjs server <commit>   does the server run this very version, with
 *                                                      real data, for these sites, behind this key?
 *   node infra/deploy/production.mjs sites <commit>    after the deploy: the same through each site's
 *                                                      own address, down to both databases
 *
 *   node infra/deploy/production.mjs daily             once a day, from backup-check.yml: is each site let
 *                                                      through to the API and its databases, and
 *                                                      has the server room on its disk?
 *
 *   node infra/deploy/production.mjs preview <commit>  for deploy-preview.yml, before it publishes: the
 *                                                      test server, on the sites' own version
 *
 * Nothing is changed here, and no key is ever printed. The server is updated by the owner only
 * (infra/server/deploy-api.sh), and it takes no version whose table changes are not in.
 */
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { VERSION_FILE } from './pages-site.mjs';

/** The sites in the order the server names them (siteOrigins in apps/api/src/env.ts). */
export const SITES = [
  { app: 'web', variable: 'PROD_WEB_ORIGIN' },
  { app: 'admin', variable: 'PROD_ADMIN_ORIGIN' },
  { app: 'public', variable: 'PROD_PUBLIC_ORIGIN' },
];

function isLiveOrigin(value) {
  if (!value || !URL.canParse(value)) return false;
  const { origin, protocol, hostname } = new URL(value);
  return (
    origin === value &&
    protocol === 'https:' &&
    hostname.includes('.') &&
    !/(^|\.)(pages\.dev|workers\.dev|localhost|test|example|invalid)$|^[\d.]+$/.test(hostname)
  );
}

/** What is missing or wrong, by name. Never a value. */
export function settingsProblems(env) {
  const problems = [];
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'PROD_API_PROXY_KEY']) {
    if (!env[name]) problems.push(`the secret ${name} is missing`);
  }
  if (env.PROD_API_PROXY_KEY && env.PROD_API_PROXY_KEY === env.PREVIEW_API_PROXY_KEY) {
    problems.push('PROD_API_PROXY_KEY is the test site’s key');
  }
  const origins = ['PROD_API_ORIGIN', ...SITES.map((s) => s.variable)];
  for (const name of origins) {
    if (!isLiveOrigin(env[name])) problems.push(`the variable ${name} is not a live address`);
  }
  const given = origins.map((name) => env[name]).filter(Boolean);
  if (new Set(given).size < given.length) problems.push('two of the four addresses are the same');
  return problems;
}

async function ask(url, { get, headers = {} }) {
  try {
    const reply = await get(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    const text = await reply.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // A page, not JSON.
    }
    return { status: reply.status, text, json };
  } catch {
    return { status: 0, text: '', json: null };
  }
}

function versionProblem(reply, commit, env) {
  const v = reply.json;
  if (reply.status !== 200 || !v?.commit) return `it does not say its version (${reply.status})`;
  if (v.commit !== commit) {
    return `it runs ${v.tag || v.commit.slice(0, 10)}, not this version. Run infra/server/migrate.sh, then infra/server/deploy-api.sh`;
  }
  if (v.data !== 'real')
    return 'its data is not marked as real, so nothing is released. Before anything else read docs/DEPLOY.md, "The very first release". If clinics already work here, change nothing and ask for help';
  if (SITES.some((s, i) => v.sites?.[i] !== env[s.variable])) {
    return `it serves other sites (${(v.sites ?? []).join(', ')})`;
  }
  return null;
}

/** Why the release must stop before anything changes, or null. */
export async function serverProblem(env, commit, get = fetch) {
  const api = env.PROD_API_ORIGIN;
  const health = await ask(`${api}/health`, { get });
  if (health.json?.ok !== true) return `the API at ${api} is not well (${health.status})`;
  const version = (key) =>
    ask(`${api}/api/version`, {
      get,
      headers: {
        'x-soma-site': env.PROD_WEB_ORIGIN,
        ...(key ? { 'x-soma-proxy-key': key, 'x-soma-release-key': key } : {}),
      },
    });
  for (const [whose, key] of [
    ['no key', ''],
    ['the test site’s key', env.PREVIEW_API_PROXY_KEY],
  ]) {
    if (key === undefined) continue;
    const { status } = await version(key);
    if (status !== 403) return `the server must refuse a caller with ${whose}, but said ${status}`;
  }
  const mine = await version(env.PROD_API_PROXY_KEY);
  if (mine.status === 403) {
    return 'the server refuses PROD_API_PROXY_KEY. Copy it again: infra/server/proxy-key.sh';
  }
  return versionProblem(mine, commit, env);
}

/**
 * Why the test sites may not be put in front of this server, or null. New sites on an older API
 * showed a blank page, so both must be the same version.
 */
export async function previewProblem(env, commit, get = fetch) {
  const api = env.PREVIEW_API_ORIGIN;
  const stop = 'Remove the variable PREVIEW_API_ORIGIN: the test site then uses its own Worker';
  if (api === env.PROD_API_ORIGIN) return `${api} is the live server. ${stop}`;
  const key = env.PREVIEW_API_PROXY_KEY;
  const headers = { 'x-soma-proxy-key': key, 'x-soma-release-key': key };
  const { status, json } = await ask(`${api}/api/version`, { get, headers });
  if (status === 403)
    return `the server refuses the test site’s key, as the live one must. ${stop}`;
  if (json?.data === 'real') return `the server holds real data. ${stop}`;
  const update = `Nothing was published. On your computer run: git fetch && git checkout ${commit} && pnpm install --frozen-lockfile && infra/server/migrate.sh && infra/server/deploy-api.sh. Then start this again`;
  // 404: the API is from before it could tell its version.
  if (status === 404) return `the API on the server is older than these sites. ${update}`;
  if (status !== 200 || !json?.commit) return `the server did not say its version (${status})`;
  if (json.commit !== commit) {
    return `the API on the server is another version (${json.commit.slice(0, 10)}) than these sites (${commit.slice(0, 10)}). ${update}`;
  }
  return null;
}

/** The program files a page loads. Their names change with every change in them. */
const filesOf = (page) => page.match(/\/assets\/[\w.-]+/g) ?? [];

/** A clinic that can't exist. 404: the API asked its database and got an answer. */
const NO_CLINIC = '/api/public/book/deploy-check/info';

/** What is wrong at one site's own address, or null. `page` is the index.html just deployed. */
export async function siteProblem({ app, variable }, page, env, commit, get = fetch) {
  const site = env[variable];
  const root = await ask(`${site}/`, { get });
  if (root.status !== 200) return `${app}: ${site} does not open (${root.status})`;
  const files = filesOf(page);
  if (files.length === 0) throw new Error(`apps/${app} is not built`);
  if (files.some((f) => !root.text.includes(f)))
    return `${app}: ${site} still shows another version`;
  // The page's files can look alike between two versions, so the site is asked for its own.
  const own = await ask(`${site}/${VERSION_FILE}`, { get });
  if (own.status !== 200 || own.text.trim() !== commit) {
    return `${app}: ${site} still shows another version`;
  }
  const health = await ask(`${site}/api/health`, { get });
  if (health.json?.ok !== true) return `${app}: its /api/health is not well (${health.status})`;
  // Our own key: the site adds it to every visitor's call, so the caller must know it too.
  const headers = { 'x-soma-release-key': env.PROD_API_PROXY_KEY };
  const problem = versionProblem(await ask(`${site}/api/version`, { get, headers }), commit, env);
  if (problem) return `${app}: ${problem}`;
  const book = await ask(`${site}${NO_CLINIC}`, { get });
  if (book.status !== 404) return `${app}: the API cannot use its database (${book.status})`;
  return null;
}

/**
 * The daily check (T-141): does each site still get through to the API and its databases? Asks the
 * way a visitor does, with no key: a site adds its own. /api/health alone can't tell, because the
 * server answers that one without the site's key, so it stays well while every page is refused.
 */
export async function dailyProblems(env, { get = fetch, tries = 3, wait = 30_000 } = {}) {
  const problems = [];
  let through;
  for (const { app, variable } of SITES) {
    const site = env[variable];
    let problem;
    for (let n = 0; n < tries; n += 1) {
      if (n > 0) await sleep(wait);
      const root = await ask(`${site}/`, { get });
      const health = await ask(`${site}/api/health`, { get });
      const book = await ask(`${site}${NO_CLINIC}`, { get });
      if (root.status !== 200) problem = `${site} does not open (${root.status})`;
      else if (health.json?.ok !== true) problem = `/api/health is not well (${health.status})`;
      else if (book.status === 403) {
        problem = `the server refuses this site (403), so nobody can work with it. The site and the server have different keys: docs/BACKUPS.md, "The server is gone"`;
      } else if (book.status !== 404 || book.json?.code !== 'CLINIC_NOT_FOUND') {
        problem = `the API cannot use its database (${book.status})`;
      } else problem = null;
      if (!problem) break;
    }
    if (problem) problems.push(`${app}: ${problem}`);
    else through ??= site;
  }
  // One server, so one site that gets through is enough. The database refuses payments and
  // prescriptions once the disk is full, while everything else still looks well.
  if (through) {
    const disk = (await ask(`${through}/api/health?disk`, { get })).json?.disk;
    if (disk === 'filling') {
      problems.push(
        'server: its disk is over 80% full. Once it is full, payments and prescriptions are refused. See what fills it: sudo soma-check, then df -h / and du -xh --max-depth=2 /var | sort -h | tail',
      );
    } else if (disk !== 'ok') {
      problems.push('server: it does not say how full its disk is. Run sudo soma-check there');
    }
  }
  return problems;
}

/** A new version takes a moment to reach every Cloudflare site, so each one gets several tries. */
export async function sitesProblems(
  pages,
  env,
  commit,
  { get = fetch, tries = 12, wait = 10_000 } = {},
) {
  const problems = [];
  for (const site of SITES) {
    let problem;
    for (let n = 0; n < tries; n += 1) {
      if (n > 0) await sleep(wait);
      problem = await siteProblem(site, pages[site.app], env, commit, get);
      if (!problem) break;
    }
    if (problem) problems.push(problem);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, commit] = process.argv.slice(2);
  let problems;
  if (mode === 'settings') {
    problems = settingsProblems(process.env);
  } else if (mode === 'daily') {
    problems = await dailyProblems(process.env);
  } else if (mode === 'server' && commit) {
    problems = [await serverProblem(process.env, commit)].filter(Boolean);
  } else if (mode === 'preview' && commit) {
    problems = [await previewProblem(process.env, commit)].filter(Boolean);
  } else if (mode === 'sites' && commit) {
    const pages = Object.fromEntries(
      SITES.map(({ app }) => [
        app,
        readFileSync(new URL(`../../apps/${app}/dist/index.html`, import.meta.url), 'utf8'),
      ]),
    );
    problems = await sitesProblems(pages, process.env, commit);
  } else {
    process.stderr.write(
      'usage: production.mjs settings|daily|preview <commit>|server <commit>|sites <commit>\n',
    );
    process.exit(2);
  }
  for (const p of problems) process.stdout.write(`::error::${p}\n`);
  if (problems.length > 0) process.exit(1);
  process.stdout.write(`ok: ${mode}\n`);
}
