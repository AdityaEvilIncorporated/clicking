// Loads the made-up SAMPLE master into Postgres as GLOBAL rows (clinic_id NULL), for tests and
// local development. Runs as the migration owner role, never as clinic_app. Idempotent. A real
// list goes through upload.ts instead: its facts need a pharmacist's signature (T-057).
import type { Sql } from 'postgres';
import type { AllergyGroupRecord, BrandRecord, SaltRecord } from './parse';

export interface DrugMasterData {
  salts: SaltRecord[];
  allergyGroups: AllergyGroupRecord[];
  brands: BrandRecord[];
}

export interface ImportCounts {
  salts: number;
  allergyGroups: number;
  brands: number;
  aliases: number;
}

/**
 * Upserts salts, allergy groups, brands and aliases in one transaction. A brand's drug_classes
 * are the union of its salts' classes from the salt master; generic_salt is the display string
 * ("amoxicillin + clavulanic acid"). Brands and aliases no longer in the file are left alone
 * (removing master rows is a reviewed, manual step).
 */
export async function importDrugMaster(sql: Sql, data: DrugMasterData): Promise<ImportCounts> {
  return (await sql.begin(async (q) => {
    const [real] = await q`SELECT 1 FROM drug_lists WHERE status = 'active'`;
    if (real) throw new Error('a medicine list is live here: the made-up sample would mix with it');
    for (const s of data.salts) {
      await q`
        INSERT INTO salts (name, cdci_code, drug_classes, max_daily_mg, source)
        VALUES (${s.name}, ${s.cdci_code}, ${s.drug_classes}::text[], ${s.max_daily_mg}, 'sample')
        ON CONFLICT (name) DO UPDATE
          SET cdci_code = excluded.cdci_code, drug_classes = excluded.drug_classes,
              max_daily_mg = excluded.max_daily_mg, source = excluded.source, updated_at = now()`;
    }
    for (const g of data.allergyGroups) {
      await q`
        INSERT INTO allergy_groups (allergen, covers, source)
        VALUES (${g.allergen}, ${g.covers}::text[], 'sample')
        ON CONFLICT (allergen) DO UPDATE
          SET covers = excluded.covers, source = excluded.source, updated_at = now()`;
    }
    let aliases = 0;
    for (const b of data.brands) {
      const salts = b.ingredients.map((i) => i.salt);
      const [row] = await q<{ id: string }[]>`
        INSERT INTO drugs_master
          (clinic_id, brand_name, generic_salt, strength, dosage_form, manufacturer, schedule,
           source, ingredients, drug_classes)
        VALUES (NULL, ${b.brand_name}, ${salts.join(' + ')}, ${b.strength}, ${b.dosage_form},
                ${b.manufacturer}, ${b.schedule === 'OTC' ? null : b.schedule}, 'brand_csv',
                ${q.json(b.ingredients as never)},
                ARRAY(SELECT DISTINCT c FROM salts s, unnest(s.drug_classes) AS c
                       WHERE s.name = ANY(${salts}::text[]) ORDER BY c))
        ON CONFLICT (clinic_id, brand_key) DO UPDATE
          SET brand_name = excluded.brand_name, generic_salt = excluded.generic_salt,
              strength = excluded.strength, dosage_form = excluded.dosage_form,
              manufacturer = excluded.manufacturer, schedule = excluded.schedule,
              source = excluded.source, ingredients = excluded.ingredients,
              drug_classes = excluded.drug_classes, updated_at = now()
        RETURNING id`;
      for (const alias of b.aliases) {
        const res = await q`
          INSERT INTO alias_phonetics (drug_id, alias, dmetaphone)
          VALUES (${row?.id ?? null}, ${alias}, app.drug_phonetic(${alias}))
          ON CONFLICT (drug_id, alias) DO NOTHING`;
        aliases += res.count;
      }
    }
    return {
      salts: data.salts.length,
      allergyGroups: data.allergyGroups.length,
      brands: data.brands.length,
      aliases,
    };
  })) as ImportCounts;
}
