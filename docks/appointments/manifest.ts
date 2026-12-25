import { defineManifest, defineSettings, setting, tokenPrefixSetting } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'appointments',
  name: 'Appointments',
  version: '0.1.0',
  tier: 'v1',
  description: 'Day/week appointment slots, public online booking, and 1-click check-in to queue.',
  routes: [{ path: '/appointments', title: 'Appointments' }],
  sidebar: [{ label: 'Appointments', path: '/appointments', icon: 'calendar' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: ['encounter.created'], consumes: [] },
  tables: ['dk_appointments_slots', 'dk_appointments_bookings'],
  meters: [{ key: 'appointments_booked', label: 'Appointments booked', unit: 'bookings' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_duration_mins: setting(z.number().int().min(5).max(120).default(15), {
      label: 'Appointment length, minutes',
      help: 'For appointments the front desk books.',
    }),
    booking_horizon_days: z.number().int().min(1).max(30).default(7),
    default_doctor_name: z.string().min(1).max(120).default('Duty Doctor'),
    token_prefix: tokenPrefixSetting(),
  }),
);
