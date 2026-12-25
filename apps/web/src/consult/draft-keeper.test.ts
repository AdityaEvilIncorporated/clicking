import type { RxDraft } from '@clinic-os/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConsultApiError,
  emptyRxDraft,
  type ConsultSaveDraftResponseDto,
} from '../lib/consult-api';
import { DraftKeeper, type UnsavedDraft } from './draft-keeper';

const rx = (advice: string): RxDraft => ({
  ...emptyRxDraft(),
  advice: [{ text: advice, source_quote: null }],
});
const draft = (advice: string, ...toConfirm: number[]): UnsavedDraft => ({
  rx: rx(advice),
  ai: null,
  toConfirm: new Set(toConfirm),
});
const empty = () => ({ rx: emptyRxDraft(), toConfirm: new Set<number>() });
const ok = {} as ConsultSaveDraftResponseDto;

/** A server that answers what the test says, in the order it was asked. */
function setUp() {
  const sent: { id: string; advice: string | undefined; keepalive: boolean }[] = [];
  let answer: () => Promise<ConsultSaveDraftResponseDto> = () => Promise.resolve(ok);
  const keeper = new DraftKeeper((id, d, init) => {
    sent.push({ id, advice: d.rx.advice[0]?.text, keepalive: init.keepalive === true });
    return answer();
  });
  keeper.open('a', empty());
  return { keeper, sent, answerWith: (next: typeof answer) => (answer = next) };
}
const advices = (sent: { advice: string | undefined }[]) => sent.map((s) => s.advice);
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

