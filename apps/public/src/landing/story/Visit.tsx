import { FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState } from 'react';
import { DEMO_SCENARIOS } from '../demoData';
import { HOSPITAL_NOTE } from './film';
import { Sentences, Token } from './Token';
import { useScene, type Kit } from './useKit';

const HEAD = 'st-h font-soma-head font-bold';
const TEXT = 'mt-5 max-w-[42ch] text-[20px] leading-normal';
const WHITE_WORD = 'text-white hover:text-white focus-visible:outline-white disabled:opacity-60';

/** A place where the token of this visit rests. */
function Stop({ className, turn = 0, n = 14 }: { className: string; turn?: number; n?: number }) {
  return (
    <div
      data-stop=""
      data-turn={turn}
      className={className}
      style={turn ? { transform: `rotate(${turn}deg)`, transformOrigin: '0 0' } : undefined}
    >
      <Token n={n} />
    </div>
  );
}

/* ---------------------------------------------------------------- front desk */

const WAYS = ['Walks in', 'Scans the QR code', 'Books online'] as const;
type Way = (typeof WAYS)[number];
const QUEUE: { n: number; name: string; way: Way }[] = [
  { n: 12, name: 'Sunita Rao', way: 'Books online' },
  { n: 13, name: 'Imran Khan', way: 'Scans the QR code' },
  { n: 14, name: 'Ramesh Verma', way: 'Walks in' },
];
const NEXT = ['Anita Desai', 'Joseph Mathew', 'Meena Iyer'];

