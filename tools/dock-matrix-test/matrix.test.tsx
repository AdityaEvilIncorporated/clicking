import {
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
  type DockEnv,
  type DockServerModule,
} from '@clinic-os/dock-sdk/server';
import { defineDockUi, DockProvider, type DockUi } from '@clinic-os/dock-sdk/react';
import { StationShell } from '@clinic-os/station/web';
import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../apps/api/src/index';
import { serverDocks } from '../../apps/api/src/docks.gen';
import { App } from '../../apps/web/src/App';
import { webDocks } from '../../apps/web/src/docks.gen';
import { dockCombinations } from './matrix';

/*
 * tools/dock-matrix-test (T-006, AGENTS A3 "dock combination matrix"). Boots the real API app and
 * the real web app with the real dock registries (apps/*\/src/docks.gen.ts) for every combination
 * (all on, all off, each alone) and smoke-tests each dock's API route, page and sidebar entry.
 * A fixture dock that lives only in this test makes sure docks never leak into each other even
 * while the repo has a single real dock.
 */

const ctx = {
  userId: '00000000-0000-4000-8000-00000000e001',
  clinicId: '00000000-0000-4000-8000-00000000e0c1',
};

// ── Fixture dock (test-only; not in docks/) ──
const fixtureManifest = defineManifest({
  id: 'matrix-fixture',
  name: 'Matrix fixture',
  version: '0.0.1',
  tier: 'shell',
  description: 'Test-only dock for the matrix.',
  routes: [{ path: '/matrix-fixture', title: 'Matrix fixture' }],
  sidebar: [{ label: 'Matrix fixture', path: '/matrix-fixture', icon: 'flask-conical' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: [],
  meters: [],
});
const fixtureServer: DockServerModule = {
  manifest: fixtureManifest,
  settings: defineSettings(z.object({})),
  api: defineDockApi(fixtureManifest, (r) => {
    r.get('/', (c) => c.json({ dock: 'matrix-fixture', ok: true }));
  }),
};
const fixtureUi = defineDockUi(fixtureManifest, {
  routes: {
    '/matrix-fixture': async () => ({
      default: () => <section data-dock-page="matrix-fixture">fixture page</section>,
    }),
  },
  slots: {},
  Locked: () => <p>Matrix fixture is not active</p>,
  Skeleton: () => <p>loading</p>,
});

const allServer = [...serverDocks, fixtureServer];
const ids = allServer.map((d) => d.manifest.id);

/** Wraps every route loader in a spy, so we can prove what was (not) downloaded. */
function spied(docks: readonly DockUi[]) {
  const spies = new Map<string, ReturnType<typeof vi.fn>>();
  const wrapped = docks.map((d) => ({
    ...d,
    routes: Object.fromEntries(
      Object.entries(d.routes).map(([path, loader]) => {
        const spy = vi.fn(loader);
        spies.set(path, spy);
        return [path, spy];
      }),
    ),
  }));
  return { wrapped, spies };
}

async function html(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

function apiFor(enabled: string[]) {
  return createApp({
    docks: allServer,
    entitlements: createStaticEntitlements({ enabled }),
    auth: async (c, next) => {
      c.set('clinic', ctx);
      await next();
    },
  });
}

describe('dock registry', () => {
  it('lists hello-dock on both server and web, with matching manifests', () => {
    expect(serverDocks.map((d) => d.manifest.id)).toContain('hello-dock');
    expect(webDocks.map((d) => d.manifest.id)).toEqual(serverDocks.map((d) => d.manifest.id));
    webDocks.forEach((w, i) => expect(w.manifest).toEqual(serverDocks[i]?.manifest));
  });
});

describe.each(dockCombinations(ids))('dock matrix: $name', ({ enabled }) => {
  const on = new Set(enabled);

  it('API: each dock route is 200 when on and 403 when off; /api/docks reports the set', async () => {
    const app = apiFor(enabled);
    for (const id of ids) {
      const res = await app.request(`/api/d/${id}`);
      expect(res.status, id).toBe(on.has(id) ? 200 : 403);
    }
    const listed = (await (await app.request('/api/docks')).json()) as { enabled: string[] };
    expect([...listed.enabled].sort()).toEqual([...enabled].sort());
    expect((await app.request('/health')).status).toBe(200);
  });

  it('web: sidebar shows only enabled docks; pages load lazily only when on', async () => {
    const { wrapped, spies } = spied([...webDocks, fixtureUi]);
    for (const d of wrapped) {
      const id = d.manifest.id;
      for (const route of d.manifest.routes) {
        const out = await html(
          <DockProvider docks={wrapped} enabled={enabled}>
            <StationShell path={route.path} />
          </DockProvider>,
        );
        // Sidebar: exactly the enabled docks' items.
        for (const other of wrapped) {
          const label = `data-dock="${other.manifest.id}"`;
          // Unbuilt docks have no menu entry (T-104).
          if (on.has(other.manifest.id) && other.manifest.sidebar.length > 0)
            expect(out, `${id} sidebar`).toContain(label);
          else expect(out, `${id} sidebar`).not.toContain(label);
        }
        if (on.has(id)) {
          expect(out).toContain(`data-dock-page="${id}"`);
          expect(out).not.toContain('is not active');
        } else {
          expect(out).toContain(`${d.manifest.name} is not active`);
          expect(out).not.toContain(`data-dock-page="${id}"`);
        }
        expect(spies.get(route.path)?.mock.calls.length ?? 0, route.path).toBe(on.has(id) ? 1 : 0);
        spies.get(route.path)?.mockClear();
      }
    }
  });

  it('web App boots on each real dock route with this combination', async () => {
    for (const d of webDocks) {
      for (const route of d.manifest.routes) {
        const out = await html(<App initialPath={route.path} enabledDocks={enabled} />);
        expect(out).toContain(on.has(d.manifest.id) ? 'data-dock-page' : 'is not active');
      }
    }
    expect(await html(<App initialPath="/" enabledDocks={enabled} />)).toContain('Opening Soma');
  });
});

describe('dock matrix: fail-closed defaults', () => {
  it('the API without auth answers 401 on every dock route', async () => {
    const app = createApp({
      docks: allServer,
      entitlements: createStaticEntitlements({ enabled: ids }),
    });
    for (const id of ids) expect((await app.request(`/api/d/${id}`)).status).toBe(401);
  });

  it('the default API (no DATABASE_URL, no auth) never opens a dock', async () => {
    const app = createApp();
    for (const d of serverDocks) {
      expect([401, 403]).toContain((await app.request(`/api/d/${d.manifest.id}`)).status);
    }
  });

  it('an unknown dock path is 404, not routed to another dock', async () => {
    expect((await apiFor(ids).request('/api/d/no-such-dock')).status).toBe(404);
  });
});

// Hono's env type is used above through createApp's auth option.
export type { DockEnv };
