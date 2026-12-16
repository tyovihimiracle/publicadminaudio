import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, CreditCard, ShieldCheck, X } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { apiFetch } from '../lib/api';
import {
  createPendingCoursePayment,
  verifyAndUnlockCourseInFirestore,
} from '../lib/firestoreDb';
import type { CourseBlock, PaymentRecord, UserProfile } from '../types';
import { LegalTermsModal } from './LegalTermsModal';

interface CheckoutModalProps {
  user: UserProfile;
  sessionId: number;
  sessionName: string;
  academicLevel: string;
  course: CourseBlock;
  studentEmail: string;
  onSuccess: () => Promise<void> | void;
  onClose: () => void;
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  user,
  sessionId,
  sessionName,
  academicLevel,
  course,
  studentEmail,
  onSuccess,
  onClose,
}) => {
  const { isIOS, isAndroid } = useDevicePlatform();
  const isNativeSheet = isIOS || isAndroid;

  const [channel, setChannel] = useState<'Card' | 'Bank Transfer' | 'USSD'>('Card');
  const [step, setStep] = useState<'select' | 'gateway' | 'verifying' | 'done'>(
    'select'
  );
  const [pendingPayment, setPendingPayment] = useState<PaymentRecord | null>(
    null
  );
  const [acceptedNoRefund, setAcceptedNoRefund] = useState(false);
  const [showLegalModal, setShowLegalModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleInitialize = async () => {
    if (!acceptedNoRefund) {
      setError(
        'Please confirm that you understand all course payments are final and non-refundable before proceeding.'
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payment = await createPendingCoursePayment(user, course, sessionId);
      setPendingPayment(payment);

      try {
        const res = await apiFetch<{
          sandboxMode: boolean;
          authorizationUrl?: string;
        }>('/api/payments/initialize', {
          method: 'POST',
          body: JSON.stringify({
            email: studentEmail,
            amountNgn: course.priceNgn,
            reference: payment.reference,
            metadata: {
              courseId: course.id,
              courseCode: course.courseCode,
              academicLevel,
              sessionId,
            },
          }),
        });
        if (!res.sandboxMode && res.authorizationUrl) {
          const parsed = new URL(res.authorizationUrl);
          if (parsed.protocol === 'https:') {
            window.location.href = parsed.toString();
            return;
          }
        }
      } catch {
        // Fallback to direct sandbox verification modal if stateless Paystack route is offline
      }

      setStep('gateway');
    } catch (err) {
      const conflictData = err as {
        alreadyPaid?: boolean;
        payment?: PaymentRecord;
      } | null;
      if (conflictData?.alreadyPaid) {
        if (conflictData.payment) {
          setPendingPayment(conflictData.payment);
        }
        setStep('done');
        await onSuccess();
        return;
      }
      setError(
        err instanceof Error ? err.message : 'Unable to initialize payment.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteVerification = async () => {
    if (!pendingPayment) return;
    setStep('verifying');
    setError(null);
    try {
      await apiFetch<{ verified: boolean }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          reference: pendingPayment.reference,
          expectedAmountNgn: pendingPayment.amountNgn,
        }),
      });
      await verifyAndUnlockCourseInFirestore(user, pendingPayment.reference);
      setStep('done');
      await onSuccess();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Payment verification failed.'
      );
      setStep('gateway');
    }
  };

  return (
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
        className={`card w-100 max-w-md max-h-[92dvh] overflow-y-auto bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.35rem+env(safe-area-inset-bottom,0px))] shadow-2xl ${
          isNativeSheet
            ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]'
            : ''
        }`}
      >
        {isNativeSheet && (
          <div className="d-sm-none mx-auto mb-2.5 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123]" aria-hidden="true" />
        )}
        <div className="d-flex justify-content-between align-items-center">
          <span className="text-[11px] fw-semibold text-[#8C6B53] dark:text-[#C9B29F]">
            {isIOS ? 'Apple Pay / Card Checkout' : isAndroid ? 'Google Chrome Checkout' : 'Course Checkout'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-link p-2 min-h-[40px] min-w-[40px] d-flex align-items-center justify-content-center text-[#8C6B53] hover:text-[#2B1810] dark:text-[#C9B29F] dark:hover:text-white"
            aria-label="Close checkout"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="alert alert-danger py-2.5 px-3 text-xs rounded-3 mt-2">
            {error}
          </div>
        )}

        <AnimatePresence mode="wait">
          {step === 'select' && (
            <motion.div
              key="select"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16 }}
              className="space-y-4"
            >
              <div className="text-center">
                <div className="mx-auto d-flex h-12 w-12 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <CreditCard className="h-6 w-6" />
                </div>
                <h3 className="h5 fw-bold text-[#2B1810] dark:text-white mt-3">
                  Pay for {course.courseCode}
                </h3>
                <p className="mt-1 display-6 fw-bold font-mono-tabular text-[#2B1810] dark:text-white">
                  ₦{course.priceNgn.toLocaleString()}
                </p>
                <p className="mt-1 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                  {course.title}
                </p>
                <p className="mt-0.5 text-[11px] fw-medium text-[#6F4E37] dark:text-[#C9B29F]">
                  {academicLevel} · {sessionName}
                </p>
              </div>

              <div>
                <div className="d-flex align-items-center justify-content-between mb-2">
                  <p className="text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                    Pay via Paystack
                  </p>
                  <span className="text-[11px] fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                    Verified NGN Checkout
                  </span>
                </div>
                <div className="list-group rounded-3">
                  {(['Card', 'Bank Transfer', 'USSD'] as const).map((opt) => (
                    <label
                      key={opt}
                      className="list-group-item list-group-item-action d-flex align-items-center gap-3 py-2.5 text-sm cursor-pointer"
                    >
                      <input
                        type="radio"
                        name="pay-channel"
                        checked={channel === opt}
                        onChange={() => setChannel(opt)}
                        className="form-check-input mt-0"
                      />
                      <span className="fw-medium">{opt}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="d-flex align-items-start gap-2 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                <ShieldCheck className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373] shrink-0 mt-0.5" />
                <span>
                  Unlocks {course.lectureCount} audio/video lecture{course.lectureCount === 1 ? '' : 's'} and {course.pdfCount} lecture note{course.pdfCount === 1 ? '' : 's'} for{' '}
                  <strong>
                    {course.courseCode} — {course.title}
                  </strong>{' '}
                  ({academicLevel}) for {studentEmail}.
                </span>
              </div>

              <div className="rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#4A3123] p-3">
                <label className="d-flex align-items-start gap-2 text-[11px] text-[#2B1810] dark:text-[#F5ECE3] cursor-pointer mb-0">
                  <input
                    type="checkbox"
                    checked={acceptedNoRefund}
                    onChange={(e) => {
                      setAcceptedNoRefund(e.target.checked);
                      if (e.target.checked) setError(null);
                    }}
                    className="form-check-input mt-0.5 shrink-0"
                  />
                  <span>
                    I understand and agree that this course payment is{' '}
                    <strong>100% final and strictly non-refundable</strong> once
                    digital access is unlocked, as stated in the{' '}
                    <button
                      type="button"
                      onClick={() => setShowLegalModal(true)}
                      className="btn btn-link p-0 text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] align-baseline"
                    >
                      Legal Terms &amp; No-Refund Policy
                    </button>
                    .
                  </span>
                </label>
              </div>

              <div className="d-grid gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleInitialize}
                  className="btn btn-success py-2.5 text-sm"
                >
                  {busy ? 'Initializing...' : `Pay ₦${course.priceNgn.toLocaleString()} Now`}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-outline-secondary py-2 text-sm border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          )}

          {step === 'gateway' && pendingPayment && (
            <motion.div
              key="gateway"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16 }}
              className="space-y-4"
            >
              <div className="text-center">
                <h3 className="h5 fw-bold text-[#2B1810] dark:text-white">
                  Confirm {pendingPayment.provider} Payment
                </h3>
                <p className="mt-1 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Channel: {channel} · Verify transaction to unlock {course.courseCode}
                </p>
              </div>

              <div className="list-group rounded-3 text-xs">
                <div className="list-group-item d-flex flex-wrap justify-content-between gap-2">
                  <span className="text-[#8C6B53] dark:text-[#C9B29F]">Reference</span>
                  <span className="font-mono-tabular fw-semibold text-break">
                    {pendingPayment.reference}
                  </span>
                </div>
                <div className="list-group-item d-flex flex-wrap justify-content-between gap-2">
                  <span className="text-[#8C6B53] dark:text-[#C9B29F]">Course</span>
                  <span className="fw-semibold">
                    {course.courseCode} — {course.title}
                  </span>
                </div>
                <div className="list-group-item d-flex flex-wrap justify-content-between gap-2">
                  <span className="text-[#8C6B53] dark:text-[#C9B29F]">Level</span>
                  <span className="fw-semibold">{academicLevel}</span>
                </div>
                <div className="list-group-item d-flex justify-content-between gap-2">
                  <span className="text-[#8C6B53] dark:text-[#C9B29F]">Amount</span>
                  <span className="font-mono-tabular fw-bold">
                    ₦{pendingPayment.amountNgn.toLocaleString()}
                  </span>
                </div>
                <div className="list-group-item d-flex flex-wrap justify-content-between gap-2">
                  <span className="text-[#8C6B53] dark:text-[#C9B29F]">Student</span>
                  <span className="text-break">{studentEmail}</span>
                </div>
              </div>

              <div className="d-flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-outline-secondary flex-fill py-2 text-sm border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCompleteVerification}
                  className="btn btn-success flex-fill py-2 text-sm"
                >
                  Verify Payment
                </button>
              </div>
            </motion.div>
          )}

          {step === 'verifying' && (
            <motion.div
              key="verifying"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="py-5 text-center space-y-3"
            >
              <div className="spinner-border text-[#5C3A21] dark:text-[#D4A373]" role="status" />
              <p className="text-sm fw-semibold text-[#6F4E37] dark:text-[#F5ECE3]">
                Verifying course payment with server...
              </p>
            </motion.div>
          )}

          {step === 'done' && (
            <motion.div
              key="done"
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="py-4 text-center space-y-4"
            >
              <motion.div
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 360, damping: 22 }}
                className="mx-auto d-flex h-16 w-16 align-items-center justify-content-center rounded-circle bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] text-[#5C3A21] dark:text-[#D4A373]"
              >
                <CheckCircle2 className="h-10 w-10" />
              </motion.div>
              <div>
                <h4 className="h5 fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                  Course Unlocked!
                </h4>
                <p className="mt-1 text-sm text-[#6F4E37] dark:text-[#F5ECE3]">
                  {course.courseCode} — {course.title} audio lectures, video
                  lectures, and lecture notes are now unlocked for you.
                </p>
                <p className="mt-2 text-xs font-mono-tabular fw-semibold text-[#2B1810] dark:text-[#C9B29F]">
                  Reference: {pendingPayment?.reference}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="btn btn-success w-100 py-2.5 text-sm"
              >
                Start Learning {course.courseCode}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {showLegalModal && (
            <LegalTermsModal
              key="checkout-legal-modal"
              onClose={() => setShowLegalModal(false)}
              onAccept={() => {
                setAcceptedNoRefund(true);
                setShowLegalModal(false);
                setError(null);
              }}
            />
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>
  );
};
