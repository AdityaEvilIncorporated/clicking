import { DockManifestSchema, type DockManifest } from '@clinic-os/schemas';
import { z } from 'zod';

/*
 * Pure checks behind `pnpm lint:manifests` (tools/manifest-lint/index.ts). Each returns a list of
 * human-readable problems; empty = fine. Kept free of I/O so they are unit-tested directly.
 */

const stripSqlComments = (sql: string): string =>
  sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** Table names created by a migration (`CREATE TABLE [IF NOT EXISTS] [public.]name`). */
export function createdTables(sql: string): string[] {
  const out: string[] = [];
  const re =
    /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi;
  for (const m of stripSqlComments(sql).matchAll(re)) if (m[1]) out.push(m[1].toLowerCase());
  return out;
}

/** Tables passed to app.enable_dock_rls('public.<t>', '<dock>') with their dock id. */
export function rlsEnabledTables(sql: string): { table: string; dock: string }[] {
  const out: { table: string; dock: string }[] = [];
  const re =
    /app\.enable_dock_rls\(\s*'(?:public\.)?([a-z_][a-z0-9_]*)'(?:::regclass)?\s*,\s*'([a-z0-9-]+)'\s*\)/gi;
  for (const m of stripSqlComments(sql).matchAll(re)) {
    if (m[1] && m[2]) out.push({ table: m[1].toLowerCase(), dock: m[2] });
  }
  return out;
}

/** `CREATE TRIGGER … ON <table>`. Read first, so "UPDATE ON" is not taken for an UPDATE statement. */
const TRIGGER_HEADER =
  /\bcreate\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\b[^;]*?\bon\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi;

