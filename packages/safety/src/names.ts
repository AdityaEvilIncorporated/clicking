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
