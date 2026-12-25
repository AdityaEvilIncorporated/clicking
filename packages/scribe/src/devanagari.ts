// The transcriber is asked for Roman letters, but a model sometimes answers in Devanagari. The
// number and cue checks read Roman Hinglish, so every spoken dose would then be removed (T-122).
// This maps the count, unit and cue words those checks use; every other word stays as it is, and a
// word missing here only means a value is left for the doctor to fill. Pure lookup, no guessing.

const ROMAN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    // Numbers
    shunya: 'शून्य',
    aadha: 'आधा आधी',
    dedh: 'डेढ़',
    dhai: 'ढाई',
    ek: 'एक',
    do: 'दो',
    teen: 'तीन',
    chaar: 'चार',
    paanch: 'पांच पाँच',
    chhe: 'छह छः छे छ',
    saat: 'सात',
    aath: 'आठ',
    nau: 'नौ',
    das: 'दस',
    gyarah: 'ग्यारह',
    barah: 'बारह',
    chaudah: 'चौदह',
    pandrah: 'पंद्रह पन्द्रह',
    bees: 'बीस',
    tees: 'तीस',
    chaalis: 'चालीस',
    pachaas: 'पचास',
    sau: 'सौ',
    // How often and how long
    baar: 'बार',
    din: 'दिन',
    dino: 'दिनों',
    hafte: 'हफ्ते हफ़्ते',
    hafta: 'हफ्ता हफ़्ता',
    hafton: 'हफ्तों हफ़्तों',
    mahine: 'महीने',
    mahina: 'महीना',
    mahinon: 'महीनों',
    ghante: 'घंटे घण्टे',
    ghanta: 'घंटा घण्टा',
    har: 'हर',
    roz: 'रोज रोज़',
    rozana: 'रोजाना रोज़ाना',
    subah: 'सुबह',
    dopahar: 'दोपहर',
    shaam: 'शाम',
    raat: 'रात',
    nashte: 'नाश्ते',
    aur: 'और',
    sone: 'सोने',
    sote: 'सोते',
    zarurat: 'जरूरत ज़रूरत',
    agar: 'अगर',
    jab: 'जब',
    tab: 'तब',
    hi: 'ही',
    ho: 'हो',
    toh: 'तो',
    abhi: 'अभी',
    turant: 'तुरंत तुरन्त',
    chhodkar: 'छोड़कर',
    doosre: 'दूसरे',
    chalu: 'चालू',
    jaari: 'जारी',
    chalne: 'चलने',
    chalate: 'चलाते',
    chalao: 'चलाओ',
    chalega: 'चलेगा',
    wahi: 'वही',
    lete: 'लेते',
    raho: 'रहो',
    rahiye: 'रहिए रहिये',
    rahna: 'रहना',
    band: 'बंद बन्द',
    mat: 'मत',
    nahi: 'नहीं',
    // Max-cap, SOS and count cues used by support checks (T-125)
    zyada: 'ज्यादा ज़्यादा',
    se: 'से',
    tak: 'तक',
    mein: 'में मे',
    kam: 'कम',
    sakte: 'सकते सकती',
    bhi: 'भी',
    goli: 'गोली गोलियां गोलियाँ',
    // Before `do` these make it the verb "give", not the number 2 (tokens.ts)
    de: 'दे',
    kar: 'कर',
    likh: 'लिख',
    le: 'ले',
    bata: 'बता',
    dikha: 'दिखा',
    rakh: 'रख',
    chala: 'चला',
    laga: 'लगा',
    lagwa: 'लगवा',
    khila: 'खिला',
    pila: 'पिला',
    bhej: 'भेज',
    chhod: 'छोड़',
    karwa: 'करवा',
    kara: 'करा',
    mangwa: 'मंगवा',
    nikal: 'निकाल',
  }).flatMap(([roman, words]) => words.split(' ').map((w) => [plain(w), roman])),
);

/** One spelling per word: no nukta dots, one nasal sign. */
function plain(word: string): string {
  return word
    .normalize('NFD')
    .replace(/\u093c/g, '')
    .replace(/\u0901/g, '\u0902');
}

const HAS_DEVANAGARI = /[\u0900-\u097f]/;

/** Devanagari digits as 0-9, so "६५०" and "650" are the same strength. */
export const asciiDigits = (text: string): string =>
  text.replace(/[\u0966-\u096f]/g, (d) => String(d.charCodeAt(0) - 0x0966));

/** The Roman spelling the checks know, or the word itself. */
export function romanWord(token: string): string {
  if (!HAS_DEVANAGARI.test(token)) return token;
  const key = plain(token);
  return Object.hasOwn(ROMAN, key) ? (ROMAN[key] as string) : key;
}