/** Statements that touch a table outside the dock's namespace (ALTER/DROP/TRUNCATE/CREATE INDEX/TRIGGER ON). */
export function foreignTableChanges(sql: string, prefix: string): string[] {
  const out: string[] = [];
  const text = stripSqlComments(sql).replace(TRIGGER_HEADER, (header: string, table: string) => {
    if (!table.toLowerCase().startsWith(prefix)) out.push(header.trim());
    return '';
  });
  const res = [
    /\b(alter|drop|truncate)\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi,
    /\bcreate\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?[a-z0-9_"]*\s+on\s+(?:only\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi,
    /\b(?:update|delete\s+from)\s+(?:only\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi,
  ];
  for (const re of res) {
    for (const m of text.matchAll(re)) {
      const table = (m[2] ?? m[1] ?? '').toLowerCase();
      if (table && !table.startsWith(prefix)) out.push(`${m[0].trim()}`);
    }
  }
  return out;
}

/** Function bodies (`$$ … $$` or `$tag$ … $tag$`): runtime code, not migrate-time writes. */
const FUNCTION_BODY = /(\$[a-z_]*\$)[\s\S]*?\1/gi;

/**
 * INSERTs into tables outside the namespace, except the dock's own catalogue row in `docks`.
 * One runtime exception: a function body may append to `audit_logs` (docks must audit, e.g. the
 * ambient-scribe sweeper's wipe rows, AGENTS A1.3). Migrate-time inserts into it still fail.
 */
export function foreignInserts(sql: string, prefix: string, dockId: string): string[] {
  const out: string[] = [];
  const re = /\binsert\s+into\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?([^;]*)/gi;
  const text = stripSqlComments(sql);
  const bodies = [...text.matchAll(FUNCTION_BODY)].map((m) => [m.index, m.index + m[0].length]);
  for (const m of text.matchAll(re)) {
    const table = (m[1] ?? '').toLowerCase();
    if (table.startsWith(prefix)) continue;
    if (table === 'docks' && (m[2] ?? '').includes(`'${dockId}'`)) continue;
    const inBody = bodies.some(([a = 0, b = 0]) => m.index >= a && m.index < b);
    if (table === 'audit_logs' && inBody) continue;
    out.push(`INSERT INTO ${table}`);
  }
  return out;
}

/**
 * Lines that branch on a plan name/key (AGENTS A1.2: "never write if (plan === 'pro')").
 * Entitlements come only from @clinic-os/dock-sdk / has_dock().
 */
const PLAN_BRANCH = [
  /\bplan(?:_?key|_?name|_?id|_?tier|Key|Name|Id|Tier)?\s*(?:\?\.|\.)?\s*(?:key|name|tier)?\s*[!=]==?\s*['"`]/i,
  /['"`]\s*[!=]==?\s*(?:[a-z_.]*\.)?plan(?:_?key|_?name|Key|Name)?\b/i,
  /\bcase\s+['"`](?:free|basic|pro|premium|enterprise|starter|mvp_pilot)['"`]\s*:/i,
];
export function planBranches(source: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  source.split('\n').forEach((text, i) => {
    if (PLAN_BRANCH.some((re) => re.test(text))) out.push({ line: i + 1, text: text.trim() });
  });
  return out;
}

export interface DockFacts {
  folder: string;
  packageName: string | null;
  manifest: unknown;
  settings: unknown;
  /** Keys of the dock's exported `subscriptions`, or null if the api module has none. */
  subscriptionTypes: string[] | null;
  migrations: { file: string; sql: string }[];
  /** db/catalog.sql (control plane, T-018), or null/absent. */
  catalog?: string | null;
  isolationTest: string | null;
  hasUi: boolean;
}

/** Every rule for one dock. */
export function checkDock(f: DockFacts): string[] {
  const errs: string[] = [];
  const parsed = DockManifestSchema.safeParse(f.manifest);
  if (!parsed.success) return [`manifest: ${z.prettifyError(parsed.error)}`];
  const m: DockManifest = parsed.data;
  const prefix = `dk_${m.id.replaceAll('-', '_')}_`;

  if (m.id !== f.folder) errs.push(`manifest id "${m.id}" must match its folder docks/${f.folder}`);
  if (f.packageName !== `@clinic-os/dock-${f.folder}`) {
    errs.push(`package.json name must be @clinic-os/dock-${f.folder}`);
  }
  for (const r of m.routes) {
    if (r.path !== `/${m.id}` && !r.path.startsWith(`/${m.id}/`)) {
      errs.push(`route ${r.path} must live under /${m.id}`);
    }
  }
  const dupRoutes = m.routes.map((r) => r.path).filter((p, i, a) => a.indexOf(p) !== i);
  if (dupRoutes.length) errs.push(`duplicate routes: ${dupRoutes.join(', ')}`);
  const dupMeters = m.meters.map((x) => x.key).filter((k, i, a) => a.indexOf(k) !== i);
  if (dupMeters.length) errs.push(`duplicate meter keys: ${dupMeters.join(', ')}`);
  if (m.routes.length > 0 && !f.hasUi) errs.push('declares routes but has no ui/index.ts');

  if (!(f.settings instanceof z.ZodObject)) {
    errs.push('manifest.ts must export `settings` (a Zod object, via defineSettings)');
  } else if (!f.settings.safeParse({}).success) {
    errs.push('every settings field needs a default (settings.parse({}) must succeed)');
  }

  if (f.subscriptionTypes) {
    for (const t of f.subscriptionTypes) {
      if (!m.events.consumes.includes(t as never)) {
        errs.push(`subscribes to ${t} but events.consumes doesn't list it`);
      }
    }
    for (const t of m.events.consumes) {
      if (!f.subscriptionTypes.includes(t)) errs.push(`events.consumes lists ${t} but no handler`);
    }
  } else if (m.events.consumes.length > 0) {
    errs.push('events.consumes is not empty but api/index.ts exports no subscriptions');
  }

  const allSql = f.migrations.map((x) => x.sql).join('\n');
  const created = new Set(createdTables(allSql));
  const rls = rlsEnabledTables(allSql);
  for (const t of created) {
    if (!t.startsWith(prefix)) errs.push(`migrations create ${t}: dock tables must be ${prefix}*`);
    else if (!m.tables.includes(t))
      errs.push(`migrations create ${t} but manifest.tables omits it`);
  }
  for (const t of m.tables) {
    if (!created.has(t)) errs.push(`manifest table ${t} is not created by db/migrations`);
    const r = rls.find((x) => x.table === t);
    if (!r) errs.push(`table ${t} needs SELECT app.enable_dock_rls('public.${t}', '${m.id}')`);
    else if (r.dock !== m.id) errs.push(`table ${t} enables RLS for dock ${r.dock}, not ${m.id}`);
    if (f.isolationTest !== null && !f.isolationTest.includes(t)) {
      errs.push(`tests/isolation.db.test.ts must cover ${t}`);
    }
  }
  if (m.tables.length > 0 && f.isolationTest === null) {
    errs.push('dock tables need tests/isolation.db.test.ts (cross-clinic isolation, AGENTS A1.2)');
  }
  for (const { file, sql } of f.migrations) {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file)) errs.push(`migration ${file} must be NNNN_name.sql`);
    for (const s of foreignTableChanges(sql, prefix))
      errs.push(`${file}: touches a non-dock table: ${s}`);
    for (const s of foreignInserts(sql, prefix, m.id))
      errs.push(`${file}: ${s} (only dk_ tables and its own docks row)`);
    // Dock migrations run in patient DBs (D-024); the docks catalogue is in the control plane.
    if (/\binsert\s+into\s+(?:public\.)?docks\b/i.test(sql)) {
      errs.push(
        `${file}: the docks catalogue row belongs in db/catalog.sql (control plane), not db/migrations`,
      );
    }
  }
  if (f.catalog) {
    if (createdTables(f.catalog).length > 0) errs.push('db/catalog.sql must not create tables');
    for (const s of foreignInserts(f.catalog, prefix, m.id))
      errs.push(`db/catalog.sql: ${s} (only its own docks row)`);
    if (/\binsert\s+into\s+(?:public\.)?dk_/i.test(f.catalog)) {
      errs.push(
        'db/catalog.sql: dk_ tables live in patient DBs (use db/migrations or db/seed.sql)',
      );
    }
  }
  return errs;
}

/** Cross-dock rules: unique ids, routes, capability providers. Returns [errors, warnings]. */
export function checkAcross(manifests: readonly DockManifest[]): [string[], string[]] {
  const errs: string[] = [];
  const warns: string[] = [];
  const routeOwner = new Map<string, string>();
  const provider = new Map<string, string>();
  for (const m of manifests) {
    for (const r of m.routes) {
      const o = routeOwner.get(r.path);
      if (o) errs.push(`route ${r.path} is declared by ${o} and ${m.id}`);
      routeOwner.set(r.path, m.id);
    }
    for (const c of m.capabilities.provides) {
      const o = provider.get(c);
      if (o) errs.push(`capability ${c} is provided by ${o} and ${m.id}`);
      provider.set(c, m.id);
    }
  }
  for (const m of manifests) {
    for (const c of m.capabilities.requires) {
      if (!provider.has(c)) warns.push(`${m.id} requires ${c}, which no dock provides yet`);
    }
  }
  return [errs, warns];
}
