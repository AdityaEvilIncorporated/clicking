import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installSaveWords, PageGuard } from '@clinic-os/ui';
import './index.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

installSaveWords();

createRoot(root).render(
  <StrictMode>
    <PageGuard>
      <App />
    </PageGuard>
  </StrictMode>,
);
