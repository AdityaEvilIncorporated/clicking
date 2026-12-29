import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installSaveWords, PageGuard } from '@clinic-os/ui';
import './index.css';
import { App } from './App';
import { installApiErrorCapture } from './lib/error-context';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

installSaveWords();
installApiErrorCapture();

createRoot(root).render(
  <StrictMode>
    <PageGuard>
      <App />
    </PageGuard>
  </StrictMode>,
);
