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

interface HeaderRule {
  pattern: string;
  entries: Array<{ name: string; value: string; remove: boolean }>;
}

function parseHeaderRules(folder: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  let current: HeaderRule | null = null;
  for (const raw of readFileSync(join(folder, '_headers'), 'utf8').split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!raw.startsWith(' ') && !raw.startsWith('\t')) {
      current = { pattern: trimmed, entries: [] };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (trimmed.startsWith('!')) {
      const name = trimmed.slice(1).trim();
      if (name) current.entries.push({ name, value: '', remove: true });
      continue;
    }
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    current.entries.push({
      name: trimmed.slice(0, colon).trim(),
      value: trimmed.slice(colon + 1).trim(),
      remove: false,
    });
  }
  return rules;
}

function matchesPattern(pattern: string, pathname: string): boolean {
  if (pattern === '/*') return true;
  if (pattern.endsWith('*')) return pathname.startsWith(pattern.slice(0, -1));
  return pathname === pattern;
}

/** The headers of the `/*` rule in `_headers`, which is for every address. */
export function pageHeaders(folder: string): Record<string, string> {
  const rule = parseHeaderRules(folder).find((r) => r.pattern === '/*');
  if (!rule) throw new Error('expected a rule for /*');
  return Object.fromEntries(rule.entries.filter((e) => !e.remove).map((e) => [e.name, e.value]));
}

/**
 * The headers Cloudflare Pages sends for `pathname`. A header set by two matching rules is sent
 * with both values, unless the later rule removes the first with `! Header`.
 */
export function pageHeadersFor(folder: string, pathname: string): Record<string, string> {
  const out = new Map<string, { name: string; value: string }>();
  for (const rule of parseHeaderRules(folder)) {
    if (!matchesPattern(rule.pattern, pathname)) continue;
    for (const entry of rule.entries) if (entry.remove) out.delete(entry.name.toLowerCase());
    for (const entry of rule.entries) {
      if (entry.remove) continue;
      const key = entry.name.toLowerCase();
      const before = out.get(key);
      out.set(key, {
        name: entry.name,
        value: before ? `${before.value}, ${entry.value}` : entry.value,
      });
    }
  }
  return Object.fromEntries([...out.values()].map((e) => [e.name, e.value]));
}

export async function serveSite(
  folder: string,
  port = 0,
): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname.startsWith('/api/')) return res.writeHead(404).end();
    const asked = join(folder, normalize(decodeURIComponent(pathname)));
    // Cloudflare Pages sends index.html for an address without a file.
    const file = existsSync(asked) && statSync(asked).isFile() ? asked : join(folder, 'index.html');
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    const headers = pageHeadersFor(folder, pathname);
    res.writeHead(200, { ...headers, 'content-type': type });
    return createReadStream(file).pipe(res);
  });
  await new Promise<void>((done) => server.listen(port, 'localhost', done));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}
