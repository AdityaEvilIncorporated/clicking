import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { base } from './index.js';
import { dockOf, targetDock } from './dock-isolation.js';

// The fixture folder acts as a repo root that contains docks/alpha and docks/beta.
const fixtureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

const eslint = new ESLint({
  cwd: fixtureRoot,
  overrideConfigFile: true,
  // typescript-eslint's config type lags ESLint 10's; the runtime shape is identical.
  overrideConfig: base as unknown as ESLint.Options['overrideConfig'],
});

async function crossDockErrors(rel: string) {
  const [result] = await eslint.lintFiles([path.join(fixtureRoot, rel)]);
  return (result?.messages ?? []).filter((m) => m.ruleId === 'clinic-os/dock-isolation');
}

describe('clinic-os/dock-isolation', () => {
  it('fails when docks/alpha imports docks/beta by relative path', async () => {
    const errors = await crossDockErrors('docks/alpha/bad-relative.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.severity).toBe(2);
    expect(errors[0]?.message).toContain("Dock 'alpha' must not import dock 'beta'");
  });

  it('fails when a dock re-exports another dock package', async () => {
    expect(await crossDockErrors('docks/alpha/bad-package.ts')).toHaveLength(1);
  });

  it('fails on a dynamic import of another dock', async () => {
    expect(await crossDockErrors('docks/alpha/bad-dynamic.ts')).toHaveLength(1);
  });

  it('allows same-dock and shared-package imports', async () => {
    expect(await crossDockErrors('docks/alpha/good.ts')).toHaveLength(0);
  });

  it('resolves dock ids from paths and specifiers', () => {
    expect(dockOf('docks/a/ui/x.ts')).toBe('a');
    expect(dockOf('packages/station/x.ts')).toBeNull();
    const root = '/repo';
    expect(targetDock('../b/x', '/repo/docks/a/y.ts', root)).toBe('b');
    expect(targetDock('docks/b/x', '/repo/docks/a/y.ts', root)).toBe('b');
    expect(targetDock('@clinic-os/dock-b', '/repo/docks/a/y.ts', root)).toBe('b');
    expect(targetDock('@clinic-os/station', '/repo/docks/a/y.ts', root)).toBeNull();
    expect(targetDock('./z', '/repo/docks/a/y.ts', root)).toBe('a');
  });
});
