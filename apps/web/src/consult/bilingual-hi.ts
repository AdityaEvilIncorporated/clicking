// Pure TypeScript Hindi (Devanagari) clinical instruction phrasing pack (T-042).
// Enforces two strict laws (AGENTS A1.3 & A2):
//   1. Single-language output: every non-null string returned here contains zero ASCII Latin letters
//      (`[A-Za-z]`). Untranslatable English free-text returns `null` rather than mixing EN/HI labels.
//   2. Extractive safety: `null` / `undefined` / blank inputs always return `null` — unspoken doses,
//      frequencies, durations, routes, or instructions are never invented.
import type { Duration, Frequency, Route, RxDraft } from '@clinic-os/schemas';

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const LATIN_LETTER_RE = /[A-Za-z]/;

/** True if `text` contains at least one Devanagari code point. */
export function hasDevanagari(text: string): boolean {
  return DEVANAGARI_RE.test(text);
}

/** True if `text` contains any ASCII Latin letter (`A-Z` or `a-z`). */
export function hasLatinLetters(text: string): boolean {
  return LATIN_LETTER_RE.test(text);
}

/** True when `text` contains Devanagari script and zero ASCII Latin letters. */
export function isSingleLanguageHindi(text: string): boolean {
  return hasDevanagari(text) && !hasLatinLetters(text);
}

const FREQUENCY_HI: Readonly<Record<string, string>> = {
  OD: 'दिन में एक बार (1-0-0)',
  BD: 'सुबह और रात (1-0-1)',
  TDS: 'सुबह, दोपहर और रात (1-1-1)',
  QID: 'दिन में चार बार (1-1-1-1)',
  HS: 'रात को सोते समय (0-0-1)',
  SOS: 'ज़रूरत पड़ने पर',
  PRN: 'ज़रूरत पड़ने पर',
  STAT: 'तुरंत एक खुराक',
  Q4H: 'हर 4 घंटे में',
  Q6H: 'हर 6 घंटे में',
  Q8H: 'हर 8 घंटे में',
  Q12H: 'हर 12 घंटे में',
  ALT_DAY: 'एक दिन छोड़कर',
  WEEKLY: 'सप्ताह में एक बार',
  MONTHLY: 'महीने में एक बार',
};

const PATTERN_SLOTS_3 = ['सुबह', 'दोपहर', 'रात'] as const;
const PATTERN_SLOTS_4 = ['सुबह', 'दोपहर', 'शाम', 'रात'] as const;
const PATTERN_RE = /^\d+(\.5)?(-\d+(\.5)?){2,3}$/;

/**
 * Translates an Rx frequency code (`OD`, `BD`, `TDS`, `SOS`, ...) or daily pattern (`1-0-1`,
 * `0.5-0-0.5`, `1-1-1-1`) into pure Devanagari. Returns `null` for `null`, blank, zero-only, or
 * unrecognized values.
 */
export function formatFrequencyHi(frequency: Frequency | string | null | undefined): string | null {
  if (typeof frequency !== 'string') return null;
  const trimmed = frequency.trim();
  if (trimmed === '') return null;
  if (isSingleLanguageHindi(trimmed)) return trimmed;

  const upper = trimmed.toUpperCase();
  if (Object.hasOwn(FREQUENCY_HI, upper)) return FREQUENCY_HI[upper] ?? null;

  if (!PATTERN_RE.test(upper)) return null;
  const parts = upper.split('-');
  const values = parts.map(Number);
  if (values.every((v) => v === 0)) return null;

  const slots = parts.length === 4 ? PATTERN_SLOTS_4 : PATTERN_SLOTS_3;
  const active = parts
    .map((raw, idx) => ((values[idx] ?? 0) > 0 ? `${slots[idx]} ${raw}` : null))
    .filter((s): s is string => s !== null);
  return active.join(', ');
}

/**
 * Translates an Rx duration (`{ value, unit }` or `'CONTINUE'`) into pure Devanagari.
 * Never invents a duration for `null`, `undefined`, or non-positive values.
 */
