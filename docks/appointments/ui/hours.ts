import type { HoursWindow } from './api-client';

/** Two sittings of one day, as typed. An empty string is a time nobody entered. */
export interface DayTimes {
  from1: string;
  to1: string;
  from2: string;
  to2: string;
}

/** By day of the week, 0 is Sunday. A day left out is empty. */
export type Week = Partial<Record<number, DayTimes>>;

export const NO_DAY: DayTimes = { from1: '', to1: '', from2: '', to2: '' };

export const WEEK = [
  { day: 1, name: 'Monday' },
  { day: 2, name: 'Tuesday' },
  { day: 3, name: 'Wednesday' },
  { day: 4, name: 'Thursday' },
  { day: 5, name: 'Friday' },
  { day: 6, name: 'Saturday' },
  { day: 0, name: 'Sunday' },
] as const;

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function fromWindows(windows: readonly HoursWindow[]): Week {
  const week: Week = {};
  for (const { day } of WEEK) {
    const [first, second] = windows
      .filter((w) => w.day === day)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (!first) continue;
    week[day] = {
      from1: first.start,
      to1: first.end,
      from2: second?.start ?? '',
      to2: second?.end ?? '',
    };
  }
  return week;
}

/** What to save. Throws the words to show when a time is missing or wrong. */
export function toWindows(week: Week, slotMins: number): HoursWindow[] {
  return WEEK.flatMap(({ day, name }) => {
    const t = week[day] ?? NO_DAY;
    const sittings = (
      [
        [t.from1, t.to1],
        [t.from2, t.to2],
      ] as const
    )
      .filter(([start, end]) => start || end)
      .map(([start, end]) => {
        if (!start || !end) throw new Error(`${name}: enter both times, from and to.`);
        if (minutes(end) - minutes(start) < slotMins) {
          throw new Error(`${name}: “to” must be at least ${slotMins} minutes after “from”.`);
        }
        return { day, start, end };
      })
      .sort((a, b) => a.start.localeCompare(b.start));
    const [first, second] = sittings;
    if (first && second && second.start < first.end) {
      throw new Error(`${name}: the two sittings overlap.`);
    }
    return sittings;
  });
}
