# Soma design rules

Approved by the owner on 2026-12-24 (D-041). The screens are in `designs/soma/`. This page wins over `docs/FRONTEND-DESIGN-SPEC.md` and `designs/stitch/`, which still describe behaviour but no longer the look.

## The idea
A clinic screen is read in a second, between two patients. Show what this person needs now, in plain words, and nothing else.

## Areas and colour
Areas are separated by flat shades of blue. No cards, boxes, shadows or gradients.

| Use | Colour |
|---|---|
| Work area | white |
| Side panels, forms, table headers | `#F1F5FD` |
| Menu | `#E2EAF9` |
| The one most important band on the screen, loading shapes | `#DAE5FA` |
| Text, quieter text and placeholders | `#14171F`, `#565D6B` |
| Actions and the chosen item | `#1D3FA8` (hover `#142D7C`) |
| Field line, table row line | `#7A8293`, `#ECEEF2` |
| Allergy, missing dose, danger | `#B3261E` |
| Money due, stock low, no internet | `#7A4B00`, on `#FFF1D0` for a message line |

Red and amber are never decoration, and never the only sign: words say it too. All text pairs above meet WCAG AA.

## Type
- Anek Latin for headings and the wordmark, Mukta for everything else, including Hindi. Both are bundled with the app.
- Text 15 to 17 px. Page title 28 px. Numbers in tables line up (`tabular-nums`).
- One language at a time on a screen or a prescription.

## Controls
- **One filled button per area**, corner radius 3 px. Every other action is a plain blue word.
- **Fields** are a label above one underline. No boxes.
- **Choices** are words; the chosen one is underlined and bold. Switches say On or Off.
- Rare actions sit behind the word "More".
- On a phone the menu is one row: where you are, and the word Menu.
- The menu entry you are on is white, like the page it opens.
- Labels and headings use sentence case: "Add to queue", not "Add to Queue".
- Controls are 38 to 42 px high on a computer, and at least 44 px on a phone.
- No icons, pills, badges, big number tiles or decoration. Words are clearer.
- Everything works by keyboard, with a visible focus outline.

## Safety on screen
- A dose nobody said is red, asks a question ("How often?") and blocks Approve. It is never filled in.
- An allergy or duplicate medicine warning needs the medicine removed or a typed reason.
- Approve is blocked while recording or writing.
- Consent boxes always start empty.
- The prescription checks have switches on a clinic's page in the admin, for Super Admins only, and off needs a reason (D-067). The doctor's page names every check that is off, above the medicines. The voice test before paid Google has one too (D-068), and the doctor's page then says that voice is not tested. Consent, approval and audio deletion appear as always on.

## Movement
- Movement explains what just happened: where a token went, which choice is on, what was added. It is never decoration, and nothing waits for it: the page is already in its final state (owner, 2026-12-30: more movement, "fast and reliable").
- Only `transform` and `opacity` move, for 0.2 to 0.5 s. Nothing loops except the recording bars and loading shapes.
- Use the shared parts in `packages/ui/src/soma` (`motion.ts`, `Moving.tsx`), on the browser's own animation engine. No animation library.
  - The mark under a tab, choice or menu entry slides to the new one (`Mark`, `useGlidingMark`).
  - Rows slide to their new place (`LongList`, `Table`, `useSlidingRows`). Up to ten rows come in one after the other when a list opens.
  - A token travels: from the "Give token" button to the queue, and from the queue to the cabin (`TravellingToken`).
  - A number that changes on the waiting-room TV rolls over (`RollingText`).
  - A medicine is written onto the prescription, and a line is drawn under the doctor's name on approval (`Written`).
  - A safety warning nudges once.
- A message about something just done lies over a wide page. It must not push the page down.
- With reduced motion on, nothing moves and nothing is lost.
- The recording bars follow the microphone. The timer and bars change their own elements and never redraw the page.
- The public home page may do more, since it sells: one paper token goes through a visit (`apps/public/src/landing/story`). The same limits hold: only `transform` and `opacity`, nothing loops, a movement ends on a page that was complete without it, and the motion code (anime.js) loads after the text.
- A page shows its menu at once and pale shapes where the data will be, in the same size, so nothing jumps.
- A button shows that it is working only when the step takes longer than a moment.
- **Long lists draw 20 rows, then "Show 20 more".** Only a new row moves. Test: with 300 waiting patients and the processor slowed 4 times, pressing "Call next" never freezes the screen for more than 100 ms. In the design, 300 drawn rows froze it for up to 2.7 s, and 20 rows for 50 ms.

## Words
- Short, plain and exact: "Give token", "Take ₹500", "Send prescription on WhatsApp".
- Never promise what the app does not do. Today only a visit recording is kept on the device while offline, so the no-internet message says: "No internet. You can read this page. Changes can't be saved until it is back." A screen may say that changes are saved on this computer only when it really keeps them and sends them later, with a test.
- No public prices. The home page says "Contact us for pricing".

## Name and logo
The product is "Soma", written "soma" in the wordmark. The owner's logo is in `designs/soma/logo/`: `soma-light.svg` on light areas, `soma-dark.svg` on dark ones. Use it through one shared component and never redraw or recolour it. Its teal is only for the logo: the screens stay blue. The company behind Soma is AnAtom: write "Soma by AnAtom" in plain text, since AnAtom has no logo yet.
