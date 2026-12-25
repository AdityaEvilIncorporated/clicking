-- T-041 · control 0011: allow clinic owner/doctor to append zero-PII dock_request.created
-- events to platform_audit_events for their own active clinic.
CREATE POLICY app_clinic_dock_request_insert ON platform_audit_events FOR INSERT TO clinic_app
  WITH CHECK (
    actor_user_id = app.current_user_id()
    AND action = 'dock_request.created'
    AND target = 'clinic:' || app.current_clinic_id()::text
    AND app.current_clinic_role() IN ('owner', 'doctor')
  );
