import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { FeeTallyLocked } from './Locked';
import { FeeTallySkeleton } from './Skeleton';

export const ui = defineDockUi(manifest, {
  routes: {
    '/fee-tally': async () => {
      const { FeeTallyPage } = await import('./FeeTallyPage');
      return { default: FeeTallyPage };
    },
  },
  slots: {},
  Locked: FeeTallyLocked,
  Skeleton: FeeTallySkeleton,
});
