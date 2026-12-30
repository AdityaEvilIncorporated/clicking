import { useReducedMotion } from '@clinic-os/ui';
import { useEffect, useState, type RefObject } from 'react';

export type Kit = typeof import('./motion');

/**
 * The motion code, fetched only after the page can be read and only where motion is welcome.
 * null means: show the finished picture. A failed download is therefore no fault.
 */
export function useKit(): Kit | null {
  const reduced = useReducedMotion();
  const [kit, setKit] = useState<Kit | null>(null);
  useEffect(() => {
    if (reduced) return;
    let live = true;
    void import('./motion').then(
      (loaded) => live && setKit(loaded),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [reduced]);
  return reduced ? null : kit;
}

/** Plays a scene once, when the reader reaches it. What is already on screen is left alone. */
export function useScene(
  kit: Kit | null,
  root: RefObject<HTMLElement | null>,
  build: (kit: Kit, root: HTMLElement) => { play(): unknown; revert(): unknown },
) {
  useEffect(() => {
    const el = root.current;
    if (!kit || !el || el.getBoundingClientRect().top < window.innerHeight * 0.8) return;
    const scene = build(kit, el);
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        watch.disconnect();
        scene.play();
      },
      { rootMargin: '0px 0px -28% 0px' },
    );
    watch.observe(el);
    return () => {
      watch.disconnect();
      scene.revert();
    };
    // Built once for its element: `build` is a plain function of the kit.
  }, [kit]);
}
