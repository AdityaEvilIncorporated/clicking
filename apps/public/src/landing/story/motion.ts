/**
 * How the home page moves, with anime.js (MIT). Loaded on its own after the page can be read.
 * Only transform and opacity change, nothing loops, and every movement ends on the picture that
 * React has already drawn.
 */
import { animate, createAnimatable, createTimeline, stagger } from 'animejs';

const SETTLE = 'out(4)';
const all = (root: Element, name: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(`[data-m="${name}"]`));
const one = (root: Element, name: string) => all(root, name).slice(0, 1);

/** A timeline that waits on its first frame. */
function held() {
  return createTimeline({ autoplay: false, defaults: { ease: SETTLE, duration: 600 } });
}

/** The dispenser pushes a token out in three short feeds, as a printer does. */
export function feed(token: HTMLElement) {
  return animate(token, {
    translateY: [
      { from: '-100%', to: '-66%', duration: 170 },
      { to: '-31%', duration: 170, delay: 70 },
      { to: '0%', duration: 230, delay: 70 },
    ],
    ease: 'out(2)',
  });
}

/** Tear the hanging token off and let it drop onto its place in the pile. */
export async function tear(token: HTMLElement, x: number, y: number, turn: number) {
  await animate(token, {
    translateY: [{ to: 14, duration: 90, ease: 'out(3)' }],
    rotate: [{ to: turn > 0 ? 5 : -5, duration: 90, ease: 'out(3)' }],
  });
  await animate(token, {
    translateX: { to: x, ease: 'linear' },
    translateY: { to: y, ease: 'in(2.2)' },
    rotate: { to: turn, ease: 'linear' },
    duration: 430,
  });
}

export function rows(root: HTMLElement) {
  return held().add(all(root, 'row'), {
    opacity: [0, 1],
    translateX: [90, 0],
    delay: stagger(150),
  });
}

export function newRow(row: HTMLElement) {
  animate(row, { opacity: [0, 1], translateX: [90, 0], duration: 420, ease: SETTLE });
}

/** One digit of the TV gives way to the next. */
export function roll(from: HTMLElement[], to: HTMLElement[]) {
  animate(from, {
    translateY: ['0%', '-100%'],
    duration: 460,
    ease: 'inOut(3)',
    delay: stagger(70),
  });
  return animate(to, {
    translateY: ['100%', '0%'],
    duration: 460,
    ease: 'inOut(3)',
    delay: stagger(70),
  });
}

/** A press that does nothing: the button gives, the red line runs to the empty field. */
export function refuse(button: HTMLElement, line: HTMLElement, words: HTMLElement[]) {
  createTimeline({ defaults: { ease: SETTLE } })
    .add(button, { translateX: [0, -7, 6, -3, 0], duration: 300, ease: 'inOut(2)' })
    .add(line, { scaleX: [0, 1], duration: 340 }, 90)
    .add(words, { opacity: [0, 1], translateY: [-6, 0], duration: 260 }, 240);
}

/**
 * Speech becomes writing. Ten bars of the sound wave fly to the ten lines of the page, stretch to
 * their length and leave the words behind.
 */
export function write(root: HTMLElement) {
  const wave = all(root, 'wave');
  const extra = all(root, 'extra');
  const bars = all(root, 'bar');
  const words = all(root, 'words');
  const start = bars.map((bar, i) => {
    const line = (bar.parentElement ?? bar).getBoundingClientRect();
    const from = (wave[i] ?? bar).getBoundingClientRect();
    return {
      x: from.left + from.width / 2 - (line.left + line.width / 2),
      y: from.top + from.height / 2 - (line.top + line.height / 2),
      sx: from.width / line.width,
      sy: from.height / line.height,
    };
  });
  const loud = (_?: unknown, i = 0) => 0.35 + 0.65 * Math.abs(Math.sin(i * 2.3 + 1));
  const both = [...wave, ...extra];
  return held()
    .set(words, { opacity: 0 }, 0)
    .add(both, {
      scaleY: [
        { from: 0.12, to: loud },
        { to: (_?: unknown, i = 0) => loud(_, i + 3) },
        { to: (_?: unknown, i = 0) => loud(_, i + 8) },
        { to: 1 },
      ],
      duration: 230,
      ease: 'inOut(2)',
      delay: stagger(9),
    })
    .set(wave, { opacity: 0 }, 1180)
    .set(
      bars,
      {
        translateX: (_?: unknown, i = 0) => start[i]?.x ?? 0,
        translateY: (_?: unknown, i = 0) => start[i]?.y ?? 0,
        scaleX: (_?: unknown, i = 0) => start[i]?.sx ?? 0,
        scaleY: (_?: unknown, i = 0) => start[i]?.sy ?? 0,
      },
      1180,
    )
    .add(extra, { scaleY: 0.06, opacity: 0.25, duration: 300 }, 1180)
    .add(
      bars,
      { translateX: 0, scaleX: 1, duration: 620, ease: 'inOut(3)', delay: stagger(55) },
      1200,
    )
    .add(bars, { translateY: 0, duration: 620, ease: 'out(2.4)', delay: stagger(55) }, 1200)
    .add(bars, { scaleY: 0.5, duration: 500, delay: stagger(55) }, 1300)
    .add(bars, { scaleY: 1, duration: 130, delay: stagger(80) }, 2080)
    .set(words, { opacity: 1, delay: stagger(80) }, 2220)
    .add(
      bars,
      {
        scaleX: 0,
        // Together with the scale this pulls the bar off to the right, so the words read from the left.
        translateX: (el?: unknown) => (el as HTMLElement).offsetWidth / 2,
        duration: 380,
        ease: 'inOut(2)',
        delay: stagger(80),
      },
      2220,
    )
    .add(wave, { opacity: [0, 1], scaleY: [0.06, 1], duration: 400, delay: stagger(20) }, 3100)
    .add(extra, { opacity: 1, scaleY: 1, duration: 400, delay: stagger(10) }, 3100);
}

