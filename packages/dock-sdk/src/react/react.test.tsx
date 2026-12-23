import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';
import { baseManifest } from '../test-fixtures';
import {
  defineDockUi,
  DockProvider,
  DockRoute,
  DockSlot,
  sidebarItems,
  type DockLoader,
} from './index';

async function html(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

function makeUi() {
  const page = vi.fn<DockLoader>(async () => ({ default: () => <p>demo page</p> }));
  const pane = vi.fn<DockLoader>(async () => ({ default: () => <p>demo pane</p> }));
  const ui = defineDockUi(baseManifest, {
    routes: { '/demo-dock': page },
    slots: { 'consult.right-pane': pane },
    Locked: ({ requested, onRequest }) => (
      <p>{`locked ${requested ? 'requested' : 'not-requested'} ${onRequest ? 'can-request' : ''}`}</p>
    ),
    Skeleton: () => <p>skeleton</p>,
  });
  return { ui, page, pane };
}

describe('dock UI (port 2)', () => {
  it('a disabled dock shows its lock card and never calls the page loader', async () => {
    const { ui, page } = makeUi();
    const out = await html(
      <DockProvider
        docks={[ui]}
        enabled={[]}
        onRequestDock={() => undefined}
        requested={['demo-dock']}
      >
        <DockRoute path="/demo-dock" />
      </DockProvider>,
    );
    expect(out).toContain('locked requested can-request');
    expect(page).not.toHaveBeenCalled();
  });

  it('an enabled dock lazy-loads its page once', async () => {
    const { ui, page } = makeUi();
    const out = await html(
      <DockProvider docks={[ui]} enabled={['demo-dock']}>
        <DockRoute path="/demo-dock" />
      </DockProvider>,
    );
    expect(out).toContain('demo page');
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('slots render enabled fills only, and nothing (no lock card) for disabled docks', async () => {
    const { ui, pane } = makeUi();
    const off = await html(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="consult.right-pane" />
      </DockProvider>,
    );
    expect(off).not.toContain('demo pane');
    expect(off).not.toContain('locked');
    expect(pane).not.toHaveBeenCalled();
    const on = await html(
      <DockProvider docks={[ui]} enabled={['demo-dock']}>
        <DockSlot name="consult.right-pane" />
      </DockProvider>,
    );
    expect(on).toContain('demo pane');
  });

  it('forwards props to enabled slot fills and renders nothing when disabled', async () => {
    const capture = vi.fn<DockLoader>(async () => ({
      default: (props) => <p>{`capture:${String(props.encounterId ?? 'none')}`}</p>,
    }));
    const ui = defineDockUi(
      { ...baseManifest, slots: ['consult.capture'] },
      {
        routes: { '/demo-dock': async () => ({ default: () => <p>demo</p> }) },
        slots: { 'consult.capture': capture },
        Locked: () => <p>locked</p>,
        Skeleton: () => <p>skeleton</p>,
      },
    );

    const off = await html(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="consult.capture" props={{ encounterId: 'enc-1' }} />
      </DockProvider>,
    );
    expect(off).toBe('');
    expect(capture).not.toHaveBeenCalled();

    const on = await html(
      <DockProvider docks={[ui]} enabled={['demo-dock']}>
        <DockSlot name="consult.capture" props={{ encounterId: 'enc-1' }} />
      </DockProvider>,
    );
    expect(on).toContain('capture:enc-1');
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('unknown routes render the notFound fallback', async () => {
    const { ui } = makeUi();
    const out = await html(
      <DockProvider docks={[ui]} enabled={['demo-dock']}>
        <DockRoute path="/elsewhere" notFound={<p>station home</p>} />
      </DockProvider>,
    );
    expect(out).toContain('station home');
  });

  it('sidebarItems come from enabled manifests only', () => {
    const { ui } = makeUi();
    expect(sidebarItems([ui], new Set())).toEqual([]);
    expect(sidebarItems([ui], new Set(['demo-dock']))).toEqual([
      { dockId: 'demo-dock', label: 'Demo', path: '/demo-dock', icon: 'box' },
    ]);
  });

  it('defineDockUi rejects routes or slots missing from the manifest', () => {
    const { ui } = makeUi();
    expect(() =>
      defineDockUi(baseManifest, {
        ...ui,
        routes: { ...ui.routes, '/demo-dock/x': ui.routes['/demo-dock'] as DockLoader },
      }),
    ).toThrow(/not in the manifest/);
    expect(() => defineDockUi(baseManifest, { ...ui, routes: {} })).toThrow(/has no page/);
    expect(() =>
      defineDockUi(baseManifest, {
        ...ui,
        slots: { 'other.slot': ui.routes['/demo-dock'] as DockLoader },
      }),
    ).toThrow(/slot/);
  });
});
