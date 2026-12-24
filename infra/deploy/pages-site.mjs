/*
 * Puts a built site and a small proxy together for Cloudflare Pages (T-063), so that the browser
 * reaches the API at /api on the site's own address and sign-in cookies stay on that address.
 *
 *   node infra/deploy/pages-site.mjs <web|admin|public> <pages project> <API Worker> <folder>
 *
 * The folder then holds dist/, functions/api/[[path]].js and wrangler.json. Deploy from inside it.
 * The proxy calls the Worker through a service binding: no second address, no extra network trip.
 */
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

export function pagesConfig(project, apiWorker) {
  const services = [{ binding: 'API', service: apiWorker }];
  return {
    name: project,
    pages_build_output_dir: './dist',
    compatibility_date: '2026-12-01',
    // Only the previews of this project (deployed with --branch dev) are bound to this Worker.
    ...(apiWorker.endsWith('-preview') ? { env: { preview: { services } } } : { services }),
  };
}

export function writePagesSite(app, project, apiWorker, folder) {
  const dist = fileURLToPath(new URL(`../../apps/${app}/dist/`, import.meta.url));
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`apps/${app} is not built`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, 'functions/api'), { recursive: true });
  cpSync(dist, join(folder, 'dist'), { recursive: true });
  writeFileSync(join(folder, 'functions/api/[[path]].js'), PROXY);
  writeFileSync(
    join(folder, 'wrangler.json'),
    JSON.stringify(pagesConfig(project, apiWorker), null, 2),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, project, apiWorker, folder] = process.argv.slice(2);
  if (!['web', 'admin', 'public'].includes(app) || !project || !apiWorker || !folder) {
    process.stderr.write(
      'usage: pages-site.mjs <web|admin|public> <pages project> <API Worker> <folder>\n',
    );
    process.exit(2);
  }
  writePagesSite(app, project, apiWorker, folder);
}
