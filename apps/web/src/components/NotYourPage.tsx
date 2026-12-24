import { WordAction } from '@clinic-os/ui';

/** Shown to someone whose role has no use for a page. The server refuses its data too. */
export function NotYourPage(props: { words: string; back: string; onBack: () => void }) {
  return (
    <main className="flex flex-1 flex-col items-start bg-white p-5 font-soma text-soma-md text-soma-ink">
      <p className="text-soma-lg">{props.words}</p>
      <WordAction onClick={props.onBack}>{props.back}</WordAction>
    </main>
  );
}