describe('the unfinished prescription (T-142)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is saved once, shortly after the last edit', async () => {
    const { keeper, sent } = setUp();
    keeper.keep('a', draft('Re'));
    await vi.advanceTimersByTimeAsync(500);
    keeper.keep('a', draft('Rest'));
    await vi.advanceTimersByTimeAsync(700);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(advices(sent)).toEqual(['Rest']);
    expect(keeper.state('a')).toBe('saved');
    keeper.keep('a', draft('Rest'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(1);
  });

  it('is saved at least every few seconds while somebody types without a pause', async () => {
    const { keeper, sent } = setUp();
    for (let n = 0; n < 12; n += 1) {
      keeper.keep('a', draft(`Rest ${n}`));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(sent.length).toBeGreaterThan(0);
  });

  it('is not saved when nothing changed, or an edit was undone', async () => {
    const { keeper, sent } = setUp();
    keeper.keep('a', { rx: emptyRxDraft(), ai: null, toConfirm: new Set() });
    keeper.keep('a', draft('Rest'));
    keeper.keep('a', { rx: emptyRxDraft(), ai: null, toConfirm: new Set() });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toEqual([]);
  });

  it('goes at once when the patient is left, and only to that patient', async () => {
    const { keeper, sent } = setUp();
    keeper.open('b', empty());
    keeper.keep('a', draft('For A'));
    keeper.keep('b', draft('For B'));
    keeper.flush('a');
    await keeper.settled('a');
    expect(sent).toEqual([{ id: 'a', advice: 'For A', keepalive: false }]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent[1]).toEqual({ id: 'b', advice: 'For B', keepalive: false });
  });

  it('waits and is tried again when it could not be saved, and the visit opens with it', async () => {
    const { keeper, sent, answerWith } = setUp();
    answerWith(offline);
    keeper.keep('a', draft('Rest'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(keeper.state('a')).toBe('failed');
    expect(keeper.mustAsk()).toBe(true);
    expect(keeper.othersFailed('b')).toBe(true);
    expect(keeper.open('a', empty())?.rx).toEqual(rx('Rest'));
    expect(keeper.open('b', empty())).toBeNull();
    answerWith(() => Promise.resolve(ok));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(advices(sent)).toEqual(['Rest', 'Rest']);
    expect(keeper.state('a')).toBe('saved');
    expect(keeper.mustAsk()).toBe(false);
  });

  it('is not sent again after the server says no', async () => {
    const { keeper, sent, answerWith } = setUp();
    answerWith(() => Promise.reject(new ConsultApiError(403, 'FORBIDDEN', 'No')));
    keeper.keep('a', draft('Rest'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(1);
    expect(keeper.state('a')).toBe('refused');
    expect(keeper.mustAsk()).toBe(false);
  });

  it('saves the newest words last, one request at a time', async () => {
    const { keeper, sent, answerWith } = setUp();
    let finish = () => {};
    answerWith(() => new Promise((resolve) => (finish = () => resolve(ok))));
    keeper.keep('a', draft('One'));
    await vi.advanceTimersByTimeAsync(1_000);
    keeper.keep('a', draft('Two'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(advices(sent)).toEqual(['One']);
    answerWith(() => Promise.resolve(ok));
    finish();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(advices(sent)).toEqual(['One', 'Two']);
    expect(keeper.state('a')).toBe('saved');
  });

  it('is not saved again once it is approved, but is after a failed approval', async () => {
    const { keeper, sent } = setUp();
    const work = draft('Rest');
    keeper.keep('a', work);
    await keeper.approve('a', work.rx, () => Promise.resolve('approved'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([]);

    const later = draft('Rest more');
    keeper.keep('a', later);
    await expect(keeper.approve('a', later.rx, offline)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(advices(sent)).toEqual(['Rest more']);
  });

  it('is sent with a request that outlives the page, and forgotten on signing out', async () => {
    const { keeper, sent } = setUp();
    keeper.keep('a', draft('Rest'));
    keeper.flushWhenClosing();
    expect(sent).toEqual([{ id: 'a', advice: 'Rest', keepalive: true }]);
    keeper.clear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(1);
    expect(keeper.open('a', empty())).toBeNull();
  });

  describe('doses copied from an earlier visit (T-144)', () => {
    const marks = (save: { mock: { calls: [string, UnsavedDraft, ...unknown[]][] } }) =>
      save.mock.calls.map(([, d]) => [...d.toConfirm]);
    const server = () => {
      const save = vi.fn((_id: string, _d: UnsavedDraft, _init: object) => Promise.resolve(ok));
      const keeper = new DraftKeeper(save);
      keeper.open('a', empty());
      return { save, keeper };
    };

    it('saves a confirmation, though no word of the prescription changed', async () => {
      const { save, keeper } = server();
      const copied = draft('Rest', 0, 1);
      await keeper.saveNow('a', copied);
      keeper.keep('a', { ...copied, toConfirm: new Set([1]) });
      await vi.advanceTimersByTimeAsync(800);
      expect(marks(save)).toEqual([[0, 1], [1]]);
    });

    it('saves a confirmation before the approval that depends on it', async () => {
      const { save, keeper } = server();
      const copied = draft('Rest', 0);
      await keeper.saveNow('a', copied);
      keeper.keep('a', { ...copied, toConfirm: new Set() });
      const savesBefore = await keeper.approve('a', copied.rx, () =>
        Promise.resolve(save.mock.calls.length),
      );
      expect(savesBefore).toBe(2);
      expect(marks(save)).toEqual([[0], []]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(save).toHaveBeenCalledTimes(2);
    });

    it('sends the confirmation of a mark that only the server knew of', async () => {
      const { save, keeper } = server();
      const mine = draft('Rest');
      await keeper.saveNow('a', mine);
      const refused = new ConsultApiError(409, 'COPIED_DOSE_UNCONFIRMED', 'no');
      await expect(keeper.approve('a', mine.rx, () => Promise.reject(refused))).rejects.toBe(
        refused,
      );
      keeper.keep('a', { ...mine, toConfirm: new Set([0]) });
      keeper.keep('a', mine);
      await keeper.approve('a', mine.rx, () => Promise.resolve());
      expect(marks(save)).toEqual([[], []]);
    });
  });
});
