/*
 * Adds the four Hyperdrive bindings to the API's Wrangler configuration (T-063, docs/HOSTING.md).
 *
 *   node infra/deploy/api-config.mjs <preview|production>   prints the path of the file to deploy
 *
 * The ids come from the environment (GitHub repository variables, not secret). All four or none:
 * with none, the committed apps/api/wrangler.jsonc is used as it is. Before writing anything it
 * asks Cloudflare whether caching is off and each configuration has the expected role and
 * database, and refuses the deploy otherwise. The migration owner role has no place here.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HYPERDRIVES = [
  { binding: 'HD_CONTROL', id: 'HYPERDRIVE_CONTROL_ID', user: 'clinic_app', db: 'soma_control' },
  { binding: 'HD_PATIENT', id: 'HYPERDRIVE_PATIENT_ID', user: 'clinic_app', db: 'soma_patient' },
  { binding: 'HD_AUTH', id: 'HYPERDRIVE_AUTH_ID', user: 'clinic_auth', db: 'soma_control' },
  {
    binding: 'HD_SWEEPER',
    id: 'HYPERDRIVE_SWEEPER_ID',
    user: 'clinic_storage_sweeper',
    db: 'soma_patient',
  },
];

const apiDir = new URL('../../apps/api/', import.meta.url);

/** The bindings to add, or null when no id is set. Throws when only some are. */
export function hyperdriveBindings(env) {
  const missing = HYPERDRIVES.filter((h) => !env[h.id]?.trim());
  if (missing.length === HYPERDRIVES.length) return null;
  if (missing.length > 0) {
    throw new Error(
      `set all four Hyperdrive variables or none. Missing: ${missing.map((h) => h.id).join(', ')}`,
    );
  }
  return HYPERDRIVES.map((h) => ({ binding: h.binding, id: env[h.id].trim() }));
}

/** What is wrong with a configuration as Cloudflare's API returns it, or null. */
export function hyperdriveProblem(expected, config) {
  if (config?.caching?.disabled !== true)
    return `${expected.id}: caching is on. Patient data must never be cached`;
  if (config.origin?.user !== expected.user)
    return `${expected.id}: the role is not ${expected.user}`;
  if (config.origin?.database !== expected.db)
    return `${expected.id}: the database is not ${expected.db}`;
  return null;
}

export async function checkHyperdrives(env, fetchFn = fetch) {
  for (const h of HYPERDRIVES) {
    const res = await fetchFn(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/hyperdrive/configs/${env[h.id].trim()}`,
      { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } },
    );
    const body = await res.json().catch(() => null);
    if (!body?.success) {
      throw new Error(
        `${h.id}: Cloudflare answered ${res.status}. The deploy token needs "Hyperdrive: Read"`,
      );
    }
    const problem = hyperdriveProblem(h, body.result);
    if (problem) throw new Error(problem);
  }
}

/** The committed configuration with the bindings added to one environment ("production" = top level). */
export function withBindings(config, target, bindings) {
  if (target === 'production') return { ...config, hyperdrive: bindings };
  const section = config.env?.[target];
  if (!section) throw new Error(`apps/api/wrangler.jsonc has no environment "${target}"`);
  return { ...config, env: { ...config.env, [target]: { ...section, hyperdrive: bindings } } };
}

export function readApiConfig() {
  const ts = createRequire(import.meta.url)('typescript');
  const { config, error } = ts.parseConfigFileTextToJson(
    'wrangler.jsonc',
    readFileSync(new URL('wrangler.jsonc', apiDir), 'utf8'),
  );
  if (error) throw new Error('apps/api/wrangler.jsonc cannot be read');
  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const bindings = hyperdriveBindings(process.env);
    let file = 'wrangler.jsonc';
    if (bindings) {
      await checkHyperdrives(process.env);
      file = 'wrangler.deploy.json'; // next to wrangler.jsonc, because its paths are relative
      const config = withBindings(readApiConfig(), process.argv[2], bindings);
      writeFileSync(new URL(file, apiDir), JSON.stringify(config, null, 2));
    }
    process.stdout.write(`${fileURLToPath(new URL(file, apiDir))}\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
