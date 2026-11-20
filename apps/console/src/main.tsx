import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { router } from './router.tsx';
import { SyncProvider } from './zero/provider.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SyncProvider>
      <RouterProvider router={router} />
    </SyncProvider>
  </StrictMode>,
);
