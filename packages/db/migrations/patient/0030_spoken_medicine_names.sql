-- T-140: medicines the way doctors say them. Two more ways to find a brand, used only when a number
-- was said. What they find is offered to the doctor and never chosen for them (matchDrug decides).
-- Also the release date of the live list, for the credit line its licence asks for.

-- 'augmentin' → 'augmentinduo'.
CREATE INDEX drugs_master_base_key_prefix_idx ON drugs_master (base_key text_pattern_ops);
-- Hash, because the substances of a multivitamin can be too long for an ordinary index.
CREATE INDEX drugs_master_generic_salt_idx ON drugs_master USING hash (generic_salt);

-- why = 'longer_name': a brand whose name starts with the one that was said.
-- why = 'substance': a brand of exactly one substance, which was said by name, in this strength.
-- p_base: the name without digits. p_substance: the words that were said, lower case. p_salt_words:
-- words that only name a salt or hydrate, so 'metformin' also finds 'metformin hydrochloride'.
-- p_strengths: how the number may be written in the list: {'500 mg','0.5 g',...}.
-- SECURITY DEFINER for the same reason as app.drug_candidates, with the same limits on what it reads.
CREATE FUNCTION app.drug_offers(
  p_base text, p_substance text, p_salt_words text[], p_strengths text[], p_doctor uuid)
RETURNS TABLE (drug_id uuid, why text)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 50
SET search_path = pg_catalog
AS $$
  WITH q AS MATERIALIZED (
    SELECT app.current_clinic_id() AS clinic
     WHERE app.current_user_id() IS NOT NULL AND p_base ~ '^[a-z]{3,}$'
  ),
  names AS MATERIALIZED (
    SELECT s.name FROM q CROSS JOIN public.salts s
     WHERE s.name = p_substance
        OR (starts_with(s.name, p_substance || ' ')
            AND string_to_array(substr(s.name, length(p_substance) + 2), ' ') <@ p_salt_words)
  )
  (SELECT d.id, 'longer_name'
     FROM q JOIN public.drugs_master d ON d.base_key OPERATOR(pg_catalog.~>~) p_base
      -- '{' comes right after 'z': every name that starts with p_base. LIKE can't use the index here.
      AND d.base_key OPERATOR(pg_catalog.~<~) (p_base || '{')
    WHERE d.listed AND (d.clinic_id IS NULL OR d.clinic_id = q.clinic)
      AND jsonb_array_length(d.ingredients) > 1
    ORDER BY length(d.base_key), d.brand_name, d.id LIMIT 100)
  UNION ALL
  (SELECT d.id, 'substance'
     FROM q CROSS JOIN names n JOIN public.drugs_master d ON d.generic_salt = n.name
    WHERE d.listed AND (d.clinic_id IS NULL OR d.clinic_id = q.clinic)
      AND jsonb_array_length(d.ingredients) = 1
      AND split_part(lower(d.strength), '/', 1) = ANY (p_strengths)
    ORDER BY EXISTS (SELECT 1 FROM public.doctor_formulary f
                      WHERE f.drug_id = d.id AND f.clinic_id = q.clinic AND f.doctor_id = p_doctor) DESC,
             d.brand_name, d.id
    LIMIT 20)
$$;
ALTER FUNCTION app.drug_offers(text, text, text[], text[], uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.drug_offers(text, text, text[], text[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drug_offers(text, text, text[], text[], uuid) TO clinic_app;

-- The public legal page has no signed-in user, so it gets this one fact and nothing else.
CREATE FUNCTION app.medicine_list_release() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT l.release FROM public.drug_lists l WHERE l.status = 'active' AND l.kind = 'cdci' $$;
ALTER FUNCTION app.medicine_list_release() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.medicine_list_release() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.medicine_list_release() TO clinic_app;
