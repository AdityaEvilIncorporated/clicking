import { describe, expect, it } from 'vitest';
import { DoctorHoursInputSchema } from '../api/schemas';
import { fromWindows, NO_DAY, toWindows, type DayTimes } from '../ui/hours';

const day = (more: Partial<DayTimes>): DayTimes => ({ ...NO_DAY, ...more });

describe('appointment hours as typed', () => {
  it('saves two sittings in order, skips empty days and reads back the same', () => {
    const windows = toWindows(
      { 1: day({ from1: '17:00', to1: '19:00', from2: '10:00', to2: '13:00' }), 2: NO_DAY },
      15,
    );
    expect(windows).toEqual([
      { day: 1, start: '10:00', end: '13:00' },
      { day: 1, start: '17:00', end: '19:00' },
    ]);
    expect(toWindows(fromWindows(windows), 15)).toEqual(windows);
    expect(DoctorHoursInputSchema.safeParse({ slotMins: 15, windows }).success).toBe(true);
  });

  it('says what is wrong with a time, naming the day', () => {
    expect(() => toWindows({ 3: day({ from1: '10:00' }) }, 15)).toThrow(/Wednesday: enter both/);
    expect(() => toWindows({ 0: day({ from1: '10:00', to1: '10:10' }) }, 15)).toThrow(
      /Sunday: .*at least 15 minutes/,
    );
    expect(() =>
      toWindows({ 5: day({ from1: '10:00', to1: '12:00', from2: '11:00', to2: '13:00' }) }, 15),
    ).toThrow(/Friday: the two sittings overlap/);
  });
});
