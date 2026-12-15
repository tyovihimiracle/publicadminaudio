import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  MoreVertical,
  PlusSquare,
  Share,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { usePWAInstall } from '../hooks/usePWAInstall';

const TOUR_CONFIRMED_KEY = 'ges_pwa_install_confirmed';
export const OPEN_PWA_TOUR_EVENT = 'ges-open-onboarding-tour';

type DeviceOS = 'android' | 'ios' | null;

function readConfirmedFlag(): boolean {
  try {
    return window.localStorage.getItem(TOUR_CONFIRMED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveConfirmedFlag(): void {
  try {
    window.localStorage.setItem(TOUR_CONFIRMED_KEY, '1');
  } catch {
    // ignore storage errors in restricted browsing modes
  }
}

export const PWAOnboardingTour: React.FC = () => {
  const { isInstallable, isInstalled, isIOS: detectedIOS, install } = usePWAInstall();
  const { isIOS: platformIsIOS, isAndroid: platformIsAndroid } = useDevicePlatform();
  const [isOpen, setIsOpen] = useState(false);
  const [selectedOS, setSelectedOS] = useState<DeviceOS>(null);
  const [androidClicked, setAndroidClicked] = useState(false);
  const [androidPromptResult, setAndroidPromptResult] = useState<
    'idle' | 'accepted' | 'manual'
  >('idle');
  const [iosGuideVisible, setIosGuideVisible] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [completed, setCompleted] = useState(false);

  // Automatically launch the Onboarding Tour on startup when not installed & not yet confirmed
  useEffect(() => {
    if (isInstalled || readConfirmedFlag()) {
      return;
    }

    const timer = window.setTimeout(() => {
      setIsOpen(true);
    }, 450);

    return () => window.clearTimeout(timer);
  }, [isInstalled]);

  // Allow reopening the Onboarding Tour manually via header/hero buttons
  useEffect(() => {
    const handleOpenRequest = () => {
      setSelectedOS(platformIsAndroid ? 'android' : platformIsIOS ? 'ios' : null);
      setAndroidClicked(false);
      setAndroidPromptResult('idle');
      setIosGuideVisible(false);
      setConfirmChecked(false);
      setCompleted(false);
      setIsOpen(true);
    };

    window.addEventListener(OPEN_PWA_TOUR_EVENT, handleOpenRequest);
    return () =>
      window.removeEventListener(OPEN_PWA_TOUR_EVENT, handleOpenRequest);
  }, [platformIsAndroid, platformIsIOS]);

  // Auto-mark confirmed if browser fires appinstalled
  useEffect(() => {
    if (isInstalled && isOpen) {
      saveConfirmedFlag();
      setCompleted(true);
    }
  }, [isInstalled, isOpen]);

  const handleSelectOS = (os: 'android' | 'ios') => {
    setSelectedOS(os);
    setAndroidClicked(false);
    setAndroidPromptResult('idle');
    setIosGuideVisible(false);
    setConfirmChecked(false);
    setCompleted(false);
  };

  const handleResetDevice = () => {
    setSelectedOS(null);
    setAndroidClicked(false);
    setAndroidPromptResult('idle');
    setIosGuideVisible(false);
    setConfirmChecked(false);
  };

  const handleAndroidInstallClick = async () => {
    setAndroidClicked(true);
    if (isInstallable) {
      const accepted = await install();
      if (accepted) {
        setAndroidPromptResult('accepted');
        setConfirmChecked(true);
        return;
      }
    }
    setAndroidPromptResult('manual');
  };

  const handleConfirmInstalled = () => {
    saveConfirmedFlag();
    setCompleted(true);
    window.setTimeout(() => {
      setIsOpen(false);
    }, 1100);
  };

  const currentStepNumber = !selectedOS
    ? 1
    : selectedOS === 'ios' && !iosGuideVisible
      ? 2
      : selectedOS === 'android' && !androidClicked
        ? 2
        : 3;

  const isNativeSheet = platformIsIOS || platformIsAndroid;
  let isInIframe = false;
  try {
    isInIframe = typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    isInIframe = true;
  }
  const standaloneUrl = typeof window !== 'undefined' ? window.location.href : '/';

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#120B08]/70 dark:bg-black/85 backdrop-blur-xs ${
            isNativeSheet
              ? 'align-items-end align-items-sm-center p-0 p-sm-3'
              : 'align-items-center p-3'
          }`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-onboarding-title"
        >
          <motion.div
            initial={
              isNativeSheet
                ? { opacity: 0, y: 40 }
                : { opacity: 0, scale: 0.96, y: 12 }
            }
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              isNativeSheet
                ? { opacity: 0, y: 36 }
                : { opacity: 0, scale: 0.96, y: 12 }
            }
            transition={
              platformIsIOS
                ? { type: 'spring', stiffness: 390, damping: 32 }
                : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }
            }
            onClick={(e) => e.stopPropagation()}
            className={`card w-100 max-w-xl max-h-[92dvh] overflow-y-auto bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-2xl ${
              isNativeSheet
                ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]'
                : ''
            }`}
          >
            {isNativeSheet && (
              <div className="d-sm-none mx-auto mb-3 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123]" aria-hidden="true" />
            )}

            {/* Header */}
            <div className="d-flex align-items-start justify-content-between gap-3">
              <div className="d-flex align-items-center gap-3">
                <div className="d-flex h-11 w-11 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <div className="d-inline-flex align-items-center gap-1.5 text-[11px] fw-bold tracking-wide text-[#5C3A21] dark:text-[#D4A373]">
                    <Sparkles className="h-3 w-3" />
                    <span>Onboarding Tour · Step {currentStepNumber} of 3</span>
                  </div>
                  <h3
                    id="pwa-onboarding-title"
                    className="h5 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0 mt-0.5"
                  >
                    Install Public Admin Lecture App
                  </h3>
                  <p className="mt-0.5 text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                    Quick guided setup tailored to how apps run on your device
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="btn btn-link p-2 min-h-[40px] min-w-[40px] d-flex align-items-center justify-content-center text-[#8C6B53] dark:text-[#C9B29F] dark:hover:text-[#FFFFFF]"
                aria-label="Close onboarding tour"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tour Progress Bar */}
            <div className="mt-3.5 d-flex align-items-center gap-2">
              {[1, 2, 3].map((step) => (
                <div
                  key={step}
                  className={`h-1.5 flex-1 rounded-pill transition-colors duration-200 ${
                    step <= currentStepNumber
                      ? 'bg-[#5C3A21] dark:bg-[#D4A373]'
                      : 'bg-[#E6D9CC] dark:bg-[#302017]'
                  }`}
                />
              ))}
            </div>

            {/* Body */}
            <AnimatePresence mode="wait">
              {completed ? (
                <motion.div
                  key="completed"
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="mt-4 rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] p-5 text-center"
                >
                  <div className="mx-auto mb-3 d-flex h-12 w-12 align-items-center justify-content-center rounded-circle bg-[#5C3A21] dark:bg-[#7A4928] text-[#FFFFFF]">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <h4 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
                    App Installation Confirmed!
                  </h4>
                  <p className="text-xs text-[#6F4E37] dark:text-[#E7D8C9] mb-0">
                    You&apos;re all set. Open Public Admin Lecture directly from your Home
                    Screen anytime.
                  </p>
                </motion.div>
              ) : selectedOS === null ? (
                <motion.div
                  key="choose-os"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                  className="mt-4 space-y-3"
                >
                  <p className="text-sm fw-semibold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                    Are you using Android or iOS?
                  </p>
                  <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                    Android installs via Chrome WebAPK; iPhone &amp; iPad install via Safari Add to Home Screen for full-screen standalone audio.
                  </p>

                  <div className="row g-2.5 g-sm-3 pt-1">
                    <div className="col-12 col-sm-6">
                      <motion.button
                        whileTap={{ scale: 0.98 }}
                        type="button"
                        onClick={() => handleSelectOS('android')}
                        className="btn w-100 h-100 p-3.5 sm:p-4 text-start rounded-3 d-flex flex-column justify-content-between gap-2.5 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] hover:border-[#5C3A21] dark:hover:border-[#D4A373] transition-all"
                      >
                        <div className="d-flex align-items-center justify-content-between w-100">
                          <span className="d-flex h-10 w-10 align-items-center justify-content-center rounded-2 bg-[#F3ECE4] dark:bg-[#1C120D] text-[#5C3A21] dark:text-[#D4A373]">
                            <Download className="h-4 w-4" />
                          </span>
                          {(!detectedIOS || platformIsAndroid) && (
                            <span className="text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                              {platformIsAndroid ? 'Detected' : 'Recommended'}
                            </span>
                          )}
                        </div>
                        <div>
                          <div className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                            Android
                          </div>
                          <div className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mt-0.5">
                            Chrome WebAPK · Material UI
                          </div>
                        </div>
                      </motion.button>
                    </div>

                    <div className="col-12 col-sm-6">
                      <motion.button
                        whileTap={{ scale: 0.98 }}
                        type="button"
                        onClick={() => handleSelectOS('ios')}
                        className="btn w-100 h-100 p-3.5 sm:p-4 text-start rounded-3 d-flex flex-column justify-content-between gap-2.5 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] hover:border-[#5C3A21] dark:hover:border-[#D4A373] transition-all"
                      >
                        <div className="d-flex align-items-center justify-content-between w-100">
                          <span className="d-flex h-10 w-10 align-items-center justify-content-center rounded-2 bg-[#F3ECE4] dark:bg-[#1C120D] text-[#5C3A21] dark:text-[#D4A373]">
                            <Share className="h-4 w-4" />
                          </span>
                          {(detectedIOS || platformIsIOS) && (
                            <span className="text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                              Detected
                            </span>
                          )}
                        </div>
                        <div>
                          <div className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                            iOS (iPhone / iPad)
                          </div>
                          <div className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mt-0.5">
                            Apple Safari · Cupertino UI
                          </div>
                        </div>
                      </motion.button>
                    </div>
                  </div>
                </motion.div>
              ) : selectedOS === 'android' ? (
                <motion.div
                  key="android-flow"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                  className="mt-4 space-y-3"
                >
                  <div className="d-flex align-items-center justify-content-between">
                    <button
                      type="button"
                      onClick={handleResetDevice}
                      className="btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] text-decoration-none"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Change device
                    </button>
                    <span className="text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                      Android Setup
                    </span>
                  </div>

                  <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3">
                    <div>
                      <h4 className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
                        Install Public Admin Lecture on Android
                      </h4>
                      <p className="text-xs text-[#6F4E37] dark:text-[#E7D8C9] mb-0">
                        Click the <strong>Install App</strong> button below to
                        install Public Admin Lecture onto your Android home screen and app
                        drawer.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={handleAndroidInstallClick}
                      className="btn btn-success w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2.5 text-sm fw-bold shadow-sm"
                    >
                      <Download className="h-4 w-4" />
                      Install App
                    </button>

                    {androidClicked && androidPromptResult === 'manual' && (
                      <motion.div
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="rounded-3 bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-3 space-y-2.5"
                      >
                        {isInIframe && (
                          <div className="space-y-2 pb-1">
                            <p className="text-xs fw-semibold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                              Open in Chrome directly to trigger the Android app installer:
                            </p>
                            <a
                              href={standaloneUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-primary btn-sm w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2 text-xs fw-bold"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              Open App in Chrome to Install
                            </a>
                          </div>
                        )}
                        <p className="text-xs fw-semibold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                          {isInIframe
                            ? 'Or once opened in Chrome:'
                            : "If the automatic prompt didn't pop up in your browser:"}
                        </p>
                        <ol className="ps-4 mb-0 space-y-1.5 text-xs text-[#6F4E37] dark:text-[#E7D8C9]">
                          <li>
                            Tap the{' '}
                            <span className="d-inline-flex align-items-center gap-0.5 fw-semibold text-[#2B1810] dark:text-[#FFFFFF]">
                              three dots (<MoreVertical className="h-3 w-3" />)
                            </span>{' '}
                            in the top-right corner of Chrome.
                          </li>
                          <li>
                            Select <strong>Install app</strong> or{' '}
                            <strong>Add to Home screen</strong>.
                          </li>
                          <li>
                            Tap <strong>Install</strong> to place Public Admin Lecture on
                            your Home Screen.
                          </li>
                        </ol>
                      </motion.div>
                    )}

                    {androidClicked && androidPromptResult === 'accepted' && (
                      <div className="rounded-3 bg-[#F3ECE4] dark:bg-[#1C120D] border border-[#D6C3B0] dark:border-[#7A4928] p-3 text-xs text-[#4A2C1D] dark:text-[#F5ECE3]">
                        Great! Your browser has started installing{' '}
                        <strong>Public Admin Lecture</strong>. Confirm below once the icon
                        appears.
                      </div>
                    )}
                  </div>

                  {/* Confirmation Block */}
                  {androidClicked && (
                    <motion.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] p-3.5 space-y-3"
                    >
                      <label className="d-flex align-items-start gap-2.5 cursor-pointer mb-0">
                        <input
                          type="checkbox"
                          checked={confirmChecked}
                          onChange={(e) => setConfirmChecked(e.target.checked)}
                          className="form-check-input mt-0.5 shrink-0"
                        />
                        <span className="text-xs fw-medium text-[#2B1810] dark:text-[#FFFFFF]">
                          I confirm that I have installed the{' '}
                          <strong>Public Admin Lecture</strong> app on my Android device.
                        </span>
                      </label>
                      <button
                        type="button"
                        disabled={!confirmChecked}
                        onClick={handleConfirmInstalled}
                        className="btn btn-success w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2 text-xs fw-bold"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Confirm App Is Installed
                      </button>
                    </motion.div>
                  )}
                </motion.div>
              ) : (
                <motion.div
                  key="ios-flow"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                  className="mt-4 space-y-3"
                >
                  <div className="d-flex align-items-center justify-content-between">
                    <button
                      type="button"
                      onClick={handleResetDevice}
                      className="btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] text-decoration-none"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Change device
                    </button>
                    <span className="text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                      iOS Safari Setup
                    </span>
                  </div>

                  {!iosGuideVisible ? (
                    <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3">
                      <div>
                        <h4 className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
                          Install Public Admin Lecture on iPhone / iPad
                        </h4>
                        <p className="text-xs text-[#6F4E37] dark:text-[#E7D8C9] mb-0">
                          Click <strong>Install App</strong> below to view the
                          visual 3-step Safari installation guide.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setIosGuideVisible(true)}
                        className="btn btn-success w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2.5 text-sm fw-bold shadow-sm"
                      >
                        <Download className="h-4 w-4" />
                        Install App
                      </button>
                    </div>
                  ) : (
                    <motion.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2 }}
                      className="space-y-3"
                    >
                      <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-3 p-sm-4 space-y-3">
                        <div className="d-flex align-items-center gap-2">
                          <Share className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                          <h4 className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                            Follow these 3 steps in Safari:
                          </h4>
                        </div>

                        {/* Step 1 */}
                        <div className="rounded-3 bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-3 space-y-2.5">
                          <div className="d-flex align-items-center gap-2.5">
                            <span className="d-flex h-6 w-6 shrink-0 align-items-center justify-content-center rounded-circle bg-[#5C3A21] dark:bg-[#7A4928] text-[11px] fw-bold text-[#FFFFFF]">
                              1
                            </span>
                            <div className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] d-flex align-items-center gap-1.5">
                              <Share className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                              <span>Step 1: Tap the Share icon in Safari.</span>
                            </div>
                          </div>
                          <div className="overflow-hidden rounded-3 border border-[#E6D9CC] dark:border-[#3D281D] bg-[#120B08]">
                            <img
                              src="/src/assets/images/ios_safari_share_1795782256771.jpg"
                              alt="Step 1: Tap the Share icon at the bottom of Safari"
                              className="w-100 h-36 sm:h-44 object-cover"
                              referrerPolicy="no-referrer"
                            />
                          </div>
                        </div>

                        {/* Step 2 */}
                        <div className="rounded-3 bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-3 space-y-2.5">
                          <div className="d-flex align-items-center gap-2.5">
                            <span className="d-flex h-6 w-6 shrink-0 align-items-center justify-content-center rounded-circle bg-[#5C3A21] dark:bg-[#7A4928] text-[11px] fw-bold text-[#FFFFFF]">
                              2
                            </span>
                            <div className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] d-flex align-items-center gap-1.5">
                              <PlusSquare className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                              <span>
                                Step 2: Scroll down and select Add to Home
                                Screen.
                              </span>
                            </div>
                          </div>
                          <div className="overflow-hidden rounded-3 border border-[#E6D9CC] dark:border-[#3D281D] bg-[#120B08]">
                            <img
                              src="/src/assets/images/ios_add_homescreen_1795782256617.jpg"
                              alt="Step 2: Scroll down and select Add to Home Screen"
                              className="w-100 h-36 sm:h-44 object-cover"
                              referrerPolicy="no-referrer"
                            />
                          </div>
                        </div>

                        {/* Step 3 */}
                        <div className="rounded-3 bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-3 space-y-2.5">
                          <div className="d-flex align-items-center gap-2.5">
                            <span className="d-flex h-6 w-6 shrink-0 align-items-center justify-content-center rounded-circle bg-[#5C3A21] dark:bg-[#7A4928] text-[11px] fw-bold text-[#FFFFFF]">
                              3
                            </span>
                            <div className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] d-flex align-items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                              <span>
                                Step 3: Tap Add at the top-right corner.
                              </span>
                            </div>
                          </div>
                          <div className="overflow-hidden rounded-3 border border-[#E6D9CC] dark:border-[#3D281D] bg-[#120B08]">
                            <img
                              src="/src/assets/images/ios_confirm_add_1795782257060.jpg"
                              alt="Step 3: Tap Add at the top-right corner"
                              className="w-100 h-36 sm:h-44 object-cover"
                              referrerPolicy="no-referrer"
                            />
                          </div>
                        </div>

                        <div className="rounded-3 bg-[#F3ECE4] dark:bg-[#1C120D] border border-[#D6C3B0] dark:border-[#7A4928] p-3 text-xs text-[#2B1810] dark:text-[#F5ECE3] mb-0">
                          After that, the <strong>Public Admin Lecture</strong> app icon
                          will appear on your Home Screen.
                        </div>
                      </div>

                      {/* iOS Install Confirmation */}
                      <div className="rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] p-3.5 space-y-3">
                        <label className="d-flex align-items-start gap-2.5 cursor-pointer mb-0">
                          <input
                            type="checkbox"
                            checked={confirmChecked}
                            onChange={(e) => setConfirmChecked(e.target.checked)}
                            className="form-check-input mt-0.5 shrink-0"
                          />
                          <span className="text-xs fw-medium text-[#2B1810] dark:text-[#FFFFFF]">
                            I confirm that I followed the steps and the{' '}
                            <strong>Public Admin Lecture</strong> app is installed on my
                            Home Screen.
                          </span>
                        </label>
                        <button
                          type="button"
                          disabled={!confirmChecked}
                          onClick={handleConfirmInstalled}
                          className="btn btn-success w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2.5 text-xs fw-bold"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          Confirm App Is Installed
                        </button>
                      </div>
                    </motion.div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {!completed && (
              <div className="mt-3 d-flex justify-content-end">
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="btn btn-link p-0 text-xs text-[#8C6B53] dark:text-[#C9B29F] text-decoration-none"
                >
                  Remind me later
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
