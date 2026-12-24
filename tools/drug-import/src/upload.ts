// Loads a CDCI package into one patient database as its migration owner (T-057): the same steps
// and rules as admin > Medicines, for a clinic that keeps its own database.
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runDrugCommandAsOwner, type DrugCommand } from '@clinic-os/db';
import type { Sql } from 'postgres';
import { cdciFileOf, readCdci, type CdciResult } from './cdci';

export const ROWS_PER_COMMAND = 1000;

export async function readCdciFolder(folder: string): Promise<CdciResult> {
  const names = (await readdir(folder)).filter((n) => cdciFileOf(n) !== null);
  return readCdci(
    await Promise.all(
      names.map(async (name) => ({ name, text: await readFile(join(folder, name), 'utf8') })),
    ),
  );
}

async function run(owner: Sql, command: DrugCommand): Promise<void> {
  const r = await runDrugCommandAsOwner(owner, command);
  if (!r.ok) throw new Error(`${command.action}: ${r.code ?? 'failed'}`);
}

/** Uploads a list. It changes nothing for doctors until activateList(). Returns its id. */
export async function uploadList(owner: Sql, release: string, list: CdciResult): Promise<string> {
  const list_id = randomUUID();
  await run(owner, {
    action: 'start',
    list_id,
    release,
    brand_count: list.brands.length,
    left_out_count: list.leftOut.length,
  });
  for (let i = 0; i < list.brands.length; i += ROWS_PER_COMMAND) {
    await run(owner, { action: 'rows', list_id, rows: list.brands.slice(i, i + ROWS_PER_COMMAND) });
  }
  await run(owner, { action: 'ready', list_id });
  return list_id;
}

export async function activateList(owner: Sql, listId: string): Promise<void> {
  const [active] = await owner<{ id: string }[]>`SELECT id FROM drug_lists WHERE status = 'active'`;
  await run(owner, { action: 'activate', list_id: listId, expected_active: active?.id ?? null });
}
