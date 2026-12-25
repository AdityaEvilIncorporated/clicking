import { FilledButton, RecordingBars, RecordingTimer, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import type { CaptureController } from './capture/controller';

export interface RecordingBandProps {
  paused: boolean;
  controller: CaptureController;
  /** The real microphone level. */
  getLevel: () => number;
  onPress: (action: (c: CaptureController) => Promise<void>) => void;
}

/** Shown while a recording is open: how long, how loud, and the ways to pause or end it. */
export function RecordingBand({ paused, controller, getLevel, onPress }: RecordingBandProps) {
  // Ending takes a moment (the last piece of audio is saved first); a second press must do nothing.
  const [ending, setEnding] = useState<'write' | 'discard' | null>(null);
  const end = (how: 'write' | 'discard') => {
    setEnding(how);
    onPress((c) => (how === 'write' ? c.finish() : c.discard()));
  };
  return (
    <div
      role="group"
      aria-label="Recording"
      className="soma-in flex flex-wrap items-center gap-x-4 gap-y-2 bg-soma-band px-4 py-3"
    >
      <span role="status" className="min-w-[68px] font-bold">
        {paused ? 'Paused' : 'Listening'}
      </span>
      <RecordingTimer getElapsedMs={controller.elapsedMs} />
      <RecordingBars getLevel={getLevel} paused={paused} className="flex-[1_1_96px]" />
      <WordAction
        disabled={ending !== null}
        onClick={() => onPress((c) => (paused ? c.resume() : c.pause()))}
      >
        {paused ? 'Continue' : 'Pause'}
      </WordAction>
      <WordAction disabled={ending !== null} onClick={() => end('discard')}>
        Discard
      </WordAction>
      <FilledButton
        busy={ending === 'write'}
        disabled={ending !== null}
        onClick={() => end('write')}
      >
        Stop and write
      </FilledButton>
    </div>
  );
}
