import React, { useState } from 'react';
import { motion } from 'motion/react';
import { AlertTriangle, CheckCircle2, Scale, ShieldCheck, X } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import {
  CURRENT_LEGAL_TERMS_VERSION,
  LEGAL_EFFECTIVE_DATE,
  LEGAL_TERMS_SECTIONS,
} from '../lib/legalTerms';

interface LegalTermsModalProps {
  mandatoryGate?: boolean;
  busy?: boolean;
  error?: string | null;
  onAccept?: () => void | Promise<void>;
  onClose?: () => void;
  onDeclineLogout?: () => void | Promise<void>;
}

export const LegalTermsModal: React.FC<LegalTermsModalProps> = ({
  mandatoryGate = false,
  busy = false,
  error = null,
  onAccept,
  onClose,
  onDeclineLogout,
}) => {
  const { isIOS, isAndroid } = useDevicePlatform();
  const isNativeSheet = isIOS || isAndroid;
  const [confirmedRead, setConfirmedRead] = useState(!mandatoryGate);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#120B08]/75 dark:bg-black/85 backdrop-blur-xs ${
        isNativeSheet
          ? 'align-items-end align-items-sm-center p-0 p-sm-3'
          : 'align-items-center p-3'
      }`}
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
          isIOS
            ? { type: 'spring', stiffness: 390, damping: 32 }
            : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }
        }
        className={`card w-100 max-w-2xl max-h-[92dvh] d-flex flex-column bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] shadow-2xl overflow-hidden ${
          isNativeSheet
            ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]'
            : 'rounded-[20px]'
        }`}
      >
        {isNativeSheet && (
          <div
            className="d-sm-none mx-auto mt-2.5 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123] shrink-0"
            aria-hidden="true"
          />
        )}

        <div className="d-flex align-items-start justify-content-between gap-3 px-4 px-sm-5 pt-4 pb-3 border-bottom border-[#E6D9CC] dark:border-[#3D281D] shrink-0">
          <div className="d-flex align-items-center gap-2.5">
            <div className="d-flex h-10 w-10 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373] shrink-0">
              <Scale className="h-5 w-5" />
            </div>
            <div>
              <h2 className="h6 fw-bold text-[#2B1810] dark:text-white mb-0">
                Legal Terms, No-Refund Policy &amp; Liability Disclaimer
              </h2>
              <p className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                Version {CURRENT_LEGAL_TERMS_VERSION} · Effective {LEGAL_EFFECTIVE_DATE}
              </p>
            </div>
          </div>
          {!mandatoryGate && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="btn btn-link p-2 min-h-[40px] min-w-[40px] d-flex align-items-center justify-content-center text-[#8C6B53] hover:text-[#2B1810] dark:text-[#C9B29F] dark:hover:text-white"
              aria-label="Close legal terms"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="overflow-y-auto px-4 px-sm-5 py-4 space-y-4">
          <div className="rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#563A2B] p-3.5 space-y-1.5">
            <div className="d-flex align-items-center gap-2 text-xs fw-bold text-[#4A2C1D] dark:text-[#D4A373]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Important Notice: Final Sales &amp; Developer Protection
            </div>
            <p className="text-xs text-[#5C3A21] dark:text-[#F5ECE3] lh-relaxed mb-0">
              All course access payments grant immediate digital access to your
              selected courses and are{' '}
              <strong>100% final and non-refundable</strong>. The platform and study
              tools are supplied &ldquo;as is&rdquo; with full protection for the
              Developer and Operators against financial, academic, chargeback, or
              indirect claims.
            </p>
          </div>

          {error && (
            <div className="alert alert-danger py-2.5 px-3 text-xs rounded-3 mb-0">
              {error}
            </div>
          )}

          <div className="space-y-4">
            {LEGAL_TERMS_SECTIONS.map((section) => (
              <section key={section.id} className="space-y-1.5">
                <h3 className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white mb-0">
                  {section.title}
                </h3>
                {section.paragraphs.map((para, idx) => (
                  <p
                    key={idx}
                    className="text-xs text-[#6F4E37] dark:text-[#E7D8C9] lh-relaxed mb-0"
                  >
                    {para}
                  </p>
                ))}
              </section>
            ))}
          </div>
        </div>

        <div className="px-4 px-sm-5 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] border-top border-[#E6D9CC] dark:border-[#3D281D] bg-[#FAF7F3] dark:bg-[#160E0A] shrink-0 space-y-3">
          {mandatoryGate && (
            <label className="d-flex align-items-start gap-2.5 text-xs text-[#2B1810] dark:text-[#F5ECE3] cursor-pointer mb-0">
              <input
                type="checkbox"
                checked={confirmedRead}
                onChange={(e) => setConfirmedRead(e.target.checked)}
                className="form-check-input mt-0.5 shrink-0"
              />
              <span>
                I have read and accept the Legal Terms &amp; Conditions, Strict
                No-Refund Policy, and Developer Liability Protection.
              </span>
            </label>
          )}

          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div className="d-flex align-items-center gap-1.5 text-[11px] text-[#6F4E37] dark:text-[#C9B29F]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
              <span>Acceptance is timestamped for platform compliance</span>
            </div>

            <div className="d-flex align-items-center gap-2 ms-auto">
              {mandatoryGate && onDeclineLogout && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onDeclineLogout}
                  className="btn btn-outline-secondary btn-sm px-3 py-2 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  Decline &amp; Sign Out
                </button>
              )}
              {!mandatoryGate && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-outline-secondary btn-sm px-3 py-2 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  Close
                </button>
              )}
              {onAccept && (
                <button
                  type="button"
                  disabled={busy || (mandatoryGate && !confirmedRead)}
                  onClick={onAccept}
                  className="btn btn-success btn-sm px-3.5 py-2 text-xs d-inline-flex align-items-center gap-1.5 fw-bold"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {busy
                    ? 'Saving...'
                    : mandatoryGate
                      ? 'Accept & Continue'
                      : 'I Accept These Terms'}
                </button>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
};
