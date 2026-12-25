import { execFile } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { promisify } from 'node:util';

/*
 * The sites as visitors get them (T-059): built, and served with the headers of their own
 * `_headers` file, as Cloudflare Pages does. The dev server can't be used for this, because it
 * needs inline scripts that the built pages don't have.
 */
const ROOT = join(import.meta.dirname, '../../..');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

export type Site = 'web' | 'admin' | 'public';

/** Builds a site into a folder of its own, next to nothing that a deploy would send. */
export async function buildSite(site: Site): Promise<string> {
  const outDir = join(ROOT, 'test-results/built', site);
  await promisify(execFile)(
    'pnpm',
    ['exec', 'vite', 'build', '--outDir', outDir, '--emptyOutDir'],
    {
      cwd: join(ROOT, 'apps', site),
    },
  );
  return outDir;
}

/** The headers of the one rule in `_headers`, which is for every address. */
export function pageHeaders(folder: string): Record<string, string> {
  const lines = readFileSync(join(folder, '_headers'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() && !line.startsWith('#'));
  if (lines.shift() !== '/*') throw new Error('expected one rule, for /*');
  return Object.fromEntries(
    lines.map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
    }),
  );
}

export async function serveSite(
  folder: string,
  port = 0,
): Promise<{ url: string; server: Server }> {
  const headers = pageHeaders(folder);
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname.startsWith('/api/')) return res.writeHead(404).end();
    const asked = join(folder, normalize(decodeURIComponent(pathname)));
    // Cloudflare Pages sends index.html for an address without a file.
    const file = existsSync(asked) && statSync(asked).isFile() ? asked : join(folder, 'index.html');
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { ...headers, 'content-type': type });
    return createReadStream(file).pipe(res);
  });
  await new Promise<void>((done) => server.listen(port, 'localhost', done));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}
