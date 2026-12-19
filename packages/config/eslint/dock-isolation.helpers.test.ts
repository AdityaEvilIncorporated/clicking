import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import plugin, { dockOf, targetDock } from './dock-isolation.js';

// Extra unit tests for the dock-isolation helpers and rule (T-002 sub-job).
// The fixture-based tests in dock-isolation.test.ts cover the real ESLint config;
// these cover edge cases with plain paths and an in-memory Linter.

const ROOT = '/repo';
const FROM = '/repo/docks/a/src/y.ts';

describe('dockOf', () => {
  it('returns the dock id for files inside docks/<id>/', () => {
    expect(dockOf('docks/a/x.ts')).toBe('a');
    expect(dockOf('docks/reception-queue/ui/deep/x.tsx')).toBe('reception-queue');
  });

  it('returns null outside docks/ or for paths that are not inside a dock', () => {
    expect(dockOf('docks')).toBeNull();
    expect(dockOf('docks/a')).toBeNull();
    expect(dockOf('docks//x.ts')).toBeNull();
    expect(dockOf('src/docks/a/x.ts')).toBeNull();
    expect(dockOf('apps/web/src/docks/a/x.ts')).toBeNull();
    expect(dockOf('dockside/a/x.ts')).toBeNull();
    expect(dockOf('')).toBeNull();
  });
});

describe('targetDock', () => {
  it('reads dock packages, including subpaths', () => {
    expect(targetDock('@clinic-os/dock-b', FROM, ROOT)).toBe('b');
    expect(targetDock('@clinic-os/dock-b/events', FROM, ROOT)).toBe('b');
  });

  it('treats @clinic-os/dock-sdk as a shared package, not a dock', () => {
    expect(targetDock('@clinic-os/dock-sdk', FROM, ROOT)).toBeNull();
    expect(targetDock('@clinic-os/dock-sdk/manifest', FROM, ROOT)).toBeNull();
  });

  it('ignores shared packages and bare npm specifiers', () => {
    expect(targetDock('@clinic-os/schemas', FROM, ROOT)).toBeNull();
    expect(targetDock('@clinic-os/ui', FROM, ROOT)).toBeNull();
    expect(targetDock('react', FROM, ROOT)).toBeNull();
    expect(targetDock('docksy/x', FROM, ROOT)).toBeNull();
  });

  it('resolves relative specifiers against the importing file', () => {
    expect(targetDock('../../b/x', FROM, ROOT)).toBe('b');
    expect(targetDock('./z', FROM, ROOT)).toBe('a');
    expect(targetDock('../lib/z', FROM, ROOT)).toBe('a');
    expect(targetDock('../../../packages/station/x', FROM, ROOT)).toBeNull();
  });

  it('returns null for relative paths that escape the repo root', () => {
    expect(targetDock('../../../../outside/docks/b/x', FROM, ROOT)).toBeNull();
  });

  it('handles absolute paths inside and outside the root', () => {
    expect(targetDock('/repo/docks/c/z', FROM, ROOT)).toBe('c');
    expect(targetDock('/repo/packages/ui/z', FROM, ROOT)).toBeNull();
    expect(targetDock('/elsewhere/docks/c/z', FROM, ROOT)).toBeNull();
  });

  it('handles root-anchored docks/ specifiers and @/ or ~/ aliases', () => {
    expect(targetDock('docks/b/x', FROM, ROOT)).toBe('b');
    expect(targetDock('@/docks/b/x', FROM, ROOT)).toBe('b');
    expect(targetDock('~/docks/b/x', FROM, ROOT)).toBe('b');
  });

  it('returns null for the bare docks/ folder', () => {
    expect(targetDock('/repo/docks', FROM, ROOT)).toBeNull();
  });
});

describe('dock-isolation rule (in-memory Linter)', () => {
  const linter = new Linter({ cwd: ROOT });
  const config: Linter.Config[] = [
    {
      files: ['**/*.js'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
      plugins: { 'clinic-os': plugin },
      rules: { 'clinic-os/dock-isolation': 'error' },
    },
  ];

  function crossDock(code: string, filename = '/repo/docks/a/src/y.js') {
    return linter
      .verify(code, config, { filename })
      .filter((m) => m.ruleId === 'clinic-os/dock-isolation');
  }

  it('reports static imports, re-exports and export-all of another dock', () => {
    expect(crossDock("import x from '../../b/x.js';")).toHaveLength(1);
    expect(crossDock("export { x } from '@clinic-os/dock-b';")).toHaveLength(1);
    expect(crossDock("export * from 'docks/b/index.js';")).toHaveLength(1);
  });

  it('reports dynamic import and require() of another dock', () => {
    expect(crossDock("await import('@clinic-os/dock-b');")).toHaveLength(1);
    expect(crossDock("const b = require('../../b/x.js');")).toHaveLength(1);
  });

  it('names both docks in the message', () => {
    const [msg] = crossDock("import x from '@clinic-os/dock-b';");
    expect(msg?.message).toBe(
      "Dock 'a' must not import dock 'b'. Use event_outbox events or capability('...') instead.",
    );
    expect(msg?.severity).toBe(2);
  });

  it('allows same-dock, shared-package and local exports', () => {
    expect(crossDock("import x from './z.js';")).toHaveLength(0);
    expect(crossDock("import { Rx } from '@clinic-os/schemas';")).toHaveLength(0);
    expect(crossDock("import { defineDock } from '@clinic-os/dock-sdk';")).toHaveLength(0);
    expect(crossDock('export const n = 1;')).toHaveLength(0);
    expect(crossDock("const p = 'docks/b'; await import(p);")).toHaveLength(0);
    expect(crossDock("const r = require; r('../../b/x.js');")).toHaveLength(0);
  });

  it('ignores files outside docks/', () => {
    expect(crossDock("import x from '@clinic-os/dock-b';", '/repo/apps/web/src/x.js')).toHaveLength(
      0,
    );
  });

  it('counts each offending import separately', () => {
    const code = "import b from '@clinic-os/dock-b';\nimport c from '@clinic-os/dock-c';";
    expect(crossDock(code).map((m) => m.line)).toEqual([1, 2]);
  });
});
