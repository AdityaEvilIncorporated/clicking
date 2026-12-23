# Soma design (approved by the owner, 2026-12-24 01:04 IST, D-041)

The look and the animations every screen is built from. The rules are in `docs/DESIGN.md`. Names, prices and figures in the screens are made up.

Open the [design canvas](https://claude.ai/artifact/HGg3xLx8dXBXdErKnEeKsW) to see them working. The files here are its source: read the HTML and styles directly, because they need the canvas's own `support.js` to run. Do not edit them: a design change is made on the canvas and copied here again.

| File | Screen |
|---|---|
| `Reception`, `ReceptionPhone` | Front desk |
| `Consult`, `ConsultRec`, `ConsultPhone` | Consultation, while recording, on a phone |
| `Patients`, `Patient` | Patient list, one patient |
| `Appointments` | Appointments |
| `Billing`, `BillingCash` | Bills, cash drawer |
| `Templates` | Templates and medicines |
| `Lab`, `Pharmacy` | Lab, pharmacy (pharmacy comes after launch) |
| `Overview`, `Settings` | Owner's overview, clinic settings |
| `Login` | Sign in and setup |
| `Main`, `HomePhone` | Public home page |
| `Checkin`, `Book`, `Pin`, `Tv` | QR check-in, booking, prescription PIN, waiting-room TV |
| `Admin`, `AdminClinic`, `AdminSite` | Company admin |
| `Motion`, `LoadApp`, `LoadDesk` | Movement, opening the app, a page loading |
| `Wordmark` | Where the owner's logo goes |

`generators/` holds the Python scripts that made the files. `canvas.json` is the canvas layout.
