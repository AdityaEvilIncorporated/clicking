import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createDock,
  dockFiles,
  listDocks,
  namesFor,
  renderRegistries,
  REPO_ROOT,
  staleRegistries,
  validateId,
} from './lib.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'dock-new-'));
mkdirSync(path.join(tmp, 'docks'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const REQUIRED = [
  'manifest.ts',
  'api/index.ts',
  'ui/index.ts',
  'ui/Locked.tsx',
  'ui/Skeleton.tsx',
  'db/catalog.sql',
  'db/migrations/0001_init.sql',
  'db/seed.sql',
  'tests/isolation.db.test.ts',
  'README.md',
];

describe('pnpm dock:new', () => {
  it('rejects bad ids', () => {
    for (const bad of ['Hello', 'hello_dock', '-x', 'x-', 'a--b', '1abc', 'sdk', 'a'.repeat(41)]) {
      expect(validateId(bad)).not.toBeNull();
    }
    expect(validateId('reception-queue')).toBeNull();
  });

  it('generates the full dock layout with a dk_ table, RLS and an isolation test', () => {
    const { files } = createDock(tmp, 'demo-notes', { tier: 'v1' });
    for (const f of REQUIRED) expect(files).toContain(`docks/demo-notes/${f}`);
    const dir = path.join(tmp, 'docks/demo-notes');
    const sql = readFileSync(path.join(dir, 'db/migrations/0001_init.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE dk_demo_notes_items');
    expect(sql).toContain('clinic_id   uuid NOT NULL');
    expect(sql).toContain(
      "SELECT app.enable_dock_rls('public.dk_demo_notes_items', 'demo-notes');",
    );
    expect(readFileSync(path.join(dir, 'ui/Locked.tsx'), 'utf8')).toContain('LockedFeatureCard');
    expect(readFileSync(path.join(dir, 'ui/Skeleton.tsx'), 'utf8')).toContain('TableSkeleton');
    expect(readFileSync(path.join(dir, 'ui/index.ts'), 'utf8')).toContain(
      "() => import('./DemoNotesPage')",
    );
    expect(readFileSync(path.join(dir, 'manifest.ts'), 'utf8')).toContain("tier: 'v1'");
    expect(listDocks(tmp)).toEqual(['demo-notes']);
  });

  it('refuses to overwrite an existing dock or use an unknown tier', () => {
    expect(() => createDock(tmp, 'demo-notes')).toThrow(/already exists/);
    expect(() => createDock(tmp, 'other', { tier: 'gold' })).toThrow(/tier/);
    expect(existsSync(path.join(tmp, 'docks/other'))).toBe(false);
  });

  it('renders registries that import every dock by package name', () => {
    const { server, web } = renderRegistries(['a-dock', 'b-dock']);
    expect(server).toContain("from '@clinic-os/dock-a-dock/api'");
    expect(server).toContain("from '@clinic-os/dock-b-dock/manifest'");
    expect(web).toContain("import { ui as d1u } from '@clinic-os/dock-b-dock/ui'");
    expect(web).not.toContain('/api');
  });

  it('the committed hello-dock is unmodified generator output, and registries are current', () => {
    const files = dockFiles(namesFor('hello-dock', 'Hello dock'), {
      tier: 'shell',
      description:
        'Sample dock proving the dock framework: lazy page, gated API, RLS-isolated table.',
    });
    for (const [rel, body] of Object.entries(files)) {
      expect(readFileSync(path.join(REPO_ROOT, 'docks/hello-dock', rel), 'utf8'), rel).toBe(body);
    }
    expect(staleRegistries(REPO_ROOT)).toEqual([]);
  });
});
