import type { KeyboardEvent } from 'react';

/** Arrow, Home and End keys within a row of choices or tabs. Returns the new index, or null. */
export function nextIndex(key: string, index: number, length: number): number | null {
  if (length === 0) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return null;
}

export function moveWithKeys(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  length: number,
  select: (index: number) => void,
): void {
  const next = nextIndex(event.key, index, length);
  if (next === null) return;
  event.preventDefault();
  const sibling = event.currentTarget.parentElement?.children[next];
  if (sibling instanceof HTMLElement) sibling.focus();
  select(next);
}
