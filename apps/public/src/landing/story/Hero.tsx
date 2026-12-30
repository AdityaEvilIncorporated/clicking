import { FilledButton, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState } from 'react';
import { FILM } from './film';
import { Sentences, Token } from './Token';
import type { Kit } from './useKit';

const FIRST = 14;
/** Where the last three torn tokens lie, as a share of the token's width, and their turn. */
const PILE = [
  { x: -0.46, turn: -11 },
  { x: 0.42, turn: 8 },
  { x: -0.02, turn: -3 },
] as const;
const lies = (n: number) => PILE[(n - FIRST) % PILE.length] ?? PILE[0];

export function Hero({
  kit,
  headline,
  intro,
  button,
  onDemo,
}: {
  kit: Kit | null;
  headline: string;
  intro: string;
  button: string;
  onDemo: () => void;
}) {
  const [n, setN] = useState(FIRST);
  const [busy, setBusy] = useState(false);
  const hang = useRef<HTMLDivElement>(null);
  const given = useRef(false);

  useEffect(() => {
    if (kit && hang.current) kit.feed(hang.current);
  }, [kit, n]);

  async function next() {
    if (busy) return;
    given.current = true;
    const token = hang.current;
    const box = token?.parentElement;
    if (kit && token && box) {
      setBusy(true);
      const w = token.offsetWidth;
      const place = lies(n);
      const y = box.offsetHeight + w * 0.72 - token.offsetHeight;
      await kit.tear(token, place.x * w, y, place.turn);
      setBusy(false);
    }
    setN((now) => now + 1);
  }

  const fallen = Array.from({ length: Math.min(3, n - FIRST) }, (_, i) => n - 1 - i).reverse();

  return (
    <section className="overflow-hidden">
      <div className="st-wrap grid items-start gap-x-16 gap-y-8 pt-8 md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] md:pt-0">
        <div className="md:py-[clamp(48px,10vh,120px)]">
          <h1 className="st-big mb-6 font-soma-head font-bold">
            <Sentences text={headline} />
          </h1>
          <p className="mb-8 max-w-[40ch] text-[20px] leading-normal">{intro}</p>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <FilledButton className="min-h-[52px] px-6" onClick={onDemo}>
              {button}
            </FilledButton>
            {FILM.src && (
              <a
                href="#film"
                className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline"
              >
                Watch the film
              </a>
            )}
          </div>
        </div>
        <div>
          <div className="st-dispenser">
            <div className="st-slot" />
            <div className="st-feed">
              {fallen.map((t) => (
                <div
                  key={t}
                  className="st-fallen"
                  style={{
                    transform: `translateX(${lies(t).x * 100}%) rotate(${lies(t).turn}deg)`,
                  }}
                >
                  <Token n={t} />
                </div>
              ))}
              <div key={n} ref={hang} className="st-hang">
                <Token n={n} />
              </div>
            </div>
            <WordAction
              className="absolute left-1/2 top-[calc(var(--tw)*1.3)] z-[3] -translate-x-1/2"
              onClick={() => void next()}
            >
              Give the next token
            </WordAction>
          </div>
          <p className="sr-only" aria-live="polite">
            {given.current ? `Token ${n} is next.` : ''}
          </p>
        </div>
      </div>
    </section>
  );
}
