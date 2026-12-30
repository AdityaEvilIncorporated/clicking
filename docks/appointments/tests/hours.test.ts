import { describe, expect, it } from 'vitest';
import { DoctorHoursInputSchema } from '../api/schemas';
import { clashWith, fromWindows, NO_DAY, toWindows, weekInWords, type DayTimes } from '../ui/hours';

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

describe('one doctor in two clinics', () => {
  const mornings = [{ day: 1, start: '10:00', end: '13:00' }];
  const evenings = [
    { day: 1, start: '17:00', end: '20:00' },
    { day: 0, start: '11:00', end: '12:00' },
  ];

  it('may sit in both on one day, one after the other', () => {
    expect(clashWith(mornings, [{ name: 'Test East', windows: evenings }])).toBeNull();
    const straightAfter = [{ day: 1, start: '13:00', end: '14:00' }];
    expect(clashWith(mornings, [{ name: 'Test East', windows: straightAfter }])).toBeNull();
  });

  it('may not sit in both at the same time, and is told where they already are', () => {
    const late = [{ day: 1, start: '12:30', end: '17:30' }];
    expect(clashWith(late, [{ name: 'Test East', windows: evenings }])).toBe(
      'Monday: this doctor is at Test East from 5:00 PM to 8:00 PM.',
    );
  });

  it('reads a week out in words', () => {
    expect(weekInWords([...evenings, ...mornings])).toBe(
      'Monday, 10:00 AM to 1:00 PM and 5:00 PM to 8:00 PM; Sunday, 11:00 AM to 12:00 PM',
    );
    const days = [1, 2, 3, 5].map((day) => ({ day, start: '09:00', end: '12:00' }));
    expect(weekInWords(days)).toBe(
      'Monday to Wednesday, 9:00 AM to 12:00 PM; Friday, 9:00 AM to 12:00 PM',
    );
    expect(weekInWords([])).toBe('');
  });
});
