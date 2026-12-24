-- Patient 0029: the patient's link can open its PDF when files are kept in the database. Without a
-- signed-in clinic, row-level security hides every file, so the link got "not found".
--
-- Returns only the prescription PDF that this link was made for, still encrypted, while the link is
-- valid and not locked (rx_share_tokens accepts no other kind of file). The API checks the PIN
-- before it asks.

GRANT SELECT ON public.storage_objects TO clinic_security;
CREATE POLICY security_read ON public.storage_objects FOR SELECT TO clinic_security USING (true);

CREATE FUNCTION app.read_shared_rx_pdf(p_token_hash text)
RETURNS TABLE (key text, content_type text, b64 text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT o.key, o.content_type, encode(o.ciphertext, 'base64')
    FROM public.rx_share_tokens t
    JOIN public.storage_objects o ON o.clinic_id = t.clinic_id AND o.key = t.pdf_storage_key
   WHERE t.token_hash = p_token_hash
     AND t.expires_at > now()
     AND (t.locked_until IS NULL OR t.locked_until <= now())
$$;

ALTER FUNCTION app.read_shared_rx_pdf(text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.read_shared_rx_pdf(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_shared_rx_pdf(text) TO clinic_app;