export function FrontDesk({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [queue, setQueue] = useState(QUEUE);
  const shown = useRef(QUEUE.length);
  useScene(kit, root, (k, el) => k.rows(el));

  useEffect(() => {
    const row = list.current?.lastElementChild;
    if (kit && queue.length > shown.current && row) kit.newRow(row as HTMLElement);
    shown.current = queue.length;
  }, [kit, queue]);

  const full = queue.length === QUEUE.length + NEXT.length;
  const add = (way: Way) =>
    setQueue((q) => {
      const name = NEXT[q.length - QUEUE.length];
      return name ? [...q, { n: 12 + q.length, name, way }] : q;
    });

  return (
    <section className="bg-white">
      <div ref={root} className="st-wrap st-two py-16 md:py-28">
        <div>
          <h2 className={HEAD}>10:05. Ramesh gets token 14.</h2>
          <p className={TEXT}>
            Patients walk in, scan the code at the desk or book from home. They all join one queue,
            in order. Try it:
          </p>
          <div className="mt-3 flex flex-wrap gap-x-8">
            {WAYS.map((way) => (
              <WordAction key={way} disabled={full} onClick={() => add(way)}>
                {way}
              </WordAction>
            ))}
            {full && <WordAction onClick={() => setQueue(QUEUE)}>Start again</WordAction>}
          </div>
        </div>
        <ol ref={list} className="md:min-h-[444px]" aria-label="The queue">
          {queue.map((p) => (
            <li
              key={p.n}
              data-m="row"
              className="flex min-h-[74px] items-center gap-6 border-b border-soma-row"
            >
              {p.n === 14 ? (
                <Stop className="w-[54px]" />
              ) : (
                <span className="w-[54px] text-center font-soma-head text-[32px] font-bold text-soma-pen">
                  {p.n}
                </span>
              )}
              <span className="flex-1 text-[20px] font-semibold">{p.name}</span>
              <span className="text-right text-soma-muted">{p.way}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- waiting room */

const CALLS = [
  { n: 13, name: 'Imran' },
  { n: 14, name: 'Ramesh' },
  { n: 15, name: 'Anita' },
  { n: 16, name: 'Joseph' },
] as const;

export function WaitingRoom({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLParagraphElement>(null);
  const [at, setAt] = useState(1);
  const [old, setOld] = useState<number | null>(null);
  const now = CALLS[at] ?? CALLS[0];

  const call = () => {
    setOld(kit ? now.n : null);
    setAt((i) => (i + 1) % CALLS.length);
  };
  useEffect(() => {
    const shown = board.current;
    if (old === null || !kit || !shown) return;
    const pick = (name: string) =>
      Array.from(shown.querySelectorAll<HTMLElement>(`[data-m="${name}"]`));
    const rolling = kit.roll(pick('old'), pick('new'));
    const done = window.setTimeout(() => setOld(null), 620);
    return () => {
      window.clearTimeout(done);
      rolling.revert();
    };
  }, [kit, old, at]);
  // The TV calls token 14 when the reader arrives.
  useScene(kit, root, () => ({ play: () => setOld(13), revert: () => undefined }));

  const digits = String(now.n).split('');
  const before = old === null ? null : String(old).split('');
  return (
    <section className="bg-soma-pen text-white">
      <div ref={root} className="st-wrap st-two py-16 md:py-24">
        <div>
          <h2 className={HEAD}>10:32. The TV calls him in.</h2>
          <p className={TEXT}>
            The doctor calls the next patient, and the number changes on the waiting room TV. The
            clinic decides if first names show too.
          </p>
          <div className="mt-3 flex items-end justify-between gap-6">
            <WordAction className={WHITE_WORD} onClick={call} disabled={old !== null}>
              Call the next patient
            </WordAction>
          </div>
          <div className="mt-6 hidden lg:block">
            <div
              data-stop=""
              data-turn={-6}
              data-tone="paper"
              className="w-[120px]"
              style={{ transform: 'rotate(-6deg)', transformOrigin: '0 0' }}
            >
              <Token n={14} tone="paper" />
            </div>
          </div>
        </div>
        <div className="text-center" aria-live="polite">
          <p className="text-[24px]">Now serving</p>
          <p
            ref={board}
            className="font-soma-head text-[clamp(220px,31vw,460px)] font-bold leading-none"
          >
            <span className="sr-only">{now.n}</span>
            <span aria-hidden="true">
              {digits.map((d, i) => {
                const turns = before !== null && before[i] !== d;
                return (
                  <span key={i} className="st-digit relative">
                    <span data-m={turns ? 'new' : undefined}>{d}</span>
                    {turns && (
                      <span data-m="old" className="absolute inset-0">
                        {before[i]}
                      </span>
                    )}
                  </span>
                );
              })}
            </span>
          </p>
          <p className="mt-4 text-[clamp(28px,3vw,44px)] font-semibold">{now.name}</p>
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------- doctor */

export function Doctor({ kit }: { kit: Kit | null }) {
  const approve = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const ask = useRef<HTMLParagraphElement>(null);
  const missing = useRef<HTMLSpanElement>(null);
  const [often, setOften] = useState('');
  const [asked, setAsked] = useState(false);
  const [done, setDone] = useState(false);

  const press = () => {
    if (often) {
      setDone(true);
      return;
    }
    setAsked(true);
    if (kit && approve.current && line.current && ask.current && missing.current) {
      kit.refuse(approve.current, line.current, [ask.current, missing.current]);
    }
  };
  const empty = asked && !often;

  return (
    <section className="bg-white">
      <div className="st-wrap py-16 md:py-28">
        <div className="flex items-start justify-between gap-10">
          <div>
            <h2 className={`${HEAD} max-w-[16ch]`}>10:41. Nothing goes out half-written.</h2>
            <p className={TEXT}>
              The doctor can’t approve a prescription while a dose, a frequency or a duration is
              empty. Go on, press Approve.
            </p>
          </div>
          <Stop className="hidden w-[150px] shrink-0 lg:block" turn={5} />
        </div>

        <div className="mt-10 grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-[1.6fr_1fr_1.3fr_1fr_1fr]">
          <p className="col-span-2 self-center md:col-span-1">
            <strong className="block text-[20px] font-semibold">2. Cetirizine 10</strong>
            <span className="text-soma-muted">cetirizine</span>
          </p>
          <Fixed label="Dose" value="1 tablet" />
          <div className="relative">
            <SelectField
              label="How often"
              name="how-often"
              value={often}
              disabled={done}
              aria-invalid={empty || undefined}
              aria-describedby="how-often-note"
              onChange={(e) => setOften(e.target.value)}
            >
              <option value="">Select</option>
              <option value="0-0-1">0-0-1 (night)</option>
              <option value="1-0-0">1-0-0 (morning)</option>
              <option value="1-0-1">1-0-1</option>
            </SelectField>
            <span
              ref={line}
              aria-hidden="true"
              className={`absolute inset-x-0 bottom-[-1px] h-[3px] origin-left bg-soma-red ${empty ? '' : 'invisible'}`}
            />
            <p
              ref={ask}
              id="how-often-note"
              className={`absolute top-full pt-1 font-semibold text-soma-red ${empty ? '' : 'invisible'}`}
            >
              How often?
            </p>
          </div>
          <Fixed label="When" value="Any time" />
          <Fixed label="Days" value="3 days" />
        </div>

        <div className="mt-12 flex min-h-[72px] flex-wrap items-center justify-end gap-x-8 gap-y-2 bg-soma-band px-6 py-3">
          <span role="status" className="mr-auto font-semibold">
            {done ? 'Approved and saved. Ready to print.' : ''}
          </span>
          <span ref={missing} className={`text-soma-red ${empty ? '' : 'invisible'}`}>
            1 missing frequency
          </span>
          {done ? (
            <WordAction
              onClick={() => {
                setDone(false);
                setAsked(false);
                setOften('');
              }}
            >
              Start again
            </WordAction>
          ) : (
            <div ref={approve}>
              <FilledButton onClick={press}>Approve</FilledButton>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Fixed({ label, value }: { label: string; value: string }) {
  return (
    <p>
      <span className="block text-soma-sm text-soma-muted">{label}</span>
      <span className="block border-b border-soma-field py-2 text-soma-lg">{value}</span>
    </p>
  );
}

/* --------------------------------------------------------------- voice notes */

const HEIGHTS = [
  18, 34, 52, 30, 64, 44, 26, 58, 38, 70, 48, 24, 56, 36, 66, 42, 28, 54, 32, 60, 40, 22,
];
/** The bars that become lines: every second one, from the middle of the wave. */
const FLY = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
const NOTE: { text: string; strong?: boolean; gap?: boolean }[] = [
  { text: 'Ramesh Verma, 48, male', strong: true },
  { text: 'BP 130/84, weight 72 kg' },
  { text: 'Complaint: fever and body ache, 3 days', gap: true },
  { text: 'Diagnosis: acute viral fever' },
  { text: '1. Paracetamol 650', strong: true, gap: true },
  { text: '1-1-1, after food, 5 days' },
  { text: '2. Cetirizine 10', strong: true, gap: true },
  { text: '0-0-1, 3 days' },
  { text: 'Advice: rest, plenty of water', gap: true },
  { text: 'Follow-up: after 3 days' },
];

export function VoiceNotes({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  const again = useRef<(() => void) | null>(null);
  useScene(kit, root, (k, el) => {
    // Measured when it starts, so the bars leave from where the wave is at that moment.
    let scene: ReturnType<Kit['write']> | null = null;
    const play = () => {
      scene?.revert();
      scene = k.write(el);
      scene.play();
    };
    again.current = play;
    return { play, revert: () => scene?.revert() };
  });
  const replay = () => {
    if (!again.current && kit && root.current) {
      const el = root.current;
      let scene: ReturnType<Kit['write']> | null = null;
      again.current = () => {
        scene?.revert();
        scene = kit.write(el);
        scene.play();
      };
    }
    again.current?.();
  };

  return (
    <section className="bg-soma-band">
      <div ref={root} className="st-wrap st-two py-16 md:py-28">
        <div>
          <h2 className={HEAD}>
            <Sentences text="Hospitals like Kailash and Apollo are also adopting AI notes. Now at a clinic’s price." />
          </h2>
          <p className={TEXT}>
            Talk to your patient as you always do. Soma writes the draft, and you check every line
            before you approve it. A dose nobody said stays empty.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-x-8 gap-y-2">
            <div className="st-wave" aria-hidden="true">
              {HEIGHTS.map((h, i) => (
                <i key={i} data-m={FLY.includes(i) ? 'wave' : 'extra'} style={{ height: h }} />
              ))}
            </div>
            {kit && <WordAction onClick={replay}>Show it again</WordAction>}
          </div>
          <p className="mt-6 font-semibold">Soma’s voice notes are in early access.</p>
          <p className="mt-1 text-[13px] text-soma-muted">{HOSPITAL_NOTE}</p>
        </div>
        <div className="bg-white px-7 py-8 md:px-10 md:py-10">
          <div className="mb-5 flex items-end justify-between gap-4 border-b-2 border-soma-pen pb-4">
            <p>
              <strong className="block font-soma-head text-[24px] text-soma-pen">
                Arogya Care Clinic
              </strong>
              Dr. Kavita Sharma
            </p>
            <Stop className="hidden w-[64px] lg:block" />
          </div>
          {NOTE.map((l) => (
            <p
              key={l.text}
              className={`st-line ${l.gap ? 'mt-4' : 'mt-1'} ${l.strong ? 'font-semibold' : ''}`}
            >
              <span data-m="words">{l.text}</span>
              <i data-m="bar" aria-hidden="true" />
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------- print */

export function Printed({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [id, setId] = useState(DEMO_SCENARIOS[0]?.id ?? '');
  const sample = DEMO_SCENARIOS.find((s) => s.id === id) ?? DEMO_SCENARIOS[0];
  const first = useRef(id);
  useScene(kit, root, (k, el) => k.printScene(el));
  useEffect(() => {
    if (first.current === id) return;
    first.current = '';
    if (kit && sheet.current) kit.print(sheet.current);
  }, [kit, id]);

  if (!sample) return null;
  return (
    <section className="overflow-hidden bg-[#2E6F73] text-white">
      <div ref={root} className="st-wrap st-two py-16 md:py-0">
        <div className="md:py-28">
          <h2 className={HEAD}>10:44. He leaves with a prescription he can read.</h2>
          <p className={TEXT}>
            Printed on your letterhead, or sent as a link on WhatsApp. Print a sample:
          </p>
          <fieldset className="mt-3 flex flex-wrap gap-x-7">
            <legend className="sr-only">Sample prescription</legend>
            {DEMO_SCENARIOS.map((s) => (
              <label
                key={s.id}
                className={`relative inline-flex min-h-[44px] items-center border-b-2 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[3px] ${s.id === id ? 'border-white font-bold' : 'border-transparent'}`}
              >
                <input
                  type="radio"
                  name="sample"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  checked={s.id === id}
                  onChange={() => setId(s.id)}
                />
                {s.label}
              </label>
            ))}
          </fieldset>
          <p className="mt-6">Made-up patients and medicines.</p>
        </div>
        <div className="self-stretch">
          <div className="relative z-[1] h-[14px] bg-soma-ink" />
          <div className="mx-[5%] min-h-[470px] overflow-hidden">
            <div
              ref={sheet}
              data-m="sheet"
              className="min-h-[470px] bg-white px-7 pb-10 pt-8 tabular-nums text-soma-ink md:px-9"
            >
              <div className="flex items-end justify-between gap-4 border-b-2 border-soma-pen pb-4">
                <p>
                  <strong className="block font-soma-head text-[24px] text-soma-pen">
                    Arogya Care Clinic
                  </strong>
                  {sample.patientLabel}
                </p>
                <Stop className="hidden w-[64px] lg:block" />
              </div>
              <ol>
                {sample.medications.map((med, i) => (
                  <li key={med.brand} className="border-b border-soma-row py-4">
                    <strong className="block font-semibold">
                      {i + 1}. {med.brand}
                    </strong>
                    <span className="block text-soma-sm text-soma-muted">{med.genericSalt}</span>
                    {med.schedule}, {med.timing.toLowerCase()}, {med.duration}
                  </li>
                ))}
              </ol>
              <p className="pt-10 text-right">
                Dr. Kavita Sharma
                <span className="block text-soma-sm text-soma-muted">Signature</span>
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- day closing */

const SUMS = [
  ['Cash in the drawer at 9:00', '1,000'],
  ['Cash from patients', '7,250'],
  ['Cash there should be', '8,250'],
  ['Cash you counted', '8,250'],
] as const;

export function CloseDay({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  useScene(kit, root, (k, el) => k.count(el));
  return (
    <section className="overflow-hidden bg-soma-ink text-white">
      <div ref={root} className="st-wrap st-two pt-16 md:pt-28">
        <div className="flex flex-col justify-between gap-12 self-stretch">
          <div>
            <h2 className={HEAD}>8:30 pm. The cash matches.</h2>
            <p className={TEXT}>
              Bills, cash, UPI and refunds are added up as the day goes. At closing you count the
              drawer once.
            </p>
          </div>
          <div className="-mb-16 flex h-[190px] items-start gap-3">
            <Stop className="w-[clamp(96px,28%,130px)] shrink-0" turn={-4} />
            {[31, 32].map((n, i) => (
              <div key={n} data-m="pile" className="w-[clamp(96px,28%,130px)] shrink-0">
                <div style={{ transform: `rotate(${i ? -3 : 5}deg)` }}>
                  <Token n={n} tone="paper" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <dl className="pb-16 tabular-nums md:pb-28">
          {SUMS.map(([name, sum]) => (
            <div
              key={name}
              data-m="sum"
              className="flex items-baseline justify-between gap-6 py-3 text-[20px]"
            >
              <dt>{name}</dt>
              <dd className="font-soma-head text-[32px] font-bold">{sum}</dd>
            </div>
          ))}
          <div data-m="rule" className="mt-2 h-[3px] origin-left bg-white" />
          <div data-m="sum" className="flex items-baseline justify-between gap-6 pt-5">
            <dt className="text-[20px]">Difference</dt>
            <dd className="font-soma-head text-[clamp(72px,9vw,132px)] font-bold leading-none">
              0
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------------- your city */

/** Shops of the street: how far each shutter is up in the end. The open one is "Your clinic". */
const SHOPS: { h: number; to: number; later?: boolean }[] = [
  { h: 72, to: 0 },
  { h: 90, to: -52 },
  { h: 66, to: 0 },
  { h: 84, to: -26, later: true },
  { h: 100, to: -100 },
  { h: 78, to: -14, later: true },
  { h: 88, to: -40 },
];

export function City({
  kit,
  button,
  onDemo,
}: {
  kit: Kit | null;
  button: string;
  onDemo: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useScene(kit, root, (k, el) => k.street(el));
  return (
    <section className="overflow-hidden bg-soma-ink text-white">
      <div className="st-wrap flex flex-wrap items-end justify-between gap-x-12 gap-y-8 pb-14 pt-16 md:pt-28">
        <h2 className={`${HEAD} max-w-[24ch]`}>
          Some clinics in your city already use a system like this. Be first to get the newest.
        </h2>
        <button
          type="button"
          onClick={onDemo}
          className="soma-press min-h-[52px] rounded-soma bg-white px-6 font-semibold text-soma-ink hover:bg-soma-band focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-white"
        >
          {button}
        </button>
      </div>
      <div ref={root} className="st-street" aria-hidden="true">
        {SHOPS.map((s, i) => {
          const open = s.to === -100;
          return (
            <div
              key={i}
              className={`st-shop ${i < 2 ? 'max-md:hidden' : ''}`}
              style={{ height: `${s.h}%` }}
            >
              <div
                className={`st-sign flex items-center justify-center whitespace-nowrap font-soma-head text-[clamp(16px,1.7vw,24px)] font-bold ${open ? '!bg-soma-pen' : ''}`}
              >
                {open ? 'Your clinic' : ''}
              </div>
              <div className="absolute inset-0 bg-[#F5F3EE]">
                <div className="absolute inset-x-0 bottom-0 h-[34%] bg-[#2E6F73]" />
                {open && (
                  <div className="absolute left-1/2 top-[34%] w-[34%] -translate-x-1/2">
                    <Token n={14} />
                  </div>
                )}
              </div>
              <div
                data-m={open ? 'first' : s.later ? 'next' : undefined}
                data-to={`${s.to}%`}
                className="st-shutter"
                style={{ transform: `translateY(${s.to}%)` }}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
