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

/** What came in by one method. Whole paise. */
export interface VisitPaymentPart {
  method: 'cash' | 'upi' | 'card' | 'other';
  amountPaise: number;
}

/** GST settings exposed by a billing dock to reception (T-157). */
export interface VisitBillingGstConfig {
  enabled: boolean;
  defaultGstBps: number;
  gstMode: 'exclusive' | 'inclusive';
  clinicGstin: string;
}

/** Money taken for a visit's fee. */
export interface VisitPayment {
  encounterId: string;
  /** What the clinic has kept, after refunds. */
  amountPaise: number;
  /** What came in, one entry per method. */
  payments: VisitPaymentPart[];
  /** What is still owed on it. Left out: nothing. */
  duePaise?: number;
  invoiceId?: string;
  invoiceNumber?: string;
  subtotalPaise?: number;
  gstPaise?: number;
  totalPaise?: number;
}

/**
 * Is the fee already paid the way it is being asked for? One method matches by method alone: its
 * amount is corrected in the money dock. A split must match in both amounts.
 */
export function samePayments(
  saved: readonly VisitPaymentPart[],
  asked: readonly VisitPaymentPart[],
): boolean {
  return (
    saved.length === asked.length &&
    asked.every((a) =>
      saved.some(
        (s) => s.method === a.method && (asked.length === 1 || s.amountPaise === a.amountPaise),
      ),
    )
  );
}

/**
 * What a money dock offers the front desk (T-115). Each money dock provides this under its own
 * capability name; the caller uses the first one the clinic has on. All functions run in the
 * caller's transaction.
 */
export interface VisitPayments {
  /**
   * Can one fee be paid by several methods together, or only in part? If not, the caller must not ask
   * `record` for it.
   */
  takesSplit: boolean;
  /**
   * Saves the fee as paid, part paid or due. Asking twice saves it once. All the payments are saved
   * or none is. A refusal undoes only its own writes and returns a code, so the caller's
   * transaction can go on.
   */
  record(
    tx: Tx,
    input: {
      clinicId: string;
      encounterId: string;
      patientId: string;
      userId: string;
      /** The whole fee. */
      amountPaise: number;
      /**
       * How it was paid, one entry per method, adding up to the fee. With `takesSplit` it can be
       * less, and the rest stays due. Empty: all of it is due.
       */
      payments: readonly { method: 'cash' | 'upi'; amountPaise: number }[];
      /** Optional GST override from reception (T-157). */
      applyGst?: boolean;
      gstBps?: number;
    },
  ): Promise<{
    error: string | null;
    /** The provider's meter to count, if a row was added. */ meter?: string;
    invoiceId?: string;
    invoiceNumber?: string;
    subtotalPaise?: number;
    gstPaise?: number;
    totalPaise?: number;
  }>;
  /** Optional GST defaults for reception forms (T-157). null: this clinic can't charge GST. */
  gstConfig?(tx: Tx, clinicId: string): Promise<VisitBillingGstConfig | null>;
  /**
   * The visit will not take place (its token was cancelled or skipped): what is still due on its fee
   * is not asked for any more. Money already taken stays until it is refunded in the money dock.
   */
  release?(
    tx: Tx,
    input: { clinicId: string; encounterId: string; userId: string; reason: string },
  ): Promise<void>;
  /** The fees saved for these visits. A visit left out has nothing saved, so its fee is due. */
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
