import type { DockManifest } from '@clinic-os/schemas';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';

/*
 * Port 2: named UI slots and dock routes, lazy-loaded with React.lazy. A disabled dock's code is
 * never downloaded: its loader isn't even called, except for `pastRecords`, when someone opens the
 * old records of a switched-off dock (T-123). The lock card and skeleton are tiny components
 * each dock ships eagerly (the generator wires LockedFeatureCard and a skeleton from @clinic-os/ui).
 * This is UX only: the API (requireDock) and Postgres RLS (has_dock) enforce entitlements.
 */

/** Optional props forwarded from a host screen to a named `<DockSlot />` fill. */
export type DockSlotProps = Record<string, unknown>;

/** A dynamic import of a module whose default export is a component. */
export type DockLoader = () => Promise<{ default: ComponentType<DockSlotProps> }>;

export interface DockLockedProps {
  dockId: string;
  /** Present when the shell can file a dock request (dock_requests). */
  onRequest?: () => void;
  requested?: boolean;
}

export interface DockUi {
  manifest: DockManifest;
  /** Route path (from manifest.routes) → page loader. */
  routes: Readonly<Record<string, DockLoader>>;
  /** Slot name (from manifest.slots) → loader. */
  slots: Readonly<Record<string, DockLoader>>;
  /** What the clinic recorded about a patient, read-only, while the dock is off. Gets `patientId`. */
  pastRecords?: DockLoader;
  /** Shown on the dock's routes when the clinic doesn't have the dock. */
  Locked: ComponentType<DockLockedProps>;
  /** Suspense fallback while a lazy chunk loads (zero-CLS skeleton). */
  Skeleton: ComponentType;
}

/** Declares a dock's UI. Fails at load if a route or slot isn't declared in the manifest. */
export function defineDockUi(manifest: DockManifest, ui: Omit<DockUi, 'manifest'>): DockUi {
  const routes = new Set(manifest.routes.map((r) => r.path));
  for (const path of Object.keys(ui.routes)) {
    if (!routes.has(path)) throw new Error(`${manifest.id}: route ${path} is not in the manifest`);
  }
  for (const path of routes) {
    if (!ui.routes[path]) throw new Error(`${manifest.id}: manifest route ${path} has no page`);
  }
  for (const slot of Object.keys(ui.slots)) {
    if (!manifest.slots.includes(slot)) {
      throw new Error(`${manifest.id}: slot ${slot} is not in the manifest`);
    }
  }
  return { manifest, ...ui };
}

// One React.lazy per loader, for the life of the page (re-creating it would remount).
const lazyCache = new WeakMap<DockLoader, LazyExoticComponent<ComponentType<DockSlotProps>>>();
function lazyOf(loader: DockLoader): LazyExoticComponent<ComponentType<DockSlotProps>> {
  let c = lazyCache.get(loader);
  if (!c) {
    c = lazy(loader);
    lazyCache.set(loader, c);
  }
  return c;
}

interface DockContextValue {
  docks: readonly DockUi[];
  enabled: ReadonlySet<string>;
  onRequestDock?: (dockId: string) => void;
  requested: ReadonlySet<string>;
}

const DockContext = createContext<DockContextValue | null>(null);

export interface DockProviderProps {
  docks: readonly DockUi[];
  /** Dock ids the clinic has (from the API's entitlement endpoint). Missing = none (fail closed). */
  enabled: Iterable<string>;
  onRequestDock?: (dockId: string) => void;
  /** Dock ids already requested by this clinic. */
  requested?: Iterable<string>;
  children: ReactNode;
}

export function DockProvider({
  docks,
  enabled,
  onRequestDock,
  requested,
  children,
}: DockProviderProps) {
  const enabledKey = [...enabled].sort().join(',');
  const requestedKey = [...(requested ?? [])].sort().join(',');
  const value = useMemo<DockContextValue>(
    () => ({
      docks,
      enabled: new Set(enabledKey ? enabledKey.split(',') : []),
      requested: new Set(requestedKey ? requestedKey.split(',') : []),
      ...(onRequestDock ? { onRequestDock } : {}),
    }),
    [docks, enabledKey, requestedKey, onRequestDock],
  );
  return <DockContext.Provider value={value}>{children}</DockContext.Provider>;
}

