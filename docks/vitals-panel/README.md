# `vitals-panel` dock

Structured clinical vitals capture, longitudinal SVG sparklines, and pediatric weight synchronization (`patients.weight_kg` + `encounters.vitals`).

A patient's readings also show what reception or the doctor wrote on the visit itself (T-142). They are read from
`encounters.vitals`, not copied.

## Routes & Slots
- Route: `/vitals-panel`
- Slots: `patient.profile.tab`, `reception.sidePanel`, `consult.actions`
- Table: `dk_vitals_panel_entries` (forced RLS via `app.enable_dock_rls`)
- API: `/api/d/vitals-panel/*` (`GET /patients/:patientId/entries`, `GET /encounters/:encounterId/summary`, `GET /recent`, `POST /entries`)
