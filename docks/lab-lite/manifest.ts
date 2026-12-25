import { defineManifest, defineSettings, setting } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'lab-lite',
  name: 'Lab',
  version: '0.1.0',
  tier: 'v1',
  description:
    'Order lab tests, record samples and results, and tell the patient a report is ready.',
  routes: [{ path: '/lab-lite', title: 'Lab' }],
  sidebar: [{ label: 'Lab', path: '/lab-lite', icon: 'flask-conical' }],
  slots: ['consult.actions', 'consult.history', 'patient.profile.tab'],
  capabilities: { provides: [], requires: [] },
  events: { emits: ['lab.ordered', 'lab.resulted', 'lab.shared'], consumes: [] },
  tables: [
    'dk_lab_lite_tests',
    'dk_lab_lite_orders',
    'dk_lab_lite_order_items',
    'dk_lab_lite_results',
  ],
  meters: [{ key: 'orders_created', label: 'Lab orders', unit: 'orders' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    /** Sample types staff can pick. The first one is preselected. */
    sample_types: setting(
      z
        .array(z.string().trim().min(1).max(40))
        .min(1)
        .max(20)
        .default(['Blood', 'Urine', 'Stool', 'Swab', 'Other']),
      { label: 'Sample types', help: 'Separated by commas. The first one is chosen by default.' },
    ),
    /** On: doctors can order only from the clinic's own test list. Off: they can also type a name. */
    own_test_list_only: setting(z.boolean().default(false), {
      label: 'Order only tests from the clinic’s own list',
    }),
    /** Off: new test orders default to Outside lab instead of Clinic lab. */
    has_in_clinic_lab: setting(z.boolean().default(true), {
      label: 'Clinic has an in-house lab',
      help: 'Off: new test orders default to Outside lab.',
    }),
  }),
);

export type LabLiteSettings = z.infer<typeof settings>;
