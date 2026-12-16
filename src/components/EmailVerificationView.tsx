import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  CheckCircle2,
  LogOut,
  MailCheck,
  Moon,
  RefreshCw,
  Send,
  Sun,
} from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { GesLogo } from './GesLogo';

interface EmailVerificationViewProps {
  email: string;
  darkMode: boolean;
  onToggleDark: () => void;
  busy: boolean;
  verifiedTransition: boolean;
  notice: string | null;
  noticeTone?: 'info' | 'success' | 'error';
  onCheckVerified: () => Promise<void>;
  onResendLink: () => Promise<void>;
  onUseAnotherAccount: () => Promise<void>;
}

export const EmailVerificationView: React.FC<EmailVerificationViewProps> = ({
  email,
  darkMode,
  onToggleDark,
  busy,
  verifiedTransition,
  notice,
  noticeTone = 'info',
  onCheckVerified,
  onResendLink,
  onUseAnotherAccount,
}) => {
  const { isIOS, isAndroid } = useDevicePlatform();
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const handleResendClick = async () => {
    if (busy || resendCooldown > 0 || verifiedTransition) return;
    await onResendLink();
    setResendCooldown(45);
  };

  return (
    <div className="min-h-dvh-app pb-safe bg-[#FAF7F3] dark:bg-[#120B08] text-[#2B1810] dark:text-white d-flex flex-column">
      <header
        className={`navbar sticky-top z-30 pt-[calc(0.6rem+env(safe-area-inset-top,0px))] pb-2.5 px-3 px-sm-4 ${
          isIOS
            ? 'ios-glass-header'
            : isAndroid
              ? 'android-m3-header'
              : 'border-bottom border-[#E6D9CC] dark:border-[#3D281D] bg-[#FFFFFF]/95 dark:bg-[#1C120D]/95 backdrop-blur-md'
        }`}
      >
        <div className="container-xl px-0 d-flex align-items-center justify-content-between gap-3">
          <GesLogo size="sm" />
          <div className="d-flex align-items-center gap-2">
            <motion.button
              whileTap={{ scale: 0.92 }}
              type="button"
              onClick={onToggleDark}
              className="btn btn-outline-secondary d-flex align-items-center justify-content-center p-0 min-h-[40px] min-w-[40px] border-[#E6D9CC] dark:border-[#3D281D]"
              aria-label="Toggle color theme"
            >
              {darkMode ? (
                <Sun className="h-4 w-4 text-[#D4A373]" />
              ) : (
                <Moon className="h-4 w-4 text-[#5C3A21]" />
              )}
            </motion.button>
            <button
              type="button"
              onClick={() => void onUseAnotherAccount()}
              className="btn btn-outline-secondary btn-sm px-3 py-1.5 min-h-[40px] text-xs border-[#E6D9CC] dark:border-[#3D281D] text-[#2B1810] dark:text-white d-inline-flex align-items-center gap-1.5"
            >
              <LogOut className="h-3.5 w-3.5" />
              Back to Login
            </button>
          </div>
        </div>
      </header>

      <main className="container-xl px-3 px-sm-4 flex-grow-1 d-flex align-items-center justify-content-center py-4 py-sm-5">
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="card w-100 max-w-4xl overflow-hidden bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D]"
        >
          <div className="row g-0 align-items-stretch">
            {/* Editorial Warm Espresso Guide Panel */}
            <div className="col-lg-5 p-4 p-sm-5 bg-gradient-to-br from-[#2B1810] via-[#3E2417] to-[#4A2C1D] text-[#FAF7F3] d-flex flex-column justify-content-between gap-4">
              <div className="space-y-3">
                <p className="text-xs fw-semibold text-[#D4A373] mb-0">
                  Public Admin Lecture Platform · Email Security
                </p>
                <h1 className="h3 font-display fw-bold text-white lh-sm text-balance mb-0">
                  Confirm your Gmail to unlock your login
                </h1>
                <p className="text-xs sm:text-sm text-[#E7D8C9] lh-relaxed mb-0">
                  Once you tap the link in your inbox, you will be redirected
                  straight to the login screen so you can sign in and access
                  your courses.
                </p>
              </div>

              <div className="space-y-3 pt-3 border-top border-white/15">
                <div className="d-flex align-items-start gap-3">
                  <span className="font-mono-tabular text-xs fw-bold text-[#D4A373] pt-0.5 shrink-0">
                    01.
                  </span>
                  <div className="text-xs text-[#F5ECE3] lh-base">
                    Open Gmail for <strong className="text-white break-all">{email}</strong>
                  </div>
                </div>
                <div className="d-flex align-items-start gap-3">
                  <span className="font-mono-tabular text-xs fw-bold text-[#D4A373] pt-0.5 shrink-0">
                    02.
                  </span>
                  <div className="text-xs text-[#F5ECE3] lh-base">
                    Tap the verification link inside the message (check Spam or Promotions if needed)
                  </div>
                </div>
                <div className="d-flex align-items-start gap-3">
                  <span className="font-mono-tabular text-xs fw-bold text-[#D4A373] pt-0.5 shrink-0">
                    03.
                  </span>
                  <div className="text-xs text-[#F5ECE3] lh-base">
                    You will automatically land on the Login page ready to enter your portal
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-[#C9B29F] mb-0">
                100 Level – 400 Level · Audio Lectures · Video Lectures · Study Notes
              </p>
            </div>

            {/* Clean Verification Action Panel */}
            <div className="col-lg-7 p-4 p-sm-5 d-flex flex-column justify-content-center gap-4">
              {verifiedTransition ? (
                <motion.div
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="py-4 text-center space-y-3"
                >
                  <div className="mx-auto d-flex h-16 w-16 align-items-center justify-content-center rounded-3 bg-[#ECFDF5] dark:bg-[#064E3B]/40 text-[#059669] dark:text-[#34D399] border border-[#A7F3D0] dark:border-[#065F46]">
                    <CheckCircle2 className="h-8 w-8" />
                  </div>
                  <h2 className="h4 font-display fw-bold text-[#2B1810] dark:text-white mb-0">
                    Gmail Verified Successfully
                  </h2>
                  <p className="text-xs sm:text-sm text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                    Taking you to the login page now...
                  </p>
                </motion.div>
              ) : (
                <>
                  <div className="d-flex align-items-start gap-3">
                    <div className="d-flex h-12 w-12 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373] shrink-0">
                      <MailCheck className="h-6 w-6" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="h4 font-display fw-bold text-[#2B1810] dark:text-white mb-1">
                        Check Your Gmail Inbox
                      </h2>
                      <p className="text-xs sm:text-sm text-[#6F4E37] dark:text-[#C9B29F] lh-relaxed mb-0">
                        We sent a verification link to{' '}
                        <strong className="text-[#2B1810] dark:text-white break-all">
                          {email}
                        </strong>
                        . Open the link to verify your email—this page also
                        checks automatically and sends you straight to login.
                      </p>
                    </div>
                  </div>

                  {notice && (
                    <div
                      className={`py-2.5 px-3 text-xs rounded-3 mb-0 border ${
                        noticeTone === 'error'
                          ? 'bg-[#FEF2F2] dark:bg-[#451A1A]/40 border-[#FECACA] dark:border-[#7F1D1D] text-[#991B1B] dark:text-[#FCA5A5]'
                          : noticeTone === 'success'
                            ? 'bg-[#ECFDF5] dark:bg-[#064E3B]/30 border-[#A7F3D0] dark:border-[#065F46] text-[#065F46] dark:text-[#6EE7B7]'
                            : 'bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] text-[#5C3A21] dark:text-[#E7D8C9]'
                      }`}
                    >
                      {notice}
                    </div>
                  )}

                  <div className="d-grid gap-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onCheckVerified()}
                      className="btn btn-success py-2.5 px-4 min-h-[46px] text-sm fw-semibold d-inline-flex align-items-center justify-content-center gap-2"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {busy
                          ? 'Checking Verification...'
                          : 'I Have Verified My Email — Go to Login'}
                      </span>
                      {!busy && <ArrowRight className="h-4 w-4" />}
                    </button>

                    <button
                      type="button"
                      disabled={busy || resendCooldown > 0}
                      onClick={() => void handleResendClick()}
                      className="btn btn-outline-secondary py-2.5 px-4 min-h-[44px] text-xs fw-semibold border-[#D6C3B0] dark:border-[#4A3123] text-[#2B1810] dark:text-[#F5ECE3] d-inline-flex align-items-center justify-content-center gap-2"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {resendCooldown > 0
                        ? `Resend Available in ${resendCooldown}s`
                        : 'Resend Verification Link'}
                    </button>
                  </div>

                  <div className="pt-2 border-top border-[#E6D9CC] dark:border-[#3D281D] d-flex flex-column flex-sm-row align-items-start align-items-sm-center justify-content-between gap-2 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                    <span>Entered the wrong Gmail address?</span>
                    <button
                      type="button"
                      onClick={() => void onUseAnotherAccount()}
                      className="btn btn-link p-0 text-xs fw-semibold text-[#5C3A21] dark:text-[#D4A373] d-inline-flex align-items-center gap-1"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Use Another Account
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </motion.section>
      </main>
    </div>
  );
};
