import type { SafetyRules } from '@clinic-os/safety';
import { baseKey, type MasterDrug } from '@clinic-os/scribe';
import { brandKey } from '../src/normalize';
import type { AudioClipCase } from './types';

function brandFamilyKey(brand: string): string {
  const nums = (brand.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
  return `${baseKey(brand)}|${nums}`;
}

export const OWNER_SET_SAFETY_RULES: SafetyRules = {
  max_daily_mg: {},
  allergy_map: {
    penicillin: ['amoxicillin', 'ampicillin', 'penicillin', 'piperacillin'],
    cephalosporin: ['cefixime', 'ceftriaxone', 'cefuroxime'],
    nsaids: [
      'ibuprofen',
      'diclofenac',
      'aceclofenac',
      'ketorolac',
      'naproxen',
      'etoricoxib',
      'mefenamic acid',
    ],
    sulfa: ['sulfamethoxazole', 'cotrimoxazole'],
  },
};

function inferDrugClasses(saltText: string): string[] {
  const classes: string[] = [];
  if (/\b(amoxicillin|ampicillin|penicillin|piperacillin)\b/i.test(saltText)) {
    classes.push('penicillin');
  }
  if (/\b(cefixime|ceftriaxone|cefuroxime)\b/i.test(saltText)) {
    classes.push('cephalosporin');
  }
  if (
    /\b(ibuprofen|diclofenac|aceclofenac|ketorolac|naproxen|etoricoxib|mefenamic)\b/i.test(saltText)
  ) {
    classes.push('nsaids');
  }
  return classes;
}

/**
 * Builds `MasterDrug` entries for `@clinic-os/scribe` from the formulary + clip `drugSalts` map.
 * Keeps `genericSalt: null` so model predictions never fail the D-007 `generic_salt === null`
 * contract check while still supplying `ingredients` and `drugClasses` to `runSafetyChecks`.
 */
export function buildMasterDrugs(
  formularyBrands: readonly string[],
  clips: readonly AudioClipCase[],
): MasterDrug[] {
  const byKey = new Map<string, MasterDrug>();
  const clipFamilies = new Set<string>();

  for (const clip of clips) {
    for (const [brand, saltText] of Object.entries(clip.drugSalts ?? {})) {
      const key = brandKey(brand);
      if (byKey.has(key)) continue;
      clipFamilies.add(brandFamilyKey(brand));
      const ingredients = saltText
        .split('+')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((salt) => ({ salt, strength_mg: null }));
      byKey.set(key, {
        id: null,
        brand,
        genericSalt: null,
        strength: null,
        form: null,
        schedule: null,
        ingredients,
        drugClasses: inferDrugClasses(saltText),
      });
    }
  }

  for (const brand of formularyBrands) {
    const key = brandKey(brand);
    if (byKey.has(key)) continue;
    if (clipFamilies.has(brandFamilyKey(brand))) continue;
    byKey.set(key, {
      id: null,
      brand,
      genericSalt: null,
      strength: null,
      form: null,
      schedule: null,
      ingredients: [],
      drugClasses: [],
    });
  }

  return [...byKey.values()];
}
