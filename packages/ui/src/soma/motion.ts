import { useLayoutEffect, useRef, type RefObject } from 'react';

/*
 * The app's movement, on the browser's own animation engine (Web Animations). Only `transform` and
 * `opacity` move, so the browser can run it apart from the page's own work, and there is no library
 * to download. Every helper does nothing where movement is unwanted (reduced motion, hidden tab) or
 * not available: the page is always already in its final state, and the movement only leads to it.
 */

export const EASE_OUT = 'cubic-bezier(0.2, 0.7, 0.2, 1)';
/** Goes a little past its place and settles, like something put down by hand. */
export const EASE_SETTLE = 'cubic-bezier(0.3, 1.35, 0.5, 1)';

export function canMove(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    typeof Element.prototype.animate === 'function' &&
    !document.hidden &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function move(el: Element, frames: Keyframe[], options: KeyframeAnimationOptions): Animation {
  // `backwards`: nothing of the movement stays behind once it is over (L-158).
  return el.animate(frames, { duration: 200, easing: EASE_OUT, fill: 'backwards', ...options });
}

/**
 * Slides the mark under the chosen word (`data-mark`) from the word chosen before. The words carry
 * `data-mark-of`. Ref goes on the element around them.
 */
export function useGlidingMark<E extends HTMLElement>(chosen: string | null): RefObject<E | null> {
  const root = useRef<E>(null);
  const before = useRef(chosen);
  useLayoutEffect(() => {
    const from = before.current;
    before.current = chosen;
    const words = root.current?.querySelectorAll<HTMLElement>('[data-mark-of]');
    if (!words || from === null || chosen === null || from === chosen || !canMove()) return;
    const find = (id: string) => Array.from(words).find((w) => w.dataset.markOf === id);
    const old = find(from)?.getBoundingClientRect();
    const mark = find(chosen)?.querySelector('[data-mark]');
    const now = find(chosen)?.getBoundingClientRect();
    if (!old || !mark || !now || now.width === 0) return;
    const x = old.left - now.left;
    const y = old.top - now.top;
    move(
      mark,
      [
        {
          transformOrigin: 'left',
          transform: `translate(${x}px, ${y}px) scaleX(${old.width / now.width})`,
        },
        { transformOrigin: 'left', transform: 'none' },
      ],
      { duration: 260 },
    );
  }, [chosen]);
  return root;
}

/** Rows farther down than this are not measured or moved. */
const MOVING_ROWS = 40;

/**
 * When rows are added, removed or change places, the others slide to their new place instead of
 * jumping. Each row carries `data-row`, its key. Ref goes on the list. In another `layout`, such as
 * blocks on a phone, every row is somewhere else: then nothing slides.
 */
export function useSlidingRows<E extends HTMLElement>(layout = ''): RefObject<E | null> {
  const root = useRef<E>(null);
  const drawn = useRef(layout);
  const places = useRef(new Map<string, number>());
  // After every draw: also a row that opens moves the ones below it.
  useLayoutEffect(() => {
    const list = root.current;
    if (!list) return;
    const old = places.current;
    const next = new Map<string, number>();
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-row]')).slice(0, MOVING_ROWS);
    // Read everything first, then move: reading in between would make the browser lay out again.
    for (const row of rows) next.set(row.dataset.row ?? '', row.offsetTop);
    places.current = next;
    const same = drawn.current === layout;
    drawn.current = layout;
    if (!same || old.size === 0 || !canMove()) return;
    for (const row of rows) {
      const from = old.get(row.dataset.row ?? '');
      const to = next.get(row.dataset.row ?? '') ?? 0;
      if (from === undefined || from === to) continue;
      move(row, [{ transform: `translateY(${from - to}px)` }, { transform: 'none' }], {
        duration: 280,
      });
    }
  });
  return root;
}

/** Another page in the same frame comes in once; the first page of the visit is simply there. */
export function usePageArrival<E extends HTMLElement>(page: string): RefObject<E | null> {
  const ref = useRef<E>(null);
  const before = useRef(page);
  useLayoutEffect(() => {
    const changed = before.current !== page;
    before.current = page;
    if (!changed || !ref.current || !canMove()) return;
    move(
      ref.current,
      [
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'none' },
      ],
      {
        duration: 220,
      },
    );
  }, [page]);
  return ref;
}

