import type { Tx } from '@clinic-os/db/client';
import type { DockManifest } from '@clinic-os/schemas';

/*
 * Port 5: capability registry. A dock asks for "payments.record", never for the billing dock, so
 * docks stay decoupled (AGENTS A1.1). Providers register an implementation under a capability
 * their manifest declares in `capabilities.provides`; consumers resolve it for the docks the
 * clinic actually has. Declare the type of each capability by merging into CapabilityMap:
 *
 *   declare module '@clinic-os/dock-sdk' {
 *     interface CapabilityMap { 'payments.record': (input: {...}) => Promise<void> }
 *   }
 */

// Augmented by docks via declaration merging (see above); intentionally empty here.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface CapabilityMap {}

/** Money taken for a visit's fee. */
export interface VisitPayment {
  encounterId: string;
  method: 'cash' | 'upi' | 'card' | 'other';
  amountPaise: number;
}

/**
 * What a money dock offers the front desk (T-115). Each money dock provides this under its own
 * capability name; the caller uses the first one the clinic has on. Both functions run in the
 * caller's transaction.
 */
export interface VisitPayments {
  /**
   * Saves the fee as paid, or as due again. Asking twice saves it once. A refusal undoes only its
   * own writes and returns a code, so the caller's transaction can go on.
   */
  record(
    tx: Tx,
    input: {
      clinicId: string;
      encounterId: string;
      patientId: string;
      userId: string;
      method: 'cash' | 'upi' | 'due';
      amountPaise: number;
    },
  ): Promise<{
    error: string | null;
    /** The provider's meter to count, if a row was added. */ meter?: string;
  }>;
  /** The fees saved as paid, for these visits. A visit that is still due is left out. */
  saved(tx: Tx, clinicId: string, encounterIds: readonly string[]): Promise<VisitPayment[]>;
}

export type CapabilityImpl<N extends string> = N extends keyof CapabilityMap
  ? CapabilityMap[N]
  : unknown;

export interface CapabilityRegistry {
  /** Registers `impl` as dock `dockId`'s provider of `name`. */
  provide<N extends string>(dockId: string, name: N, impl: CapabilityImpl<N>): void;
  /**
   * Resolves `name` among the enabled docks. Returns null when no enabled dock provides it, so the
   * caller degrades gracefully (e.g. hides the "Record payment" button).
   */
  resolve<N extends string>(name: N, enabledDocks: ReadonlySet<string>): CapabilityImpl<N> | null;
  /** Which dock provides `name`, if any (enabled or not). */
  providerOf(name: string): string | null;
}

/**
 * Builds a registry for the given manifests. A dock may only provide capabilities its manifest
 * lists, and each capability has exactly one provider.
 */
export function createCapabilityRegistry(manifests: readonly DockManifest[]): CapabilityRegistry {
  const declared = new Map<string, string>();
  for (const m of manifests) {
    for (const cap of m.capabilities.provides) {
      const other = declared.get(cap);
      if (other && other !== m.id) {
        throw new Error(`capability ${cap} is provided by both ${other} and ${m.id}`);
      }
      declared.set(cap, m.id);
    }
  }
  const impls = new Map<string, unknown>();
  return {
    provide(dockId, name, impl) {
      if (declared.get(name) !== dockId) {
        throw new Error(
          `dock ${dockId} must list ${name} in capabilities.provides before providing it`,
        );
      }
      if (impls.has(name)) throw new Error(`capability ${name} already has an implementation`);
      impls.set(name, impl);
    },
    resolve(name, enabledDocks) {
      const dock = declared.get(name);
      if (!dock || !enabledDocks.has(dock) || !impls.has(name)) return null;
      return impls.get(name) as CapabilityImpl<typeof name>;
    },
    providerOf(name) {
      return declared.get(name) ?? null;
    },
  };
}
