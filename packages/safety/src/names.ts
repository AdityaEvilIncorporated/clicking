// One name for a substance that has two official names (T-057). India writes "paracetamol" and
// "salbutamol"; the national medicine list (CDCI) follows the American names, "acetaminophen" and
// "albuterol". Without this, an allergy written as "paracetamol" would miss a listed brand.
//
// Only names of the very same substance belong here, or spellings of one name. Never a salt, a
// hydrate, an isomer or a group: whether those count as the same medicine is for the pharmacist to
// sign (T-128).

/** Other name → the name Soma uses, whole words only, all lower case. */
export const SAME_SUBSTANCE_NAMES: Readonly<Record<string, string>> = {
  // American name → name used in India
  acetaminophen: 'paracetamol',
  albuterol: 'salbutamol',
  levalbuterol: 'levosalbutamol',
  epinephrine: 'adrenaline',
  norepinephrine: 'noradrenaline',
  glyburide: 'glibenclamide',
  isoproterenol: 'isoprenaline',
  lidocaine: 'lignocaine',
  meperidine: 'pethidine',
  metaproterenol: 'orciprenaline',
  phytonadione: 'phytomenadione',
  rifampin: 'rifampicin',
  scopolamine: 'hyoscine',
  // Spellings a person may type → the spelling in the list
  'acetylsalicylic acid': 'aspirin',
  aciclovir: 'acyclovir',
  amoxycillin: 'amoxicillin',
  cefalexin: 'cephalexin',
  chlorphenamine: 'chlorpheniramine',
  ciclosporin: 'cyclosporine',
  cyclosporin: 'cyclosporine',
  colecalciferol: 'cholecalciferol',
  dicycloverine: 'dicyclomine',
  frusemide: 'furosemide',
  'glyceryl trinitrate': 'nitroglycerin',
  mesalazine: 'mesalamine',
  sulphamethoxazole: 'sulfamethoxazole',
  sulphasalazine: 'sulfasalazine',
  torasemide: 'torsemide',
};

/**
 * Words that name only the salt, hydrate or ester of a substance: "amlodipine besylate". They say
 * nothing about which medicine it is, so two names that share only these are not alike. Used to find
 * names worth a second look, never to say that two names are one medicine (T-128, T-140).
 */
export const SALT_WORDS: readonly string[] = (
  'acetate acid anhydrous axetil benzoate besilate besylate bisulfate bitartrate bromide butylbromide ' +
  'calcium carbonate chloride citrate decanoate diacetate dihydrate dihydrochloride dinitrate ' +
  'dipropionate disodium edisylate fumarate furoate gluconate hemihydrate hydrate hydrobromide ' +
  'hydrochloride hydroxide iodide isethionate lactate lactobionate magnesium malate maleate meglumine ' +
  'mesilate mesylate monohydrate mononitrate napsylate nitrate oxalate oxide palmitate pamoate ' +
  'phosphate pivalate pivoxil potassium proxetil propionate salicylate sodium succinate sulfate ' +
  'sulphate tartrate tosylate trihydrate tromethamine valerate zinc'
).split(' ');

/** Shared by unrelated substances, wherever they stand in the name. */
const COMMON_WORDS = new Set([...SALT_WORDS, 'alcohol', 'extract', 'human', 'vitamin']);

/**
 * Whether two different substance names share a word that says something: "amlodipine" and
 * "amlodipine besylate" do, "metformin hydrochloride" and "cetirizine hydrochloride" don't. A salt
 * word counts when both names start with it: "calcium carbonate" and "calcium citrate".
 */
export function shareAWord(a: string, b: string): boolean {
  const words = (name: string): string[] => withOneName(name).match(/\p{L}{4,}/gu) ?? [];
  const [mine, others] = [words(a), words(b)];
  if (mine[0] !== undefined && mine[0] === others[0] && mine[0] !== 'vitamin') return true;
  return mine.some((w) => !COMMON_WORDS.has(w) && others.includes(w));
}

const OTHER_NAME = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${Object.keys(SAME_SUBSTANCE_NAMES).join('|')})(?![\\p{L}\\p{N}])`,
  'giu',
);

/** The same text with each other name replaced. A capital first letter stays a capital. */
export function withOneName(text: string): string {
  return text.replace(OTHER_NAME, (found) => {
    const name = SAME_SUBSTANCE_NAMES[found.toLowerCase()] ?? found;
    return /^\p{Lu}/u.test(found) ? name.charAt(0).toUpperCase() + name.slice(1) : name;
  });
}
