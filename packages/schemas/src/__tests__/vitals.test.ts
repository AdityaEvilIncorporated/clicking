import { describe, expect, it } from 'vitest';
import { mergeVitals, parseVitalsText, readVitals } from '../vitals';

const DESK = {
  bp_systolic: 142,
  bp_diastolic: 88,
  pulse_bpm: 86,
  temperature_f: 99.4,
  spo2_pct: 97,
  weight_kg: 72,
  height_cm: 170,
};
const CONSULT = { bp: '142/88', pulse: 86, temp_f: 99.4, spo2: 97, weight_kg: 72, height_cm: 170 };

describe('readVitals', () => {
  it('reads what the desk, the consultation and the vitals box saved into one shape', () => {
    expect(readVitals(DESK)).toEqual({ vitals: DESK, unread: [] });
    expect(readVitals(CONSULT)).toEqual({ vitals: DESK, unread: [] });
    expect(readVitals({ bp_sys: 142, bp_dia: 88 }).vitals).toEqual({
      bp_systolic: 142,
      bp_diastolic: 88,
    });
    expect(readVitals({ temp_f: '99.4', pulse: ' 86 ' }).vitals).toEqual({
      temperature_f: 99.4,
      pulse_bpm: 86,
    });
  });

  it('takes the later one when a visit has both: the doctor’s edit after the desk', () => {
    const both = { ...DESK, bp: '120/80', pulse: 70 };
    expect(readVitals(both).vitals).toEqual({
      ...DESK,
      bp_systolic: 120,
      bp_diastolic: 80,
      pulse_bpm: 70,
    });
  });

  it('never invents a number: what can’t be read is given back as it was saved', () => {
    expect(readVitals({ bp: '120' })).toEqual({ vitals: {}, unread: ['BP 120'] });
    expect(readVitals({ bp_sys: 138 })).toEqual({ vitals: {}, unread: ['BP 138/?'] });
    expect(readVitals({ bp_systolic: 80, bp_diastolic: 120 })).toEqual({
      vitals: {},
      unread: ['BP 80/120'],
    });
    expect(readVitals({ temp_f: 'warm', spo2: 400 })).toEqual({
      vitals: {},
      unread: ['Temperature warm', 'SpO2 400'],
    });
  });

  it.each([null, undefined, {}, 'x', 5, { chief_complaint: 'cough' }, { bp: '', pulse: null }])(
    'finds nothing in %j',
    (stored) => {
      expect(readVitals(stored)).toEqual({ vitals: {}, unread: [] });
    },
  );
});

describe('mergeVitals', () => {
  it('replaces a value, removes a null, keeps the rest, and leaves only the new names', () => {
    expect(
      mergeVitals({ ...CONSULT, chief_complaint: 'cough' }, { pulse_bpm: 90, weight_kg: null }),
    ).toEqual({
      chief_complaint: 'cough',
      bp_systolic: 142,
      bp_diastolic: 88,
      pulse_bpm: 90,
      temperature_f: 99.4,
      spo2_pct: 97,
      height_cm: 170,
    });
  });

  it('keeps what can’t be read until it is measured again', () => {
    expect(mergeVitals({ bp: '120' }, { pulse_bpm: 90 })).toEqual({ bp: '120', pulse_bpm: 90 });
    expect(mergeVitals({ bp: '120' }, { bp_systolic: 120, bp_diastolic: 80 })).toEqual({
      bp_systolic: 120,
      bp_diastolic: 80,
    });
  });

  it('starts from nothing', () => {
    expect(mergeVitals(null, { spo2_pct: 98 })).toEqual({ spo2_pct: 98 });
  });
});

describe('parseVitalsText', () => {
  it('reads typed values with their units', () => {
    expect(
      parseVitalsText({
        bp: ' 142 / 88 ',
        temp: '99.4°F',
        pulse: '86 bpm',
        weight: '72 kg',
        spo2: '97%',
        height: '170cm',
      }),
    ).toEqual({ vitals: DESK, problems: [] });
  });

  it('empty means not measured, and a field left out stays out', () => {
    expect(parseVitalsText({ bp: '', pulse: ' ' })).toEqual({
      vitals: { bp_systolic: null, bp_diastolic: null, pulse_bpm: null },
      problems: [],
    });
  });

  it.each(['120', '120/', '/80', '80/120', '120/80/60', 'high'])('refuses the BP %j', (bp) => {
    const { vitals, problems } = parseVitalsText({ bp, pulse: '80' });
    expect(vitals).toEqual({ pulse_bpm: 80 });
    expect(problems).toEqual([`BP “${bp}” can't be read. Type both numbers, like 120/80.`]);
  });

  it('names every field that can’t be read', () => {
    expect(
      parseVitalsText({ temp: '37', weight: '-4', pulse: '86.5', spo2: '9' }).problems,
    ).toHaveLength(4);
  });
});
