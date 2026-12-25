import { defineManifest, defineSettings, setting } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'followup-reminders',
  name: 'Follow-up Reminders',
  version: '0.1.0',
  tier: 'v1',
  description:
    'Automated post-visit follow-up queue from approved Rx with compliant wa.me or Meta Cloud API dispatch.',
  routes: [{ path: '/followup-reminders', title: 'Follow-up Reminders' }],
  sidebar: [{ label: 'Follow-ups', path: '/followup-reminders', icon: 'calendar-clock' }],
  slots: ['patient.profile.tab', 'reception.side-panel'],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: ['rx.approved'] },
  tables: ['dk_followup_reminders_items'],
  meters: [{ key: 'reminders_sent', label: 'Reminders sent', unit: 'reminders' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_language: z.enum(['en', 'hi']).default('en'),
    default_follow_up_days: setting(z.number().int().min(1).max(365).default(7), {
      label: 'Days until a follow-up',
      help: 'Filled in when staff add a reminder. A date the doctor wrote is never changed.',
    }),
    clinic_display_name: setting(z.string().trim().min(1).max(100).default('Clinic'), {
      label: 'Clinic name in reminder messages',
    }),
  }),
);
