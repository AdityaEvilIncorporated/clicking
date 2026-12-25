import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PageGuard } from '@clinic-os/ui';
import './index.css';
import { App } from './App';

const el = document.getElementById('root');
if (!el) throw new Error('#root missing');
createRoot(el).render(
  <StrictMode>
    <PageGuard>
      <App />
    </PageGuard>
  </StrictMode>,
);
