import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dockFiles, namesFor } from '../create-dock/lib.mjs';
import {
  checkAcross,
  checkDock,
  createdTables,
  foreignInserts,
  foreignTableChanges,
  planBranches,
  rlsEnabledTables,
  type DockFacts,
} from './checks';
import { manifest, settings } from '../../docks/hello-dock/manifest';

const helloSql = readFileSync(
  new URL('../../docks/hello-dock/db/migrations/0001_init.sql', import.meta.url),
  'utf8',
);
const helloIso = readFileSync(
  new URL('../../docks/hello-dock/tests/isolation.db.test.ts', import.meta.url),
  'utf8',
);
const good = (): DockFacts => ({
  folder: 'hello-dock',
  packageName: '@clinic-os/dock-hello-dock',
  manifest,
  settings,
  subscriptionTypes: [],
  migrations: [{ file: '0001_init.sql', sql: helloSql }],
  isolationTest: helloIso,
  hasUi: true,
});

describe('manifest-lint checks', () => {
  it('accepts the generated hello-dock', () => {
    expect(checkDock(good())).toEqual([]);
  });

  it('parses CREATE TABLE and enable_dock_rls calls', () => {
    expect(createdTables(helloSql)).toEqual(['dk_hello_dock_items']);
    expect(rlsEnabledTables(helloSql)).toEqual([
      { table: 'dk_hello_dock_items', dock: 'hello-dock' },
    ]);
  });

  it('fails a table without app.enable_dock_rls', () => {
    const sql = helloSql.replace(/SELECT app\.enable_dock_rls.*$/m, '');
    const errs = checkDock({ ...good(), migrations: [{ file: '0001_init.sql', sql }] });
    expect(errs.join('\n')).toMatch(/needs SELECT app\.enable_dock_rls/);
  });

  it('fails an undeclared or wrongly prefixed table', () => {
    const sql = `${helloSql}\nCREATE TABLE dk_hello_dock_extra (clinic_id uuid NOT NULL);\nCREATE TABLE patients_copy (id int);`;
    const errs = checkDock({ ...good(), migrations: [{ file: '0001_init.sql', sql }] }).join('\n');
    expect(errs).toMatch(/dk_hello_dock_extra but manifest\.tables omits it/);
    expect(errs).toMatch(/patients_copy: dock tables must be dk_hello_dock_\*/);
  });

  it('fails a migration that alters or writes core tables', () => {
    expect(foreignTableChanges('ALTER TABLE patients ADD COLUMN x int;', 'dk_a_')).toHaveLength(1);
    expect(foreignTableChanges('UPDATE clinics SET name = 1;', 'dk_a_')).toHaveLength(1);
    expect(foreignTableChanges('CREATE INDEX i ON public.encounters (id);', 'dk_a_')).toHaveLength(
      1,
    );
    expect(foreignTableChanges('ALTER TABLE dk_a_items ADD COLUMN x int;', 'dk_a_')).toEqual([]);
    const trigger = (table: string) =>
      `CREATE TRIGGER t BEFORE INSERT OR UPDATE OF x ON ${table} FOR EACH ROW EXECUTE FUNCTION f();`;
    expect(foreignTableChanges(trigger('public.dk_a_items'), 'dk_a_')).toEqual([]);
    expect(foreignTableChanges(trigger('patients'), 'dk_a_')).toHaveLength(1);
    expect(
      foreignTableChanges(`${trigger('dk_a_items')} UPDATE patients SET x = 1;`, 'dk_a_'),
    ).toHaveLength(1);
    expect(foreignInserts("INSERT INTO docks (id) VALUES ('a');", 'dk_a_', 'a')).toEqual([]);
    expect(foreignInserts("INSERT INTO docks (id) VALUES ('b');", 'dk_a_', 'a')).toHaveLength(1);
    expect(foreignInserts('INSERT INTO plan_docks VALUES (1);', 'dk_a_', 'a')).toHaveLength(1);
  });

  it('allows audit_logs inserts only inside a function body (runtime audit, T-020)', () => {
    const fn = `CREATE FUNCTION public.dk_a_f() RETURNS void LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO public.audit_logs (action) VALUES ('a.b'); END $$;`;
    expect(foreignInserts(fn, 'dk_a_', 'a')).toEqual([]);
    expect(
      foreignInserts("INSERT INTO audit_logs (action) VALUES ('a.b');", 'dk_a_', 'a'),
    ).toHaveLength(1);
    const other = 'CREATE FUNCTION f() RETURNS void AS $fn$ INSERT INTO patients VALUES (1) $fn$;';
    expect(foreignInserts(other, 'dk_a_', 'a')).toHaveLength(1);
  });

  it('keeps the docks catalogue row in db/catalog.sql (control plane), dk_ tables in migrations (T-018)', () => {
    const catalog = readFileSync(
      new URL('../../docks/hello-dock/db/catalog.sql', import.meta.url),
      'utf8',
    );
    expect(checkDock({ ...good(), catalog })).toEqual([]);
    const inMigration = `INSERT INTO docks (id, name, tier, description) VALUES ('hello-dock', 'x', 'shell', 'x');\n${helloSql}`;
    expect(
      checkDock({ ...good(), migrations: [{ file: '0001_init.sql', sql: inMigration }] }).join(
        '\n',
      ),
    ).toMatch(/belongs in db\/catalog\.sql/);
    const bad = checkDock({
      ...good(),
      catalog:
        "INSERT INTO docks (id) VALUES ('other');\nINSERT INTO dk_hello_dock_items (title) VALUES ('x');",
    }).join('\n');
    expect(bad).toMatch(/catalog\.sql: .*only its own docks row/);
    expect(bad).toMatch(/dk_ tables live in patient DBs/);
  });

  it('fails a missing isolation test, settings without defaults, and a wrong folder', () => {
    const errs = checkDock({
      ...good(),
      folder: 'other',
      isolationTest: null,
      settings: { not: 'zod' },
    }).join('\n');
    expect(errs).toMatch(/must match its folder/);
    expect(errs).toMatch(/isolation\.db\.test\.ts/);
    expect(errs).toMatch(/export `settings`/);
  });

  it('fails subscriptions that the manifest does not declare', () => {
    expect(checkDock({ ...good(), subscriptionTypes: ['rx.approved'] }).join('\n')).toMatch(
      /subscribes to rx\.approved/,
    );
  });

  it('fails an invalid manifest outright', () => {
    expect(checkDock({ ...good(), manifest: { ...manifest, tables: ['patients'] } })[0]).toMatch(
      /^manifest:/,
    );
  });

  it('flags plan-name branching but not normal code', () => {
    expect(planBranches("if (plan === 'pro') {")).toHaveLength(1);
    expect(planBranches('if (clinic.planKey !== "free") x();')).toHaveLength(1);
    expect(planBranches("if ('pro' === plan) {")).toHaveLength(1);
    expect(planBranches("  case 'premium':")).toHaveLength(1);
    expect(planBranches('const planned = items.length === 0;')).toEqual([]);
    expect(planBranches("if (await hasDock(ctx, 'billing')) {")).toEqual([]);
  });

  it('flags duplicate routes and capability providers across docks', () => {
    const b = {
      ...manifest,
      id: 'other-dock',
      capabilities: { provides: ['x.do'], requires: ['y.do'] },
    };
    const c = {
      ...manifest,
      id: 'third-dock',
      routes: [],
      sidebar: [],
      capabilities: { provides: ['x.do'], requires: [] },
    };
    const [errs, warns] = checkAcross([manifest, b, c]);
    expect(errs.join('\n')).toMatch(/route \/hello-dock is declared by hello-dock and other-dock/);
    expect(errs.join('\n')).toMatch(/capability x\.do is provided by other-dock and third-dock/);
    expect(warns.join('\n')).toMatch(/requires y\.do/);
  });

  it('the generator template itself passes (any new dock starts lint-clean)', () => {
    const files = dockFiles(namesFor('zz-sample'));
    const sql = files['db/migrations/0001_init.sql'] ?? '';
    expect(createdTables(sql)).toEqual(['dk_zz_sample_items']);
    expect(rlsEnabledTables(sql)).toEqual([{ table: 'dk_zz_sample_items', dock: 'zz-sample' }]);
    expect(foreignTableChanges(sql, 'dk_zz_sample_')).toEqual([]);
    expect(foreignInserts(sql, 'dk_zz_sample_', 'zz-sample')).toEqual([]);
    expect(files['tests/isolation.db.test.ts']).toContain('dk_zz_sample_items');
  });
});
