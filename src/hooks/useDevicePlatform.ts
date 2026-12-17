import { useEffect, useState } from 'react';

export type DevicePlatform = 'ios' | 'android' | 'desktop';
export type PlatformPreference = 'auto' | 'ios' | 'android';

const PLATFORM_PREF_KEY = 'ges_platform_preview_pref';
const PLATFORM_CHANGE_EVENT = 'ges-platform-pref-change';

export function detectHardwarePlatform(): DevicePlatform {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'desktop';
  }
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;

  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    (platform === 'MacIntel' && maxTouchPoints > 1);
  if (isIOS) return 'ios';

  const isAndroid = /Android/i.test(ua);
  if (isAndroid) return 'android';

  return 'desktop';
}

export function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const standaloneMatch =
      typeof window.matchMedia === 'function'
        ? Boolean(window.matchMedia('(display-mode: standalone)')?.matches)
        : false;
    const iosStandalone =
      (window.navigator as unknown as { standalone?: boolean })?.standalone === true;
    const androidTwa =
      typeof document !== 'undefined' &&
      typeof document.referrer === 'string' &&
      document.referrer.startsWith('android-app://');
    return standaloneMatch || iosStandalone || androidTwa;
  } catch {
    return false;
  }
}

export function getPlatformPreference(): PlatformPreference {
  try {
    const val = window.localStorage.getItem(PLATFORM_PREF_KEY);
    if (val === 'ios' || val === 'android' || val === 'auto') {
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return 'auto';
}

export function setPlatformPreference(pref: PlatformPreference): void {
  try {
    window.localStorage.setItem(PLATFORM_PREF_KEY, pref);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(PLATFORM_CHANGE_EVENT, { detail: pref }));
}

export function useDevicePlatform() {
  const [detectedPlatform, setDetectedPlatform] = useState<DevicePlatform>(() =>
    detectHardwarePlatform()
  );
  const [preference, setPreference] = useState<PlatformPreference>(() =>
    getPlatformPreference()
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    detectStandaloneMode()
  );
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const effectivePlatform: DevicePlatform =
    preference === 'auto' ? detectedPlatform : preference;

  useEffect(() => {
    const updateMedia = () => {
      setDetectedPlatform(detectHardwarePlatform());
      setIsStandalone(detectStandaloneMode());
      setIsCompactViewport(window.innerWidth < 768);
    };

    const handlePrefChange = () => {
      setPreference(getPlatformPreference());
    };

    const standaloneQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    standaloneQuery?.addEventListener?.('change', updateMedia);
    window.addEventListener('resize', updateMedia);
    window.addEventListener(PLATFORM_CHANGE_EVENT, handlePrefChange);

    return () => {
      standaloneQuery?.removeEventListener?.('change', updateMedia);
      window.removeEventListener('resize', updateMedia);
      window.removeEventListener(PLATFORM_CHANGE_EVENT, handlePrefChange);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-platform', effectivePlatform);
    document.documentElement.setAttribute(
      'data-standalone',
      isStandalone ? 'true' : 'false'
    );
  }, [effectivePlatform, isStandalone]);

  return {
    platform: effectivePlatform,
    detectedPlatform,
    preference,
    isIOS: effectivePlatform === 'ios',
    isAndroid: effectivePlatform === 'android',
    isDesktop: effectivePlatform === 'desktop',
    isStandalone,
    isCompactViewport,
    setPreference: setPlatformPreference,
  };
}
