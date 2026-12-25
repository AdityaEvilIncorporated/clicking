import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// T-058: a user must never read an old name. Text in code comments, package names, the repo
// name and the dev-only clips folder path are allowed. This scans every source file that can
// reach a user (screens, emails, messages, printed pages, page titles).

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const roots = ['apps', 'docks', 'packages'];
const oldName = /Clinic OS|ClinicOS|SOMA-OS|anatomtech/;
// The dev recorder names a folder on the developer's own machine (the bake-off CLI reads it).
const allowedFiles = new Set(['apps/web/src/pages/DevRecorderPage.tsx']);
const skipDir = new Set(['node_modules', 'dist', 'e2e', 'fixtures', 'locked', '__tests__']);

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!skipDir.has(name)) walk(full, out);
      continue;
    }
    if (!/\.(tsx?|html)$/.test(name)) continue;
    if (/\.(test|spec)\.tsx?$/.test(name)) continue;
    out.push(full);
  }
}

function userVisibleHits(): string[] {
  const files: string[] = [];
  for (const r of roots) walk(join(root, r), files);
  const hits: string[] = [];
  for (const file of files) {
    const rel = relative(root, file).split('\\').join('/');
    if (allowedFiles.has(rel)) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const t = line.trim();
        // Code comments may keep old names. Only text a user can read is checked.
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
        if (oldName.test(line)) hits.push(`${rel}:${i + 1}: ${t.slice(0, 120)}`);
      });
  }
  return hits;
}

describe('brand names (T-058)', () => {
  it('no old name appears in text a user can read', () => {
    expect(userVisibleHits()).toEqual([]);
  });

  it('the logo files in designs/soma/logo match the mark drawn in the shared component', () => {
    const light = readFileSync(join(root, 'designs/soma/logo/soma-light.svg'), 'utf8');
    const dark = readFileSync(join(root, 'designs/soma/logo/soma-dark.svg'), 'utf8');
    const src = readFileSync(join(here, 'soma/Logo.tsx'), 'utf8');
    expect(light).toContain('M82 126A56 56 0 0 1 194 126Z');
    expect(dark).toContain('M82 126A56 56 0 0 1 194 126Z');
    expect(src).toContain('M82 126A56 56 0 0 1 194 126Z');
    expect(src).toContain('M174 130A56 56 0 0 1 62 130Z');
  });
});
