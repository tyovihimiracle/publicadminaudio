import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __gesAppMounted?: boolean;
  }
}

const initServiceWorker = () => {
  try {
    if (import.meta.env.DEV) {
      if (!document.querySelector('link[rel="manifest"]')) {
        const manifestLink = document.createElement('link');
        manifestLink.rel = 'manifest';
        manifestLink.href = '/manifest.webmanifest';
        document.head.appendChild(manifestLink);
      }
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
      }
    } else if ('serviceWorker' in navigator) {
      registerSW({
        immediate: false,
        onRegisteredSW(_swUrl, registration) {
          if (registration) {
            window.setInterval(() => {
              void registration.update().catch(() => {});
            }, 5 * 60 * 1000);
          }
        },
      });
    }
  } catch {
    // Ignore restricted WebView/Safari SW failures
  }
};

if (document.readyState === 'complete') {
  window.setTimeout(initServiceWorker, 2000);
} else {
  window.addEventListener(
    'load',
    () => {
      window.setTimeout(initServiceWorker, 2000);
    },
    { once: true }
  );
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