export function formatDurationHi(duration: Duration | null | undefined): string | null {
  if (duration === null || duration === undefined) return null;
  if (duration === 'CONTINUE') return 'अगली जांच तक जारी रखें';
  const { value, unit } = duration;
  if (!Number.isFinite(value) || value <= 0) return null;
  if (unit === 'days') return `${value} दिन तक`;
  if (unit === 'weeks') return `${value} सप्ताह तक`;
  return value === 1 ? '1 महीने तक' : `${value} महीने तक`;
}

const ROUTE_HI: Readonly<Record<Route, string>> = {
  oral: 'मुंह से लें',
  topical: 'त्वचा पर लगाएं',
  inhalation: 'सांस से लें',
  nasal: 'नाक में डालें',
  ophthalmic: 'आंख में डालें',
  otic: 'कान में डालें',
  sublingual: 'जीभ के नीचे रखें',
  rectal: 'गुदा मार्ग से',
  vaginal: 'योनि मार्ग से',
  intramuscular: 'मांसपेशी में इंजेक्शन',
  intravenous: 'नस में इंजेक्शन',
  subcutaneous: 'त्वचा के नीचे इंजेक्शन',
};

/** Translates a standard Rx route enum into pure Devanagari. Returns `null` when absent/unknown. */
export function formatRouteHi(route: Route | null | undefined): string | null {
  if (route === null || route === undefined) return null;
  if (Object.hasOwn(ROUTE_HI, route)) return ROUTE_HI[route];
  return null;
}

const DOSE_UNIT_HI: Readonly<Record<string, { singular: string; plural: string }>> = {
  tab: { singular: 'गोली', plural: 'गोलियां' },
  tabs: { singular: 'गोली', plural: 'गोलियां' },
  tablet: { singular: 'गोली', plural: 'गोलियां' },
  tablets: { singular: 'गोली', plural: 'गोलियां' },
  cap: { singular: 'कैप्सूल', plural: 'कैप्सूल' },
  caps: { singular: 'कैप्सूल', plural: 'कैप्सूल' },
  capsule: { singular: 'कैप्सूल', plural: 'कैप्सूल' },
  capsules: { singular: 'कैप्सूल', plural: 'कैप्सूल' },
  ml: { singular: 'मिली', plural: 'मिली' },
  mg: { singular: 'मिग्रा', plural: 'मिग्रा' },
  mcg: { singular: 'माइक्रोग्रा', plural: 'माइक्रोग्रा' },
  g: { singular: 'ग्राम', plural: 'ग्राम' },
  gm: { singular: 'ग्राम', plural: 'ग्राम' },
  iu: { singular: 'आईयू', plural: 'आईयू' },
  unit: { singular: 'यूनिट', plural: 'यूनिट' },
  units: { singular: 'यूनिट', plural: 'यूनिट' },
  drop: { singular: 'बूंद', plural: 'बूंदें' },
  drops: { singular: 'बूंद', plural: 'बूंदें' },
  puff: { singular: 'पफ', plural: 'पफ' },
  puffs: { singular: 'पफ', plural: 'पफ' },
  spray: { singular: 'स्प्रे', plural: 'स्प्रे' },
  sprays: { singular: 'स्प्रे', plural: 'स्प्रे' },
  sachet: { singular: 'सैशे', plural: 'सैशे' },
  sachets: { singular: 'सैशे', plural: 'सैशे' },
  tsp: { singular: 'छोटा चम्मच', plural: 'छोटे चम्मच' },
  teaspoon: { singular: 'छोटा चम्मच', plural: 'छोटे चम्मच' },
  teaspoons: { singular: 'छोटे चम्मच', plural: 'छोटे चम्मच' },
  tbsp: { singular: 'बड़ा चम्मच', plural: 'बड़े चम्मच' },
  tablespoon: { singular: 'बड़ा चम्मच', plural: 'बड़े चम्मच' },
  tablespoons: { singular: 'बड़े चम्मच', plural: 'बड़े चम्मच' },
  spoon: { singular: 'चम्मच', plural: 'चम्मच' },
  spoons: { singular: 'चम्मच', plural: 'चम्मच' },
  inj: { singular: 'इंजेक्शन', plural: 'इंजेक्शन' },
  injection: { singular: 'इंजेक्शन', plural: 'इंजेक्शन' },
  amp: { singular: 'एम्प्यूल', plural: 'एम्प्यूल' },
  ampoule: { singular: 'एम्प्यूल', plural: 'एम्प्यूल' },
  vial: { singular: 'वायल', plural: 'वायल' },
  patch: { singular: 'पैच', plural: 'पैच' },
  patches: { singular: 'पैच', plural: 'पैच' },
  suppository: { singular: 'सपोज़िटरी', plural: 'सपोज़िटरी' },
  suppositories: { singular: 'सपोज़िटरी', plural: 'सपोज़िटरी' },
  application: { singular: 'लेप', plural: 'लेप' },
  applications: { singular: 'लेप', plural: 'लेप' },
};

