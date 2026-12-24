import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';

/** An earlier prescription copied into this visit. Every listed dose must be confirmed. */
export interface RepeatedRx {
  rx: RxDraft;
  confirm: ReadonlySet<number>;
}

/** Copies a past prescription: today's complaints and follow-up are never carried over. */
export function repeatFrom(past: RxDraft): RepeatedRx {
  return {
    rx: {
      audio_quality: null,
      chief_complaints: [],
      diagnosis: past.diagnosis.map((d) => ({ ...d, source_quote: null, confidence: null })),
      investigations: past.investigations.map((i) => ({ ...i, source_quote: null })),
      advice: past.advice.map((a) => ({ ...a, source_quote: null })),
      prior_meds_mentioned_not_prescribed: [],
      follow_up: null,
      medications: past.medications.map((m) => ({ ...m, source_quote: null, confidence: null })),
    },
    confirm: new Set(past.medications.map((_, i) => i)),
  };
}

/** The Quick Dictation dock's own copy, or null: the caller then uses the visit history. */
export async function fetchRepeatFromDock(encounterId: string): Promise<RepeatedRx | null> {
  try {
    const res = await fetch(
      `/api/d/quick-dictate/encounters/${encodeURIComponent(encounterId)}/repeat-last`,
      { method: 'POST', credentials: 'same-origin' },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; draft?: unknown; needs_confirm?: unknown };
    const parsed = RxDraftSchema.safeParse(body.draft);
    if (!body.ok || !parsed.success) return null;
    return {
      rx: parsed.data,
      confirm: new Set(
        Array.isArray(body.needs_confirm)
          ? body.needs_confirm.filter((i): i is number => typeof i === 'number')
          : parsed.data.medications.map((_, i) => i),
      ),
    };
  } catch {
    return null;
  }
}