interface LastPlace {
  rect: DOMRect;
  at: number;
}
const lastPlaces = new Map<string, LastPlace>();

function leave(id: string, el: Element) {
  const rect = el.getBoundingClientRect();
  if (rect.width > 0) lastPlaces.set(id, { rect, at: performance.now() });
}

/** The thing called `id` is about to appear somewhere else: let it come from `el`. */
export function comesFrom(id: string, el: Element | null) {
  if (el && canMove()) leave(id, el);
}

/**
 * One thing shown in two places, such as a token in the queue and in the cabin: when it goes from
 * one to the other, it travels. Give both the same `id`, and the ref to the element itself.
 */
export function useTravels<E extends HTMLElement>(id: string | null): RefObject<E | null> {
  const ref = useRef<E>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || id === null) return;
    const from = lastPlaces.get(id);
    lastPlaces.delete(id);
    if (from && performance.now() - from.at < 1500 && canMove()) {
      const to = el.getBoundingClientRect();
      if (to.width > 0) {
        const scale = from.rect.height / to.height;
        el.style.position = 'relative';
        el.style.zIndex = '30';
        const travel = move(
          el,
          [
            {
              transformOrigin: 'top left',
              transform: `translate(${from.rect.left - to.left}px, ${from.rect.top - to.top}px) scale(${scale})`,
            },
            { transformOrigin: 'top left', transform: 'none' },
          ],
          { duration: 420, easing: 'cubic-bezier(0.3, 0, 0.1, 1)' },
        );
        const settle = () => {
          el.style.position = '';
          el.style.zIndex = '';
        };
        travel.onfinish = settle;
        travel.oncancel = settle;
      }
    }
    return () => {
      if (canMove()) leave(id, el);
    };
  }, [id]);
  return ref;
}

/**
 * Text that changes in place, such as a token number: the signs that differ roll over, the way a
 * counter does. The real text is there at once, for screen readers and tests.
 */
export function useRollingText<E extends HTMLElement>(text: string): RefObject<E | null> {
  const ref = useRef<E>(null);
  const before = useRef(text);
  useLayoutEffect(() => {
    const el = ref.current;
    const from = before.current;
    before.current = text;
    if (!el || from === text || !canMove()) return;
    const cover = document.createElement('span');
    cover.setAttribute('aria-hidden', 'true');
    cover.style.cssText =
      'position:absolute;inset:0;display:flex;justify-content:inherit;white-space:pre';
    const signs = Array.from(text);
    // From the right, so that the units stay under the units when a number gets longer.
    const old = Array.from(from.padStart(text.length)).slice(-signs.length);
    const moves: Animation[] = [];
    let turn = 0;
    signs.forEach((sign, i) => {
      const cell = document.createElement('span');
      cell.style.cssText = 'position:relative;display:inline-block;overflow:hidden';
      const now = document.createElement('span');
      now.style.display = 'inline-block';
      now.textContent = sign;
      cell.append(now);
      cover.append(cell);
      if (old[i] === sign) return;
      const gone = document.createElement('span');
      gone.style.cssText = 'position:absolute;left:0;top:0';
      gone.textContent = old[i] ?? '';
      cell.append(gone);
      const options = { duration: 460, delay: turn * 60, fill: 'both' as const };
      turn += 1;
      moves.push(
        move(now, [{ transform: 'translateY(100%)' }, { transform: 'none' }], options),
        move(gone, [{ transform: 'none' }, { transform: 'translateY(-105%)' }], options),
      );
    });
    // The words themselves are hidden only while their moving copy covers them.
    const words = el.firstElementChild;
    if (!(words instanceof HTMLElement) || moves.length === 0) return;
    const hide = words.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 60_000 });
    el.append(cover);
    const done = () => {
      cover.remove();
      hide.cancel();
    };
    const last = moves[moves.length - 1];
    if (last) last.onfinish = done;
    return done;
  }, [text]);
  return ref;
}
