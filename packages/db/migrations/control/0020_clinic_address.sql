-- T-074 · control 0020: the clinic's own postal address, for the letterhead. Zero PHI.
-- The only place an address is kept: the admin and the clinic's Settings both edit it. The row
-- rules on clinics already limit changes to that clinic's owner and a Super Admin.

ALTER TABLE clinics ADD COLUMN address text
  CONSTRAINT clinics_address_check
  CHECK (address IS NULL OR (address = btrim(address) AND char_length(address) BETWEEN 1 AND 240));

GRANT SELECT (address), INSERT (address), UPDATE (address) ON clinics TO clinic_app;
