import { useEffect, useState } from 'react';
import {
  detectHardwarePlatform,
  detectStandaloneMode,
} from './useDevicePlatform';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __gesDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(() =>
      typeof window !== 'undefined'
        ? window.__gesDeferredInstallPrompt || null
        : null
    );
  const [isInstalled, setIsInstalled] = useState(() => detectStandaloneMode());
  const [isIOS, setIsIOS] = useState(() => detectHardwarePlatform() === 'ios');
  const [isAndroid, setIsAndroid] = useState(
    () => detectHardwarePlatform() === 'android'
  );
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);

  useEffect(() => {
    const hw = detectHardwarePlatform();
    setIsInstalled(detectStandaloneMode());
    setIsIOS(hw === 'ios');
    setIsAndroid(hw === 'android');

    if (window.__gesDeferredInstallPrompt) {
      setDeferredPrompt(window.__gesDeferredInstallPrompt);
    }

    if (navigator.storage?.persisted) {
      navigator.storage
        .persisted()
        .then((val) => setStoragePersisted(val))
        .catch(() => {});
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      window.__gesDeferredInstallPrompt = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      window.__gesDeferredInstallPrompt = null;
      if (navigator.storage?.persist) {
        navigator.storage
          .persist()
          .then((granted) => setStoragePersisted(granted))
          .catch(() => {});
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const requestPersistentVault = async () => {
    if (!navigator.storage?.persist) return false;
    try {
      const granted = await navigator.storage.persist();
      setStoragePersisted(granted);
      return granted;
    } catch {
      return false;
    }
  };

  const install = async () => {
    const activePrompt = deferredPrompt || window.__gesDeferredInstallPrompt;
    if (!activePrompt) return false;
    await activePrompt.prompt();
    const { outcome } = await activePrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      window.__gesDeferredInstallPrompt = null;
      void requestPersistentVault();
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    isAndroid,
    storagePersisted,
    requestPersistentVault,
    install,
  };
}
