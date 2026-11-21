import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from './workspace/shell.tsx';
import { SyncProvider } from './zero/provider.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SyncProvider>
      <Shell />
    </SyncProvider>
  </StrictMode>,
);