/** The prescription comes out of the printer line by line. */
export function print(sheet: HTMLElement) {
  return animate(sheet, {
    translateY: [
      { from: '-101%', to: '-78%', duration: 130 },
      { to: '-56%', duration: 130, delay: 60 },
      { to: '-34%', duration: 130, delay: 60 },
      { to: '-15%', duration: 130, delay: 60 },
      { to: '0%', duration: 260, delay: 60 },
    ],
    ease: 'out(2)',
  });
}

export function printScene(root: HTMLElement) {
  const [sheet] = one(root, 'sheet');
  if (!sheet) return { play: () => undefined, revert: () => undefined };
  sheet.style.transform = 'translateY(-101%)';
  return { play: () => print(sheet), revert: () => sheet.style.removeProperty('transform') };
}

/** The day is counted, line by line, and the last one says that nothing is missing. */
export function count(root: HTMLElement) {
  return held()
    .add(all(root, 'sum'), { opacity: [0, 1], translateY: [18, 0], delay: stagger(170) })
    .add(all(root, 'rule'), { scaleX: [0, 1], duration: 520, ease: 'inOut(3)' }, 620)
    .add(
      all(root, 'pile'),
      { translateY: ['-140%', '0%'], ease: 'in(2)', duration: 380, delay: stagger(120) },
      160,
    );
}

/** Shutters go up, one clinic first. */
export function street(root: HTMLElement) {
  return held()
    .add(
      one(root, 'first'),
      { translateY: ['0%', '-100%'], duration: 1100, ease: 'inOut(2.4)' },
      200,
    )
    .add(
      all(root, 'next'),
      {
        translateY: ['0%', (el?: unknown) => (el as HTMLElement).dataset.to ?? '0%'],
        duration: 900,
        ease: 'inOut(2)',
        delay: stagger(260),
      },
      1300,
    );
}

const MIN_WIDTH = 1024;
const BASE = 240;
type Stop = { x: number; y: number; w: number; r: number; paper: number };
const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * One token goes down the page with the visit. It rests in each `[data-stop]` and moves between
 * two of them while the reader scrolls past the gap.
 */
export function travel(root: HTMLElement, token: HTMLElement) {
  const slots = Array.from(root.querySelectorAll<HTMLElement>('[data-stop]'));
  const move = createAnimatable(token, { x: 260, y: 260, rotate: 260, scale: 260, ease: 'out(3)' });
  const paper = token.lastElementChild as HTMLElement;
  const ground = createAnimatable(paper, { opacity: 200 });
  let stops: Stop[] = [];
  let top = 0;
  let on = false;

  const place = () => {
    const end = stops[stops.length - 1];
    if (!on || !end || stops.length < 2) return;
    const eye = window.scrollY + window.innerHeight * 0.56 - top;
    const mid = (s: Stop) => s.y + s.w * 0.6;
    const at = Math.max(
      1,
      stops.findIndex((s) => mid(s) > eye),
    );
    const b = stops[eye > mid(end) ? stops.length - 1 : at] ?? end;
    const a = stops[stops.indexOf(b) - 1] ?? b;
    const t = Math.min(1, Math.max(0, (eye - mid(a)) / (mid(b) - mid(a))));
    const g = smooth(Math.min(1, Math.max(0, (t - 0.34) / 0.56)));
    const sway = Math.sin(g * Math.PI);
    ground.opacity?.(g > 0.45 ? b.paper : a.paper);
    move.x?.(a.x + (b.x - a.x) * g);
    move.y?.(a.y + (b.y - a.y) * g);
    move.scale?.((a.w + (b.w - a.w) * g) / BASE);
    move.rotate?.(a.r + (b.r - a.r) * g + sway * (b.x > a.x ? 12 : -12));
  };

  const measure = () => {
    on = window.innerWidth >= MIN_WIDTH;
    root.classList.toggle('st-travelling', on);
    token.hidden = !on;
    if (!on) return;
    const box = root.getBoundingClientRect();
    top = box.top + window.scrollY;
    stops = slots.map((slot) => {
      let x = 0;
      let y = 0;
      // offsetLeft and offsetTop leave out transforms, so a row that is sliding in does not count.
      for (
        let el: HTMLElement | null = slot;
        el && el !== root;
        el = el.offsetParent as HTMLElement | null
      ) {
        x += el.offsetLeft;
        y += el.offsetTop;
      }
      return {
        x,
        y,
        w: slot.offsetWidth,
        r: Number(slot.dataset.turn ?? 0),
        paper: slot.dataset.tone === 'paper' ? 1 : 0,
      };
    });
    place();
  };

  const resized = new ResizeObserver(measure);
  resized.observe(root);
  window.addEventListener('scroll', place, { passive: true });
  measure();
  return () => {
    resized.disconnect();
    window.removeEventListener('scroll', place);
    root.classList.remove('st-travelling');
    token.hidden = true;
    move.revert();
    ground.revert();
  };
}
