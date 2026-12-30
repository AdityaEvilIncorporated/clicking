import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installSaveWords, PageGuard } from '@clinic-os/ui';
import './index.css';
import { App } from './App';
import { openNewestVersion } from './lib/app-files';
import { installApiErrorCapture } from './lib/error-context';
import { installOffline } from './lib/offline';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

// First: what wraps fetch after this sees an answer from this computer as any other answer.
installOffline();
installSaveWords();
installApiErrorCapture();
void openNewestVersion();

createRoot(root).render(
  <StrictMode>
    <PageGuard>
      <App />
    </PageGuard>
  </StrictMode>,
);