const DOSE_PHRASE_HI: Readonly<Record<string, string>> = {
  'apply thin layer': 'पतली परत लगाएं',
  'apply thinly': 'पतली परत लगाएं',
  'thin layer': 'पतली परत',
  'apply locally': 'प्रभावित जगह पर लगाएं',
  'one puff': '1 पफ',
  'half tablet': 'आधी गोली',
  'half tab': 'आधी गोली',
};

const DOSE_QTY_UNIT_RE = /^(\d+(?:\.\d+)?|\d+\/\d+)\s*([a-z]+)$/i;

/**
 * Translates common spoken/typed dose expressions (`"1 tablet"`, `"2 drops"`, `"5 ml"`,
 * `"0.5 tablet"`, `"1/2 tablet"`, `"apply thin layer"`) into pure Devanagari.
 * Returns `null` for `null`, blank, or untranslatable English text.
 */
export function formatDoseHi(dose: string | null | undefined): string | null {
  if (typeof dose !== 'string') return null;
  const trimmed = dose.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return null;
  if (isSingleLanguageHindi(trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(DOSE_PHRASE_HI, lower)) return DOSE_PHRASE_HI[lower] ?? null;

  const match = DOSE_QTY_UNIT_RE.exec(lower);
  if (!match) return null;

  const qtyText = match[1];
  const unitKey = match[2];
  if (qtyText === undefined || unitKey === undefined) return null;
  if (!Object.hasOwn(DOSE_UNIT_HI, unitKey)) return null;
  const unit = DOSE_UNIT_HI[unitKey];
  if (!unit) return null;

  if (qtyText === '1/2' || qtyText === '0.5') {
    if (unitKey === 'tablet' || unitKey === 'tablets' || unitKey === 'tab' || unitKey === 'tabs') {
      return 'आधी गोली';
    }
    return `आधा ${unit.singular}`;
  }
  const numericQty = qtyText.includes('/')
    ? Number(qtyText.split('/')[0]) / Number(qtyText.split('/')[1])
    : Number(qtyText);
  if (!Number.isFinite(numericQty) || numericQty <= 0) return null;

  const label = numericQty === 1 ? unit.singular : unit.plural;
  return `${qtyText} ${label}`;
}

const TIMING_HI_PATTERNS: readonly [RegExp, string][] = [
  // Meal / food timing
  [/^after\s+(food|meals?)$/i, 'खाना खाने के बाद'],
  [/^before\s+(food|meals?)$/i, 'खाना खाने से पहले'],
  [/^with\s+(food|meals?)$/i, 'खाने के साथ'],
  [/^after\s+breakfast$/i, 'नाश्ते के बाद'],
  [/^before\s+breakfast$/i, 'नाश्ते से पहले'],
  [/^after\s+lunch$/i, 'दोपहर के खाने के बाद'],
  [/^before\s+lunch$/i, 'दोपहर के खाने से पहले'],
  [/^after\s+dinner$/i, 'रात के खाने के बाद'],
  [/^before\s+dinner$/i, 'रात के खाने से पहले'],
  [/^(on\s+)?empty\s+stomach$/i, 'खाली पेट'],
  // Time of day
  [/^(at|before)\s+bedtime$/i, 'रात को सोते समय'],
  [/^at\s+night$/i, 'रात को'],
  [/^in\s+the\s+morning$/i, 'सुबह'],
  [/^in\s+the\s+afternoon$/i, 'दोपहर में'],
  [/^in\s+the\s+evening$/i, 'शाम को'],
  [/^morning\s+and\s+night$/i, 'सुबह और रात'],
  [/^morning\s+and\s+evening$/i, 'सुबह और शाम'],
  // Liquids & preparation
  [/^with\s+warm\s+water$/i, 'गुनगुने पानी के साथ'],
  [/^with\s+plenty\s+of\s+water$/i, 'भरपूर पानी के साथ'],
  [/^with\s+water$/i, 'पानी के साथ'],
  [/^with\s+warm\s+milk$/i, 'गुनगुने दूध के साथ'],
  [/^with\s+milk$/i, 'दूध के साथ'],
  [/^with\s+honey$/i, 'शहद के साथ'],
  [/^dissolve\s+in\s+water$/i, 'पानी में घोलकर लें'],
  [/^mix\s+with\s+water$/i, 'पानी में मिलाकर लें'],
  [/^shake\s+well(\s+before\s+use)?$/i, 'इस्तेमाल से पहले अच्छी तरह हिलाएं'],
  // Symptom conditions (SOS/PRN)
  [/^(if|for)\s+fever\s+(or|and)\s+pain$/i, 'बुखार या दर्द होने पर'],
  [/^(if|for)\s+fever$/i, 'बुखार होने पर'],
  [/^(if|for)\s+pain$/i, 'दर्द होने पर'],
  [/^(if|for)\s+acidity$/i, 'एसिडिटी होने पर'],
  [/^(if|for)\s+vomiting$/i, 'उल्टी होने पर'],
  [/^(if|for)\s+nausea$/i, 'जी मिचलाने पर'],
  [/^(if|for)\s+loose\s+motions?$/i, 'दस्त होने पर'],
  [/^(if|for)\s+cough$/i, 'खांसी होने पर'],
  [/^(if|for)\s+breathlessness$/i, 'सांस फूलने पर'],
  [/^(if|for)\s+headache$/i, 'सिरदर्द होने पर'],
  [/^(if|for)\s+dizziness$/i, 'चक्कर आने पर'],
  [/^(if|for)\s+itching$/i, 'खुजली होने पर'],
  [/^(if|as)\s+needed$/i, 'ज़रूरत पड़ने पर'],
  // Administration & safety advice
  [/^chew\s+well$/i, 'अच्छी तरह चबाकर लें'],
  [/^swallow\s+whole$/i, 'पूरा निगलें'],
  [/^do\s+not\s+crush$/i, 'पीसकर न लें'],
  [/^do\s+not\s+chew$/i, 'चबाकर न लें'],
  [/^dissolve\s+under\s+(the\s+)?tongue$/i, 'जीभ के नीचे घुलने दें'],
  [/^(for\s+)?external\s+use(\s+only)?$/i, 'केवल बाहरी उपयोग के लिए'],
  [/^apply\s+externally$/i, 'बाहरी त्वचा पर लगाएं'],
  [/^gargle\s+and\s+spit$/i, 'गरारे करके थूक दें'],
  [/^inhale\s+deeply$/i, 'गहरी सांस के साथ लें'],
  [/^rinse\s+mouth\s+after\s+use$/i, 'उपयोग के बाद कुल्ला करें'],
  [/^avoid\s+alcohol$/i, 'शराब से परहेज़ करें'],
  [/^avoid\s+dairy(\s+products)?$/i, 'दूध व डेयरी से परहेज़ करें'],
  [/^avoid\s+sunlight$/i, 'धूप से बचें'],
  [/^complete\s+(the\s+)?full\s+course$/i, 'पूरा कोर्स अवश्य पूरा करें'],
  [/^do\s+not\s+stop\s+suddenly$/i, 'अचानक बंद न करें'],
  [/^continue\s+until\s+review$/i, 'अगली जांच तक जारी रखें'],
  [/^as\s+directed$/i, 'चिकित्सक के निर्देशानुसार'],
];

function translateSingleClauseHi(clause: string): string | null {
  const trimmed = clause.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return null;
  if (isSingleLanguageHindi(trimmed)) return trimmed;
  for (const [pattern, hi] of TIMING_HI_PATTERNS) {
    if (pattern.test(trimmed)) return hi;
  }
  return null;
}

/**
 * Translates common Rx timing/food/condition instructions (single phrase or comma/semicolon
 * compound list like `"after food, with warm water"`) into pure Devanagari.
 * Returns `null` if input is empty or any clause cannot be safely translated (strict single-language).
 */
export function formatTimingInstructionHi(instructions: string | null | undefined): string | null {
  if (typeof instructions !== 'string') return null;
  const trimmed = instructions.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return null;
  if (isSingleLanguageHindi(trimmed)) return trimmed;

  const single = translateSingleClauseHi(trimmed);
  if (single !== null) return single;

  if (!/[,;]/.test(trimmed)) return null;
  const parts = trimmed
    .split(/[,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const translated: string[] = [];
  for (const part of parts) {
    const hi = translateSingleClauseHi(part);
    if (hi === null) return null;
    translated.push(hi);
  }
  return translated.join(', ');
}

const FOLLOW_UP_CONDITIONS_HI: readonly [RegExp, string][] = [
  [/^if\s+fever\s+persists$/i, 'बुखार जारी रहने पर'],
  [/^if\s+symptoms\s+persist$/i, 'लक्षण बने रहने पर'],
  [/^if\s+pain\s+persists$/i, 'दर्द जारी रहने पर'],
  [/^if\s+not\s+better$/i, 'आराम न मिलने पर'],
  [/^with\s+(lab\s+)?reports?$/i, 'जांच रिपोर्ट के साथ'],
  [/^for\s+review$/i, 'समीक्षा के लिए'],
  [/^in\s+emergency$/i, 'आपात स्थिति में तुरंत दिखाएं'],
];

/**
 * Translates `follow_up` into pure Devanagari. Omits untranslatable English `condition` text
 * rather than mixing EN/HI labels.
 */
export function formatFollowUpHi(followUp: RxDraft['follow_up'] | undefined): string | null {
  if (!followUp) return null;
  const parts: string[] = [];
  if (
    followUp.after_days !== null &&
    Number.isFinite(followUp.after_days) &&
    followUp.after_days > 0
  ) {
    parts.push(`${followUp.after_days} दिन बाद पुनः दिखाएं`);
  }
  if (followUp.condition) {
    const trimmed = followUp.condition.trim().replace(/\s+/g, ' ');
    if (isSingleLanguageHindi(trimmed)) {
      parts.push(trimmed);
    } else {
      const hit = FOLLOW_UP_CONDITIONS_HI.find(([re]) => re.test(trimmed));
      if (hit) parts.push(hit[1]);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface HindiInstructionInput {
  dose: string | null;
  frequency: Frequency | null;
  duration: Duration | null;
  route: Route | null;
  instructions: string | null;
}

/**
 * Builds a single-language Devanagari instruction line from the present, safely translatable
 * fields of a medication row. Returns `null` if no field is present/translatable — never invents
 * unspoken values and never mixes English labels.
 */
export function formatMedicationInstructionHi(med: HindiInstructionInput): string | null {
  const parts = [
    formatDoseHi(med.dose),
    formatFrequencyHi(med.frequency),
    formatRouteHi(med.route),
    formatTimingInstructionHi(med.instructions),
    formatDurationHi(med.duration),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface HindiSectionLabels {
  patient: string;
  date: string;
  complaints: string;
  diagnosis: string;
  medications: string;
  investigations: string;
  advice: string;
  followUp: string;
  registrationNo: string;
  signature: string;
}

/** Pure Devanagari section headings (zero Latin characters). */
export function getHindiSectionLabels(): HindiSectionLabels {
  return {
    patient: 'मरीज़',
    date: 'दिनांक',
    complaints: 'मुख्य लक्षण',
    diagnosis: 'निदान',
    medications: 'दवाइयां',
    investigations: 'जांच',
    advice: 'सलाह',
    followUp: 'पुनः परामर्श',
    registrationNo: 'पंजीकरण क्र.',
    signature: 'चिकित्सक के हस्ताक्षर',
  };
}
