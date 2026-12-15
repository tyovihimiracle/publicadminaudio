import React from 'react';
import { Download, Share } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { OPEN_PWA_TOUR_EVENT } from './PWAOnboardingTour';

interface PWAInstallButtonProps {
  variant?: 'header' | 'hero';
  label?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  label,
}) => {
  const { isInstalled, isInstallable, install } = usePWAInstall();
  const { isIOS } = useDevicePlatform();

  if (isInstalled) {
    return null;
  }

  const effectiveLabel = label || (isIOS ? 'Add App' : 'Install App');
  const Icon = isIOS ? Share : Download;

  const handleInstallClick = async () => {
    if (!isIOS && isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    window.dispatchEvent(new CustomEvent(OPEN_PWA_TOUR_EVENT));
  };

  if (variant === 'hero') {
    return (
      <button
        type="button"
        onClick={() => {
          void handleInstallClick();
        }}
        className="btn btn-outline-secondary btn-lg w-full sm:w-auto d-inline-flex align-items-center justify-content-center gap-2 px-4 py-2.5 min-h-[44px] text-sm text-[#2B1810] dark:text-[#FFFFFF] border-[#D6C3B0] dark:border-[#3D281D] whitespace-nowrap shrink-0"
      >
        <Icon className="h-4 w-4 shrink-0 text-[#5C3A21] dark:text-[#D4A373]" />
        <span>{effectiveLabel}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        void handleInstallClick();
      }}
      aria-label={effectiveLabel}
      title={effectiveLabel}
      className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center justify-content-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[40px] min-w-[40px] text-xs fw-semibold text-[#2B1810] dark:text-[#FFFFFF] border-[#E6D9CC] dark:border-[#3D281D] whitespace-nowrap shrink-0"
    >
      <Icon className="h-4 w-4 shrink-0 text-[#5C3A21] dark:text-[#D4A373]" />
      <span className="hidden lg:inline">{effectiveLabel}</span>
    </button>
  );
};
