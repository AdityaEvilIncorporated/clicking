import { describe, expect, it } from 'vitest';
import type { RxDraft } from '@clinic-os/schemas';
import {
  adviceWasGiven,
  createListMatcher,
  diagnosisWasNamed,
  isErrand,
  postProcess,
  readable,
} from '../src/index';

// Made-up phrases only (D-004).
describe('a diagnosis is kept only when the doctor named it (T-125)', () => {
  it.each([
    ['Acute bronchitis', 'acute bronchitis ho gaya hai'],
    ['Simple viral fever and cold', 'yeh simple viral fever aur zukam hai'],
    ['Viral fever', 'viral bukhar lag raha hai'],
    ['Hypothyroidism', 'aapko haipothyroidism hai'],
    ['Hypertension', 'aapko hypertention hai'],
    ['Dengue', 'dengu lag raha hai'],
    ['Bacterial gastroenteritis', 'bacterial gastroentritis lag raha hai'],
    ['Pharyngitis', 'faringitis hai'],
    ['Early stage type 2 diabetes', 'ye early stage type two diabetes ki shuruat hai'],
    ['Ligament sprain', 'side ke ligament pe hai fracture nahi lag raha sprain hai'],
    ['Grade 1 fatty liver', 'ultrasound mein grade one fatty liver likha hai'],
  ])('keeps %s: "%s"', (name, quote) => expect(diagnosisWasNamed(name, quote)).toBe(true));

  it.each([
    ['Hypothyroidism', 'TSH 9.4 aa gaya hai'],
    ['Diabetes mellitus', 'Sugar ki reports le aaye? Fasting 164 hai, HbA1c 7.9% hai'],
    ['Acute tonsillitis', 'tonsils kafi laal hain aur sujan hai, bacterial infection lag raha hai'],
    ['Fracture', 'fracture nahi lag raha, sprain hai'],
    ['PCOS', 'PCOS ka koi sign nahi hai'],
    ['Pneumonia', 'pneumonia jaisa kuch nahi hai'],
    ['Pneumonia', 'no pneumonia'],
    ['Diabetes', 'aapko diabetes hai kya'],
    ['Diabetes', 'Diabetes hai?'],
    ['Viral hepatitis', 'viral fever hai'],
    ['', 'viral fever hai'],
    ['Hypothyroidism', 'Aapko hyperthyroidism hai.'],
    ['Hyperthyroidism', 'Aapko hypothyroidism hai.'],
    ['Hypothyroidism', 'aapko haiperthyroidism hai'],
    ['Hypotension', 'aapko hypertension hai'],
    ['Hypertension', 'aapko hypotension hai'],
    ['Hypoglycemia', 'hyperglycemia hai'],
    ['Hyperglycemia', 'hypoglycemia hai'],
    ['Tachycardia', 'bradycardia hai'],
    ['Bradycardia', 'tachycardia hai'],
    ['Bronchitis', 'bronchiolitis hai'],
    ['Hyperkalemia', 'hypercalcemia hai'],
    ['Type 1 diabetes', 'type 2 diabetes hai'],
  ])('leaves out "%s": "%s"', (name, quote) => expect(diagnosisWasNamed(name, quote)).toBe(false));
});

describe('advice is kept only when the doctor gave it (T-125)', () => {
  it.each([
    ['Eat curd rice', 'khane mein kya de sakte hain isko? dahi chawal, kela aur dal ka paani do'],
    ['Do not put oil in the ear', 'kaan mein tel ya paani kuch nahi jaana chahiye'],
    ['Avoid heavy lifting', 'bhaari saaman bilkul mat uthana'],
    ['Use mild soap', 'bahut garam paani se mat nahana aur mild soap use karo'],
    ['Eat curd rice and banana', 'dahi chawal aur kela sabse accha hai'],
    ['સવારે વૉક નહીં', 'subah walk pe abhi mat jana'],
    ['Take it after food', 'khali pet nahi leni hai, hamesha kuch khakar hi lena'],
  ])('keeps "%s"', (note, quote) => expect(adviceWasGiven(note, quote)).toBe(true));

  it.each([
    ['Use warm mustard oil', 'Doctor sahab ghar pe sarson ka garam tel daal sakte hain kya'],
    ['Use warm mustard oil', 'garam tel daal sakte hain kya? Bilkul nahi!'],
    ['Apply a hot compress', 'garam sikai bilkul mat karna abhi, sujan badh jayegi'],
    ['Strict diet control', 'Ab strict parhez karunga'],
    ['Rest', '...'],
  ])('leaves out "%s": "%s"', (note, quote) => expect(adviceWasGiven(note, quote)).toBe(false));
});

describe('other notes (T-125)', () => {
  it("an errand for the staff is not this patient's test", () => {
    expect(isErrand('woh ECG wali slip counter pe de do')).toBe(true);
    expect(isErrand('ek urine routine sample de jana')).toBe(false);
    expect(isErrand('ECG karwa lo, report leke aana')).toBe(false);
  });

  it("other letters become the doctor's words, when those are in Roman", () => {
    expect(readable('रोज वॉक करो', 'roz walk karo')).toBe('roz walk karo');
    expect(readable('રોજ વૉક', 'रोज वॉक करो')).toBe('રોજ વૉક');
    expect(readable('Walk 30 minutes – daily, 38 °C', 'roz walk karo')).toContain('Walk');
  });

  it('the draft holds only what the doctor said', async () => {
    const out = await postProcess({
      transcript: null,
      matcher: createListMatcher([]),
      providerId: 'test',
      draft: {
        chief_complaints: [
          { text: 'बुखार', source_quote: 'do din se bukhar hai', confidence: null },
        ],
        diagnosis: [
          {
            text: 'Hypothyroidism',
            certainty: 'provisional',
            source_quote: 'TSH 9.4 aa gaya hai',
            confidence: 0.9,
          },
          {
            text: 'Viral fever',
            certainty: null,
            source_quote: 'viral fever lag raha hai',
            confidence: 0.9,
          },
        ],
        investigations: [
          { name: 'ECG', source_quote: 'woh ECG wali slip counter pe de do' },
          { name: 'CBC', source_quote: 'CBC karwa lena' },
        ],
        advice: [
          { text: 'Use warm oil', source_quote: 'garam tel daal sakte hain kya' },
          { text: 'Rest', source_quote: 'do din aaram karo' },
        ],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: null,
        audio_quality: 'ok',
        medications: [],
      } satisfies RxDraft,
    });
    expect(out.rx.chief_complaints.map((c) => c.text)).toEqual(['do din se bukhar hai']);
    expect(out.rx.diagnosis.map((d) => d.text)).toEqual(['Viral fever']);
    expect(out.rx.investigations.map((i) => i.name)).toEqual(['CBC']);
    expect(out.rx.advice.map((a) => a.text)).toEqual(['Rest']);
  });
});
