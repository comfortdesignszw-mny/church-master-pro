import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Register Service Worker for 100% offline standalone PWA capabilities
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      console.log('[Service Worker] Active & Registered for offline operation:', reg.scope);
      void reg.update().catch(() => {});
    })
    .catch((err) => {
      console.warn('[Service Worker] Registration notice:', err);
    });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
