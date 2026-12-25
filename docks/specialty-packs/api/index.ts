import {
  checkMeter,
  clinicTx,
  defineDockApi,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { z } from 'zod';
import { manifest } from '../manifest';

// Mounted at /api/d/specialty-packs/* behind requireDock() by the station. Postgres RLS (has_dock) backs it up.
const NewItem = z.strictObject({ title: z.string().trim().min(1).max(200) });

export const api = defineDockApi(manifest, (r) => {
  r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

  r.get('/items', async (c) => {
    const items = await clinicTx(c, (tx) =>
      tx.execute(
        sql`SELECT id, title, created_at FROM dk_specialty_packs_items ORDER BY created_at DESC LIMIT 50`,
      ),
    );
    return c.json({ items });
  });

  r.post('/items', checkMeter(manifest, 'items_created'), async (c) => {
    const body = NewItem.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const clinicId = c.get('clinic')?.clinicId;
    const [row] = await clinicTx(c, (tx) =>
      tx.execute<{ id: string }>(
        sql`INSERT INTO dk_specialty_packs_items (clinic_id, title) VALUES (${clinicId}::uuid, ${body.data.title}) RETURNING id`,
      ),
    );
    return c.json({ id: row?.id }, 201);
  });
});

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
