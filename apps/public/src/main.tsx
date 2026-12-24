import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PageGuard } from '@clinic-os/ui';
import './index.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

createRoot(root).render(
  <StrictMode>
    <PageGuard more={<p lang="hi">यह पेज नहीं खुल सका। इसे फिर से खोलें।</p>}>
      <App />
    </PageGuard>
  </StrictMode>,
);
