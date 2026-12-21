import type { DockLockedProps } from '@clinic-os/dock-sdk/react';
import { LockedFeatureCard } from '@clinic-os/ui';
import { manifest } from '../manifest';

// Shown on this dock's routes when the clinic doesn't have it. The request button files a
// dock_requests row through the shell (never a trial/quota banner, AGENTS A2).
export function FeeTallyLocked({ onRequest, requested }: DockLockedProps) {
  return (
    <LockedFeatureCard
      featureName={manifest.name}
      description={manifest.description}
      requested={requested ?? false}
      {...(onRequest ? { onRequest } : {})}
    />
  );
}
