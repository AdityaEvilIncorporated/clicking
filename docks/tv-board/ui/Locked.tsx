import type { DockLockedProps } from '@clinic-os/dock-sdk/react';
import { FilledButton } from '@clinic-os/ui';
import { manifest } from '../manifest';

// Shown on this dock's routes when the clinic doesn't have it. The request button files a
// dock_requests row through the shell (never a trial/quota banner, AGENTS A2).
export function Locked({ onRequest, requested }: DockLockedProps) {
  return (
    <section className="max-w-xl p-6 font-soma text-soma-md text-soma-ink">
      <h1 className="font-soma-head text-[28px] font-bold leading-tight">
        {`${manifest.name} is not active`}
      </h1>
      <p className="py-3 text-soma-muted">{manifest.description}</p>
      {requested ? (
        <p role="status">Request sent.</p>
      ) : (
        onRequest && <FilledButton onClick={onRequest}>Ask for this feature</FilledButton>
      )}
    </section>
  );
}
