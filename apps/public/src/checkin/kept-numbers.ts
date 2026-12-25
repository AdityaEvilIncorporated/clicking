/*
 * The check-in numbers given to this phone today, so that the page still shows them after a reload
 * or a second scan. They stay in this browser and are dropped the next day (IST). Nothing that was
 * typed is kept, not even the name: the next person to use the phone may be someone else.
 */

export interface KeptNumber {
  token: string;
  /** When the number was given, in ms. */
  at: number;
}

const keyOf = (slug: string) => `soma-checkin:${slug.trim().toLowerCase()}`;

const istDay = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

/** Was it given on this day (IST)? */
export const isToday = (at: number, now = Date.now()): boolean => istDay(at) === istDay(now);

const isKeptNumber = (v: unknown): v is KeptNumber => {
  const n = v as Partial<KeptNumber> | null;
  return typeof n?.token === 'string' && Number.isFinite(n.at);
};

/** Today's numbers, the newest last. Yesterday's are removed from the phone. */
export function readKeptNumbers(slug: string, now = Date.now()): KeptNumber[] {
  try {
    const raw = window.localStorage.getItem(keyOf(slug));
    if (!raw) return [];
    const saved: unknown = JSON.parse(raw);
    const today = (Array.isArray(saved) ? saved : [])
      .filter(isKeptNumber)
      .filter((n) => isToday(n.at, now));
    if (today.length === 0) window.localStorage.removeItem(keyOf(slug));
    return today;
  } catch {
    // Storage is off or unreadable, as in some private windows: the page then works without it.
    return [];
  }
}

export function keepNumbers(slug: string, numbers: readonly KeptNumber[]): void {
  try {
    window.localStorage.setItem(
      keyOf(slug),
      JSON.stringify(numbers.map(({ token, at }) => ({ token, at }))),
    );
  } catch {
    // As above: the number stays on the screen until the page is closed.
  }
}
