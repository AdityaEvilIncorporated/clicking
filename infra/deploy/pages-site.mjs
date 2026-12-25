/*
 * Puts a built site and a small proxy together for Cloudflare Pages (T-063), so that the browser
 * reaches the API at /api on the site's own address and sign-in cookies stay on that address.
 *
 *   node infra/deploy/pages-site.mjs <web|admin|public> <pages project> <API> <folder>
 *
 * The folder then holds dist/, functions/api/[[path]].js and wrangler.json. Deploy from inside it.
 * <API> is a Worker's name, or the https:// address of the API on our own server (T-118):
 *   - Worker: the proxy calls it through a service binding, with no second address.
 *   - Server: the proxy calls its address on the Cloudflare tunnel. The Pages project needs the
 *     secret API_PROXY_KEY, the same value as on the server, which refuses everyone else.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Runs on Cloudflare for /api/* only. Cloudflare works out the routes from the file's name. */
export const PROXY = `export function onRequest({ request, env }) {
  const url = new URL(request.url);
  // The API's own check lives at /health. Everything else keeps its address.
  if (url.pathname === '/api/health') {
    url.pathname = '/health';
    return env.API.fetch(new Request(url, request));
  }
  return env.API.fetch(request);
}
`;

/** The same for the API on our own server (apps/api/src/node-http.ts reads the three headers). */
export const SERVER_PROXY = `export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const target = new URL(env.API_ORIGIN);
  // The API's own check lives at /health. Everything else keeps its address.
  target.pathname = url.pathname === '/api/health' ? '/health' : url.pathname;
  target.search = url.search;
  const headers = new Headers(request.headers);
  headers.set('x-soma-proxy-key', env.API_PROXY_KEY);
  headers.set('x-soma-site', url.origin);
  headers.set('x-soma-visitor-ip', request.headers.get('cf-connecting-ip') ?? '');
  // The abort signal ends a live-update connection on the server when the browser leaves.
  const init = { method: request.method, headers, redirect: 'manual', signal: request.signal };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body;
  try {
    return await fetch(target, init);
  } catch {
    return Response.json({ ok: false, code: 'API_UNREACHABLE' }, { status: 502 });
  }
}
`;

const onServer = (api) => api.startsWith('https://') || api.startsWith('http://127.0.0.1:');

export function pagesConfig(project, apiWorker) {
  if (onServer(apiWorker)) {
    return {
      name: project,
      pages_build_output_dir: './dist',
      compatibility_date: '2026-12-01',
      compatibility_flags: ['enable_request_signal'],
      vars: { API_ORIGIN: new URL(apiWorker).origin },
    };
  }
  const services = [{ binding: 'API', service: apiWorker }];
  return {
    name: project,
    pages_build_output_dir: './dist',
    compatibility_date: '2026-12-01',
    // Only the previews of this project (deployed with --branch dev) are bound to this Worker.
    ...(apiWorker.endsWith('-preview') ? { env: { preview: { services } } } : { services }),
  };
}

/** Each site says which version it is, at this address, so that the release check can ask. */
export const VERSION_FILE = 'soma-version.txt';

function checkedOutCommit() {
  const cwd = fileURLToPath(new URL('.', import.meta.url));
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  } catch {
    // Not a clone, as in a test copy. The release check then says it does not know the version.
    return 'unknown';
  }
}

export function writePagesSite(app, project, apiWorker, folder) {
  const dist = fileURLToPath(new URL(`../../apps/${app}/dist/`, import.meta.url));
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`apps/${app} is not built`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, 'functions/api'), { recursive: true });
  cpSync(dist, join(folder, 'dist'), { recursive: true });
  writeFileSync(join(folder, 'dist', VERSION_FILE), `${checkedOutCommit()}\n`);
  writeFileSync(
    join(folder, 'functions/api/[[path]].js'),
    onServer(apiWorker) ? SERVER_PROXY : PROXY,
  );
  writeFileSync(
    join(folder, 'wrangler.json'),
    JSON.stringify(pagesConfig(project, apiWorker), null, 2),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, project, apiWorker, folder] = process.argv.slice(2);
  if (!['web', 'admin', 'public'].includes(app) || !project || !apiWorker || !folder) {
    process.stderr.write(
      'usage: pages-site.mjs <web|admin|public> <pages project> <API> <folder>\n',
    );
    process.exit(2);
  }
  writePagesSite(app, project, apiWorker, folder);
}
