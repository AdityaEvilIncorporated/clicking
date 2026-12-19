import { z } from 'zod';

/** Primary keys and foreign keys are Postgres uuids. */
export const UuidSchema = z.uuid();

/** ISO-8601 timestamp with an explicit offset (store UTC, show IST). */
export const TimestampSchema = z.iso.datetime({ offset: true });

/** A non-empty string after trimming. Empty strings are never used to mean "missing": use null. */
export const NonEmptyStringSchema = z.string().trim().min(1);

/** E.164 phone number. Not unique: one family often shares a phone. */
export const PhoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, 'phone must be E.164, e.g. +91XXXXXXXXXX');

/** UI and Rx language. Exactly one is rendered at a time (AGENTS A2). */
export const LanguageSchema = z.enum(['en', 'hi']);
export type Language = z.infer<typeof LanguageSchema>;

export const SexSchema = z.enum(['male', 'female', 'other']);
export type Sex = z.infer<typeof SexSchema>;

/** Model confidence for one extracted field, 0..1. */
export const ConfidenceSchema = z.number().min(0).max(1);

/** Dock id: kebab-case, e.g. `reception-queue`. */
export const DockIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'dock id must be kebab-case')
  .max(40);
export type DockId = z.infer<typeof DockIdSchema>;

/** Capability name, e.g. `payments.record`. */
export const CapabilityNameSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/,
    'capability must be dotted lower_snake, e.g. payments.record',
  );
