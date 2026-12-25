-- T-144 · patient 0032: a dose copied from an earlier visit stays marked until the doctor confirms it.
--
-- doses_to_confirm holds the places (from 0) in structured_rx.medications whose dose was copied and
-- not confirmed yet. It is saved with the draft, so a reload or another computer shows the same
-- marks. An approved prescription can't have any: the API checks first, this CHECK makes a bypass
-- impossible. Prescriptions made before this migration have none.

ALTER TABLE public.prescriptions
  ADD COLUMN doses_to_confirm integer[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT prescriptions_doses_to_confirm_valid
    CHECK (array_position(doses_to_confirm, NULL) IS NULL AND 0 <= ALL (doses_to_confirm)),
  ADD CONSTRAINT prescriptions_approved_doses_confirmed
    CHECK (status <> 'approved' OR cardinality(doses_to_confirm) = 0);
