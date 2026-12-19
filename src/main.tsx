import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import './styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(<App />);

// PWA: register the offline/service-worker shell in production builds only,
// and never on local hosts (localhost / 127.0.0.1 / [::1]) where stale caches
// would hide fresh local data. On local hosts, unregister any leftover worker
// and clear its caches so local preview always reflects the latest build.
const IS_LOCAL_HOST =
  typeof location !== 'undefined' &&
  (location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1' ||
    location.hostname === '[::1]' ||
    location.hostname === '::1');

if ('serviceWorker' in navigator) {
  if (IS_LOCAL_HOST) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.getRegistrations().then((regs) =>
        regs.forEach((reg) => reg.unregister()),
      );
      if ('caches' in window) {
        caches.keys().then((keys) =>
          keys
            .filter((k) => k.startsWith('rail-atlas-'))
            .forEach((k) => caches.delete(k)),
        );
      }
    });
  } else if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      registerSW({
        immediate: true,
        // registerType: 'autoUpdate' in vite.config.ts makes Workbox skip
        // waiting and reload the page once the new precache is active.
        onRegisterError(err) {
          console.warn('Service worker registration failed:', err);
        },
      });
    });
  }
}