function useDockContext(): DockContextValue {
  const ctx = useContext(DockContext);
  if (!ctx) throw new Error('dock components must be inside <DockProvider>');
  return ctx;
}

/** Entitlement hook: is this dock on for the current clinic? */
export function useDock(dockId: string): { enabled: boolean } {
  return { enabled: useDockContext().enabled.has(dockId) };
}

export interface SidebarItem {
  dockId: string;
  label: string;
  path: string;
  icon: string;
}

/** Sidebar items from the manifests of the enabled docks only (never hand-wired, AGENTS A1.1). */
export function sidebarItems(
  docks: readonly DockUi[],
  enabled: ReadonlySet<string>,
): SidebarItem[] {
  return docks
    .filter((d) => enabled.has(d.manifest.id))
    .flatMap((d) => d.manifest.sidebar.map((s) => ({ dockId: d.manifest.id, ...s })));
}

export function useDockSidebar(): SidebarItem[] {
  const { docks, enabled } = useDockContext();
  return useMemo(() => sidebarItems(docks, enabled), [docks, enabled]);
}

/** The dock that owns `path`, if any. */
export function findDockRoute(
  docks: readonly DockUi[],
  path: string,
): { dock: DockUi; loader: DockLoader } | null {
  for (const dock of docks) {
    const loader = dock.routes[path];
    if (loader) return { dock, loader };
  }
  return null;
}

/**
 * Renders the page for a dock route: the lazy page if the clinic has the dock, else the dock's
 * lock card. Returns `notFound` when no dock owns the path.
 */
export function DockRoute({ path, notFound = null }: { path: string; notFound?: ReactNode }) {
  const { docks, enabled, onRequestDock, requested } = useDockContext();
  const hit = findDockRoute(docks, path);
  if (!hit) return <>{notFound}</>;
  const { dock, loader } = hit;
  const id = dock.manifest.id;
  if (!enabled.has(id)) {
    const { Locked } = dock;
    return (
      <Locked
        dockId={id}
        requested={requested.has(id)}
        {...(onRequestDock ? { onRequest: () => onRequestDock(id) } : {})}
      />
    );
  }
  const Page = lazyOf(loader);
  const { Skeleton } = dock;
  return (
    <Suspense fallback={<Skeleton />}>
      <Page />
    </Suspense>
  );
}

/**
 * A named UI slot, e.g. <DockSlot name="consult.capture" props={{ encounterId }} />. Renders every
 * enabled dock's fill for that slot, lazily. Disabled docks render nothing here (no lock cards
 * inside clinical screens, AGENTS A2 anti-clutter).
 */
export function DockSlot({ name, props }: { name: string; props?: DockSlotProps }) {
  const { docks, enabled } = useDockContext();
  const fills = docks.filter((d) => enabled.has(d.manifest.id) && d.slots[name]);
  return (
    <>
      {fills.map((d) => {
        const Fill = lazyOf(d.slots[name] as DockLoader);
        const { Skeleton } = d;
        return (
          <Suspense key={d.manifest.id} fallback={<Skeleton />}>
            <Fill {...(props ?? {})} />
          </Suspense>
        );
      })}
    </>
  );
}

/** Is there a switched-off dock whose old records can still be read? */
export function hasPastRecords(docks: readonly DockUi[], enabled: readonly string[]): boolean {
  return docks.some((d) => d.pastRecords && !enabled.includes(d.manifest.id));
}

/** One patient's old records from every switched-off dock that keeps them readable (T-123). */
export function PastRecords({ patientId }: { patientId: string }) {
  const { docks, enabled } = useDockContext();
  return (
    <>
      {docks.map((d) => {
        if (!d.pastRecords || enabled.has(d.manifest.id)) return null;
        const Fill = lazyOf(d.pastRecords);
        const { Skeleton } = d;
        return (
          <Suspense key={d.manifest.id} fallback={<Skeleton />}>
            <Fill patientId={patientId} />
          </Suspense>
        );
      })}
    </>
  );
}
