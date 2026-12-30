import { useEffect, useRef } from 'react';
import { Token } from './Token';
import type { Kit } from './useKit';
import { CloseDay, Doctor, FrontDesk, Printed, VoiceNotes, WaitingRoom } from './Visit';

/** One visit from the front desk to the day's closing, with the token that goes through it. */
export function Story({ kit }: { kit: Kit | null }) {
  const root = useRef<HTMLDivElement>(null);
  const token = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kit && root.current && token.current) return kit.travel(root.current, token.current);
  }, [kit]);
  return (
    <div ref={root} className="relative overflow-clip">
      <FrontDesk kit={kit} />
      <WaitingRoom kit={kit} />
      <Doctor kit={kit} />
      <VoiceNotes kit={kit} />
      <Printed kit={kit} />
      <CloseDay kit={kit} />
      <div ref={token} hidden className="st-traveller">
        <Token n={14} />
        <div>
          <Token n={14} tone="paper" />
        </div>
      </div>
    </div>
  );
}
