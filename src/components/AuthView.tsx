import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Headphones,
  Lock,
  Mail,
  Menu,
  MessageCircle,
  Moon,
  ShieldCheck,
  Sun,
  TrendingUp,
  User,
  Video,
  X,
} from 'lucide-react';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { setAuthToken } from '../lib/api';
import {
  clearPendingSignupExtrasForEmail,
  peekPendingSignupExtras,
  savePendingSignupExtras,
  sendVerificationLinkWithRedirect,
} from '../lib/authVerification';
import { auth } from '../lib/firebase';
import {
  ensureInitialCatalogSeededForAdmin,
  getOrCreateUserProfile,
} from '../lib/firestoreDb';
import type { UserProfile } from '../types';
import { GesLogo } from './GesLogo';
import { LegalTermsModal } from './LegalTermsModal';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthViewProps {
  darkMode: boolean;
  onToggleDark: () => void;
  onAuthenticated: (user: UserProfile, token: string | null) => void;
  initialView?: 'landing' | 'login' | 'register' | 'reset';
  initialEmail?: string;
  initialNotice?: string | null;
}

const LEVELS = ['100 Level', '200 Level', '300 Level', '400 Level'] as const;
const WHATSAPP_GROUP_URL =
  'https://chat.whatsapp.com/ENgoEeqQQolI7iAULkcoCy?s=cl&p=a&iam=2';

export const AuthView: React.FC<AuthViewProps> = ({
  darkMode,
  onToggleDark,
  onAuthenticated,
  initialView,
  initialEmail,
  initialNotice,
}) => {
  const { isIOS, isAndroid } = useDevicePlatform();
  const [view, setView] = useState<'landing' | 'login' | 'register' | 'reset'>(
    initialView ?? 'landing'
  );
  const [viewHistory, setViewHistory] = useState<
    Array<'landing' | 'login' | 'register' | 'reset'>
  >([]);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState(initialEmail ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [whatsappLinkOpened, setWhatsappLinkOpened] = useState(false);
  const [whatsappJoinedConfirmed, setWhatsappJoinedConfirmed] = useState(false);
  const [whatsappLinkCopied, setWhatsappLinkCopied] = useState(false);
  const [acceptedRegisterTerms, setAcceptedRegisterTerms] = useState(false);
  const [legalModalTarget, setLegalModalTarget] = useState<
    null | 'view' | 'register'
  >(null);
  const [academicLevel, setAcademicLevel] = useState<string>('100 Level');
  const [resetCode, setResetCode] = useState('');
  const [resetRequested, setResetRequested] = useState(false);

  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [showRegConfirmPassword, setShowRegConfirmPassword] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);

  useEffect(() => {
    if (initialView) {
      setView(initialView);
      setError(null);
    }
    if (initialEmail) {
      setEmail(initialEmail);
    }
    if (initialNotice !== undefined) {
      setNotice(initialNotice);
    }
  }, [initialView, initialEmail, initialNotice]);

  const switchView = (next: 'landing' | 'login' | 'register' | 'reset') => {
    if (next !== view) {
      setViewHistory((prev) => [...prev.slice(-19), view]);
    }
    setView(next);
    setError(null);
    setNotice(null);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goBackView = () => {
    setError(null);
    setNotice(null);
    setMobileMenuOpen(false);
    setViewHistory((prev) => {
      if (prev.length === 0) {
        setView('landing');
        return prev;
      }
      const target = prev[prev.length - 1];
      setView(target);
      return prev.slice(0, -1);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const prevView =
    viewHistory.length > 0 ? viewHistory[viewHistory.length - 1] : null;
  const canGoBackView = viewHistory.length > 0 || view !== 'landing';
  const prevViewLabel =
    prevView === 'login'
      ? 'Login'
      : prevView === 'register'
        ? 'Register'
        : prevView === 'reset'
          ? 'Reset Password'
          : 'Home';

  const formatFirebaseAuthError = (err: unknown, fallback: string): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      return 'Invalid Gmail address or password. Please check your credentials and try again.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'An account with this email already exists. Please login instead.';
    }
    if (code === 'auth/weak-password') {
      return 'Password is too weak. Use at least 8 characters with letters and numbers.';
    }
    if (
      code === 'auth/operation-not-allowed' ||
      code === 'auth/admin-restricted-operation'
    ) {
      return 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication → Sign-in method → Email/Password). Please enable it there.';
    }
    if (code === 'auth/unauthorized-domain') {
      return 'This domain is not yet authorized in Firebase Console (Authentication → Settings → Authorized domains). Add your current domain there.';
    }
    if (code === 'auth/too-many-requests') {
      return 'Too many attempts. Please wait a minute and try again.';
    }
    return err instanceof Error ? err.message : fallback;
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      try {
        await Promise.race([
          setPersistence(
            auth,
            rememberMe ? browserLocalPersistence : browserSessionPersistence
          ),
          new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
        ]);
      } catch {
        // iOS Private Browsing / embedded WebViews may restrict persistent storage; continue with active auth persistence
      }
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (!cred.user.emailVerified) {
        try {
          await sendVerificationLinkWithRedirect(cred.user);
        } catch {
          // ignore throttled resend
        }
        return;
      }
      const token = await cred.user.getIdToken(true);
      setAuthToken(token);
      const extras = peekPendingSignupExtras(cred.user.email);
      const profile = await getOrCreateUserProfile(cred.user, extras);
      clearPendingSignupExtrasForEmail(cred.user.email);
      if (profile.role === 'admin') {
        await ensureInitialCatalogSeededForAdmin();
      }
      onAuthenticated(profile, token);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Unable to sign in.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cleanName = fullName.trim();
    const cleanEmail = email.trim();
    if (cleanName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (
      password.length < 8 ||
      !/[a-zA-Z]/.test(password) ||
      !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)
    ) {
      setError(
        'Password must be at least 8 characters and include both letters and a number or symbol.'
      );
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter your password.');
      return;
    }
    if (!whatsappLinkOpened) {
      setError(
        'Please open or copy the Public Admin Lecture WhatsApp group link first to join before creating your account.'
      );
      return;
    }
    if (!whatsappJoinedConfirmed) {
      setError(
        'Please confirm that you have joined the Public Admin Lecture WhatsApp group before creating your account.'
      );
      return;
    }
    if (!acceptedRegisterTerms) {
      setError(
        'You must accept the Legal Terms & Conditions, No-Refund Policy, and Developer Liability Disclaimer before registering.'
      );
      return;
    }
    setBusy(true);
    try {
      savePendingSignupExtras(cleanEmail, {
        fullName: cleanName,
        academicLevel,
        whatsappConfirmed: true,
        acceptedLegalTerms: true,
      });
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName });
      await sendVerificationLinkWithRedirect(cred.user);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Unable to create account.'));
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setNotice(
        `A password reset link has been sent to ${email.trim()}. Check your Gmail inbox or Spam folder.`
      );
      setResetRequested(true);
    } catch (err) {
      setError(
        formatFirebaseAuthError(err, 'Password reset request failed.')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh-app pb-safe bg-[#FAF7F3] dark:bg-[#120B08] text-[#2B1810] dark:text-white d-flex flex-column">
      {/* ==================== BOOTSTRAP 5 NAVBAR (PLATFORM-ADAPTIVE CHROME) ==================== */}
      <header
        className={`navbar sticky-top z-30 pt-[calc(0.6rem+env(safe-area-inset-top,0px))] pb-2.5 px-3 px-sm-4 transition-colors duration-200 ${
          isIOS
            ? 'ios-glass-header'
            : isAndroid
              ? 'android-m3-header'
              : 'border-bottom border-[#E6D9CC] dark:border-[#3D281D] bg-[#FFFFFF]/95 dark:bg-[#1C120D]/95 backdrop-blur-md'
        }`}
      >
        <div className="container-xl px-0 d-flex align-items-center justify-content-between gap-2 gap-sm-3 flex-nowrap">
          <div className="d-flex align-items-center gap-1.5 gap-sm-2 min-w-0">
            {canGoBackView && (
              <motion.button
                whileTap={{ scale: 0.94 }}
                type="button"
                onClick={goBackView}
                className={
                  isIOS
                    ? 'btn btn-link text-decoration-none d-inline-flex align-items-center justify-content-center gap-0.5 px-1.5 py-1.5 text-[#5C3A21] dark:text-[#D4A373] shrink-0 min-h-[40px] min-w-[40px]'
                    : isAndroid
                      ? 'btn btn-link text-decoration-none d-inline-flex align-items-center justify-content-center h-10 w-10 rounded-circle p-0 text-[#2B1810] dark:text-white hover:bg-[#F3ECE4] dark:hover:bg-[#261912] shrink-0'
                      : 'btn btn-outline-secondary btn-sm d-inline-flex align-items-center justify-content-center gap-1.5 px-2 px-sm-2.5 py-1.5 border-[#E6D9CC] dark:border-[#3D281D] shrink-0 min-h-[40px] min-w-[40px]'
                }
                aria-label={`Back to ${prevViewLabel}`}
                title={`Back to ${prevViewLabel}`}
              >
                {isIOS ? (
                  <>
                    <ChevronLeft className="h-5 w-5 sm:-ms-1" />
                    <span className="d-none d-sm-inline text-xs fw-semibold">
                      Back
                    </span>
                  </>
                ) : (
                  <>
                    <ArrowLeft className="h-4 w-4 text-[#2B1810] dark:text-white" />
                    {!isAndroid && (
                      <span className="d-none d-sm-inline text-xs fw-semibold text-[#2B1810] dark:text-white">
                        Back
                      </span>
                    )}
                  </>
                )}
              </motion.button>
            )}
            <button
              type="button"
              onClick={() => switchView('landing')}
              className="btn btn-link p-0 text-decoration-none whitespace-nowrap shrink-0 min-h-[40px] d-inline-flex align-items-center"
            >
              <GesLogo size="sm" />
            </button>
          </div>

          <nav className="d-none d-lg-flex align-items-center gap-4 text-sm fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
            <a
              href="#home"
              onClick={() => switchView('landing')}
              className="nav-link-animated text-reset hover:text-[#2B1810] dark:hover:text-white whitespace-nowrap shrink-0 py-1"
            >
              Home
            </a>
            <a
              href="#about"
              onClick={() => switchView('landing')}
              className="nav-link-animated text-reset hover:text-[#2B1810] dark:hover:text-white whitespace-nowrap shrink-0 py-1"
            >
              About
            </a>
            <a
              href="#features"
              onClick={() => switchView('landing')}
              className="nav-link-animated text-reset hover:text-[#2B1810] dark:hover:text-white whitespace-nowrap shrink-0 py-1"
            >
              Features
            </a>
            <a
              href="#faq"
              onClick={() => switchView('landing')}
              className="nav-link-animated text-reset hover:text-[#2B1810] dark:hover:text-white whitespace-nowrap shrink-0 py-1"
            >
              FAQ
            </a>
          </nav>

          <div className="d-flex align-items-center gap-1 gap-sm-2 shrink-0">
            <motion.button
              whileTap={{ scale: 0.92 }}
              type="button"
              onClick={onToggleDark}
              className={`btn d-flex align-items-center justify-content-center p-0 min-h-[40px] min-w-[40px] ${
                isIOS
                  ? 'btn-link text-decoration-none rounded-circle bg-[#F3ECE4] dark:bg-[#261912]'
                  : isAndroid
                    ? 'btn-link text-decoration-none rounded-circle hover:bg-[#F3ECE4] dark:hover:bg-[#261912]'
                    : 'btn-outline-secondary border-[#E6D9CC] dark:border-[#3D281D]'
              }`}
              aria-label="Toggle color theme"
            >
              {darkMode ? (
                <Sun className="h-4 w-4 text-[#D4A373]" />
              ) : (
                <Moon className="h-4 w-4 text-[#5C3A21]" />
              )}
            </motion.button>

            <span className="d-none d-lg-inline-flex shrink-0">
              <PWAInstallButton />
            </span>

            <button
              type="button"
              onClick={() => switchView('login')}
              className="btn btn-outline-secondary d-none d-md-inline-flex px-3 py-1.5 text-xs border-[#E6D9CC] dark:border-[#3D281D] text-[#2B1810] dark:text-white whitespace-nowrap shrink-0 min-h-[40px] align-items-center justify-content-center"
            >
              Login
            </button>

            <button
              type="button"
              onClick={() => switchView('register')}
              className={`btn btn-success px-2.5 px-sm-3.5 py-1.5 text-[11px] sm:text-xs whitespace-nowrap shrink-0 min-h-[40px] align-items-center justify-content-center ${
                canGoBackView ? 'd-none d-sm-inline-flex' : 'd-inline-flex'
              }`}
            >
              Get Started
            </button>

            <motion.button
              whileTap={{ scale: 0.92 }}
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className={`btn d-lg-none d-flex align-items-center justify-content-center p-0 min-h-[40px] min-w-[40px] ${
                isIOS
                  ? 'btn-link text-decoration-none rounded-circle bg-[#F3ECE4] dark:bg-[#261912]'
                  : 'btn-outline-secondary border-[#E6D9CC] dark:border-[#3D281D]'
              }`}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4 text-[#2B1810] dark:text-white" />
              ) : (
                <Menu className="h-4 w-4 text-[#2B1810] dark:text-white" />
              )}
            </motion.button>
          </div>
        </div>

        {/* Mobile & Tablet Navigation Drawer */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.nav
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18 }}
              className="w-100 d-lg-none overflow-hidden border-top border-[#E6D9CC] dark:border-[#3D281D] mt-2.5 pt-2.5"
            >
              <div className="d-flex flex-column gap-1 text-sm fw-semibold text-[#5C3A21] dark:text-[#F5ECE3]">
                <a
                  href="#home"
                  onClick={() => switchView('landing')}
                  className="py-2.5 px-2 rounded-2 text-reset min-h-[44px] d-flex align-items-center hover:bg-[#F3ECE4]/70 dark:hover:bg-[#261912]"
                >
                  Home
                </a>
                <a
                  href="#about"
                  onClick={() => switchView('landing')}
                  className="py-2.5 px-2 rounded-2 text-reset min-h-[44px] d-flex align-items-center hover:bg-[#F3ECE4]/70 dark:hover:bg-[#261912]"
                >
                  About
                </a>
                <a
                  href="#features"
                  onClick={() => switchView('landing')}
                  className="py-2.5 px-2 rounded-2 text-reset min-h-[44px] d-flex align-items-center hover:bg-[#F3ECE4]/70 dark:hover:bg-[#261912]"
                >
                  Features
                </a>
                <a
                  href="#faq"
                  onClick={() => switchView('landing')}
                  className="py-2.5 px-2 rounded-2 text-reset min-h-[44px] d-flex align-items-center hover:bg-[#F3ECE4]/70 dark:hover:bg-[#261912]"
                >
                  FAQ
                </a>
                <div className="d-flex flex-column gap-2 pt-2.5 mt-1 border-top border-[#E6D9CC] dark:border-[#3D281D]">
                  <div className="d-flex gap-2">
                    <button
                      type="button"
                      onClick={() => switchView('login')}
                      className="btn btn-outline-secondary flex-fill py-2 text-xs min-h-[44px] border-[#E6D9CC] dark:border-[#3D281D]"
                    >
                      Login
                    </button>
                    <button
                      type="button"
                      onClick={() => switchView('register')}
                      className="btn btn-success flex-fill py-2 text-xs min-h-[44px]"
                    >
                      Get Started
                    </button>
                  </div>
                  <PWAInstallButton variant="hero" label="Install App" />
                </div>
              </div>
            </motion.nav>
          )}
        </AnimatePresence>
      </header>

      <AnimatePresence mode="wait">
        {/* ==================== 1. LANDING PAGE VIEW ==================== */}
        {view === 'landing' && (
          <motion.main
            key="landing"
            id="home"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="container-xl px-3 px-sm-4 pt-3 pt-sm-4 pt-lg-5 pb-[calc(3rem+env(safe-area-inset-bottom,0px))] flex-grow-1 space-y-10 sm:space-y-12"
          >
            {/* Bootstrap Hero Card */}
            <section className="card overflow-hidden bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D]">
              <div className="row g-0 align-items-stretch">
                <div className="col-lg-6 p-4 p-sm-5 p-xl-5 d-flex flex-column justify-content-center gap-3 gap-sm-4">
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <p className="text-xs fw-bold tracking-wide text-[#5C3A21] dark:text-[#D4A373] mb-2">
                      100 Level – 400 Level · Public Administration Courses &amp; Notes
                    </p>
                    <h1 className="display-5 font-display fw-bold tracking-tight text-[#2B1810] dark:text-white lh-sm text-balance">
                      Public Admin Lecture Platform
                    </h1>
                    <p className="mt-3 text-sm sm:text-base text-[#6F4E37] dark:text-[#E7D8C9] lh-relaxed">
                      Enter your dedicated academic level portal, choose any
                      Public Administration course you want to unlock, pay
                      securely per course via Paystack, and immediately stream
                      audio lectures, watch video lectures, and download lecture
                      notes. Save audio inside the private app vault for
                      anytime study.
                    </p>
                  </motion.div>

                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.26, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
                    className="grid grid-cols-2 sm:flex sm:flex-wrap align-items-center gap-2.5 sm:gap-3 pt-1"
                  >
                    <button
                      type="button"
                      onClick={() => switchView('register')}
                      className="btn btn-success btn-lg px-3 px-sm-4 py-2.5 text-sm whitespace-nowrap min-h-[44px]"
                    >
                      Get Started
                    </button>
                    <button
                      type="button"
                      onClick={() => switchView('login')}
                      className="btn btn-outline-secondary btn-lg px-3 px-sm-4 py-2.5 text-sm text-[#2B1810] dark:text-white border-[#D6C3B0] dark:border-[#3D281D] whitespace-nowrap min-h-[44px]"
                    >
                      Login
                    </button>
                    <div className="col-span-2 sm:col-span-1 sm:w-auto">
                      <PWAInstallButton variant="hero" label="Install App" />
                    </div>
                  </motion.div>
                </div>

                <div className="col-lg-6 position-relative min-h-[240px] sm:min-h-[340px] lg:min-h-[430px] overflow-hidden bg-gradient-to-br from-[#3E2417] to-[#7A4928] dark:from-[#120B08] dark:to-[#3E2417]">
                  <AnimatePresence mode="wait">
                    <motion.img
                      key={darkMode ? 'hero-dark' : 'hero-light'}
                      src={
                        darkMode
                          ? '/src/assets/images/hero_public_admin_dark_1797243872478.jpg'
                          : '/src/assets/images/hero_public_admin_light_1797243872121.jpg'
                      }
                      alt={
                        darkMode
                          ? 'Public Administration student studying lecture notes and video lectures in an evening study lounge'
                          : 'Public Administration students studying lecture notes and listening to audio lectures in a sunlit academic library'
                      }
                      referrerPolicy="no-referrer"
                      initial={{ opacity: 0.4, scale: 1.02 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0.4 }}
                      transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                      className="position-absolute top-0 start-0 w-100 h-100 object-cover transition-transform duration-700 hover:scale-[1.02]"
                    />
                  </AnimatePresence>
                  <div
                    className="position-absolute inset-0 bg-gradient-to-t from-[#2B1810]/35 via-transparent to-transparent dark:from-[#120B08]/75 dark:via-[#2B1810]/25 dark:to-black/20 pointer-events-none"
                    aria-hidden="true"
                  />
                </div>
              </div>

              {/* 4-Column Feature Strip */}
              <div
                id="features"
                className="row g-0 border-top border-[#E6D9CC] dark:border-[#3D281D] bg-[#FAF7F3] dark:bg-[#160E0A]"
              >
              <div className="col-6 col-md-3 p-3 p-sm-4 text-center border-r border-b md:border-b-0 border-[#E6D9CC] dark:border-[#3D281D]">
                <div className="mx-auto mb-2 d-flex h-10 w-10 align-items-center justify-content-center rounded-3 bg-[#FFFFFF] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <Headphones className="h-5 w-5" />
                </div>
                <p className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white">
                  Audio Lectures
                </p>
                <p className="mt-1 text-[11px] sm:text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Stream or save in App Vault
                </p>
              </div>
              <div className="col-6 col-md-3 p-3 p-sm-4 text-center md:border-r border-b md:border-b-0 border-[#E6D9CC] dark:border-[#3D281D]">
                <div className="mx-auto mb-2 d-flex h-10 w-10 align-items-center justify-content-center rounded-3 bg-[#FFFFFF] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <Video className="h-5 w-5" />
                </div>
                <p className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white">
                  Video Lectures
                </p>
                <p className="mt-1 text-[11px] sm:text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Watch topic video sessions
                </p>
              </div>
              <div className="col-6 col-md-3 p-3 p-sm-4 text-center border-r border-[#E6D9CC] dark:border-[#3D281D]">
                <div className="mx-auto mb-2 d-flex h-10 w-10 align-items-center justify-content-center rounded-3 bg-[#FFFFFF] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <FileText className="h-5 w-5" />
                </div>
                <p className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white">
                  Lecture Notes
                </p>
                <p className="mt-1 text-[11px] sm:text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Course notes &amp; study guides
                </p>
              </div>
              <div className="col-6 col-md-3 p-3 p-sm-4 text-center">
                <div className="mx-auto mb-2 d-flex h-10 w-10 align-items-center justify-content-center rounded-3 bg-[#FFFFFF] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                  <TrendingUp className="h-5 w-5" />
                </div>
                <p className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white">
                  Track Progress
                </p>
                <p className="mt-1 text-[11px] sm:text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Resume exact playback position
                </p>
              </div>
            </div>
          </section>

          {/* About: 4 Academic Levels */}
          <section id="about" className="space-y-4">
            <div>
              <h2 className="h4 fw-bold text-[#2B1810] dark:text-white">
                Dedicated Portals for 100 – 400 Level Students
              </h2>
              <p className="mt-1 text-sm text-[#6F4E37] dark:text-[#C9B29F]">
                Each level shows strictly its own Public Administration courses and
                lecture notes. Students choose and pay individually for any course
                they want to unlock.
              </p>
            </div>

            <div className="row g-3 g-md-4">
              {LEVELS.map((lvl, idx) => (
                <motion.div
                  key={lvl}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.24,
                    delay: idx * 0.05,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  className="col-12 col-sm-6 col-lg-3"
                >
                  <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4">
                    <div className="card-body p-0 d-flex flex-column justify-content-between gap-2">
                      <p className="text-xs font-mono-tabular fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                        0{idx + 1} · Dedicated Level Portal
                      </p>
                      <h3 className="h5 font-display fw-bold text-[#2B1810] dark:text-white">
                        {lvl}
                      </h3>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-base">
                        Dedicated {lvl} Public Administration courses · Pay per
                        course for audio, video lectures &amp; lecture notes.
                      </p>
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          </section>

          {/* FAQ Section */}
          <section id="faq" className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5">
            <h2 className="h4 fw-bold text-[#2B1810] dark:text-white mb-4">
              Frequently Asked Questions
            </h2>
            <div className="row g-4">
              <div className="col-md-4">
                <h3 className="text-sm fw-bold text-[#2B1810] dark:text-white mb-2">
                  Where do downloaded audio lectures go?
                </h3>
                <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-relaxed">
                  Audio lectures saved offline stay inside the app&apos;s private
                  IndexedDB vault—never in your phone&apos;s Downloads folder—and
                  play anytime without re-downloading.
                </p>
              </div>
              <div className="col-md-4">
                <h3 className="text-sm fw-bold text-[#2B1810] dark:text-white mb-2">
                  Do I pay before creating an account?
                </h3>
                <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-relaxed">
                  No. Register with your Gmail and academic level for free, then
                  select and pay per course via Paystack.
                </p>
              </div>
              <div className="col-md-4">
                <h3 className="text-sm fw-bold text-[#2B1810] dark:text-white mb-2">
                  What happens when I pay for a course?
                </h3>
                <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-relaxed">
                  Paying for a course automatically unlocks all audio lectures,
                  video lectures, and PDF lecture notes inside that course.
                </p>
              </div>
            </div>
          </section>

          <footer className="d-flex flex-column flex-md-row align-items-start align-items-md-center justify-content-between gap-2.5 gap-md-3 border-top border-[#E6D9CC] dark:border-[#3D281D] pt-4 pb-2 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
            <div className="d-flex align-items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#5C3A21] dark:text-[#D4A373]" />
              <span>Public Admin Lecture Platform · Progressive Web Application</span>
            </div>
            <div className="d-flex flex-column flex-sm-row align-items-start align-items-sm-center gap-1.5 gap-sm-3">
              <button
                type="button"
                onClick={() => setLegalModalTarget('view')}
                className="btn btn-link p-0 min-h-[40px] d-inline-flex align-items-center text-xs fw-semibold text-[#5C3A21] dark:text-[#D4A373] text-start"
              >
                Legal Terms &amp; No-Refund Policy
              </button>
              <span className="text-[#8C6B53] dark:text-[#A68B77]">
                100 Level – 400 Level · Audio · Video · Notes
              </span>
            </div>
          </footer>
          </motion.main>
        )}

      {/* ==================== 2. STUDENT LOGIN PAGE (PANEL 2) ==================== */}
      {view === 'login' && (
        <motion.main
          key="login"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={
            isIOS
              ? { type: 'spring', stiffness: 390, damping: 32 }
              : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
          }
          className="container px-3 px-sm-4 flex-grow-1 d-flex align-items-center justify-content-center py-4 py-sm-5"
        >
          <div className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5">
            <button
              type="button"
              onClick={goBackView}
              className={`btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-semibold mb-3 align-self-start min-h-[36px] ${
                isIOS
                  ? 'text-[#5C3A21] dark:text-[#D4A373]'
                  : 'text-[#6F4E37] dark:text-[#C9B29F]'
              }`}
            >
              {isIOS ? (
                <ChevronLeft className="h-4 w-4 -ms-1" />
              ) : (
                <ArrowLeft className="h-3.5 w-3.5" />
              )}
              Back to {prevViewLabel}
            </button>
            <div className="text-center mb-4 space-y-2">
              <div className="d-flex justify-content-center">
                <GesLogo showTagline />
              </div>
              <h1 className="h4 fw-bold text-[#2B1810] dark:text-white pt-1">
                Welcome Back!
              </h1>
              <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                Login to your account
              </p>
            </div>

            {error && (
              <div className="alert alert-danger py-2.5 px-3 text-xs rounded-3 mb-3">
                {error}
              </div>
            )}
            {notice && (
              <div className="alert alert-success py-2.5 px-3 text-xs rounded-3 mb-3">
                {notice}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-3">
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Gmail Address
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <Mail className="h-4 w-4" />
                  </span>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="student@gmail.com"
                    className="form-control border-start-0"
                  />
                </div>
              </div>

              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Password
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    type={showLoginPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="form-control border-start-0 border-end-0"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-start-0 text-[#8C6B53] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] cursor-pointer"
                    aria-label={
                      showLoginPassword ? 'Hide password' : 'Show password'
                    }
                  >
                    {showLoginPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="d-flex align-items-center justify-content-between text-xs pt-1">
                <label className="form-check-label d-flex align-items-center gap-2 text-[#6F4E37] dark:text-[#C9B29F] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="form-check-input mt-0"
                  />
                  Remember Me
                </label>
                <button
                  type="button"
                  onClick={() => switchView('reset')}
                  className="btn btn-link p-0 text-xs fw-semibold text-[#5C3A21] dark:text-[#D4A373]"
                >
                  Forgot Password?
                </button>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="btn btn-success w-100 py-2.5 text-sm mt-2"
              >
                {busy ? 'Signing in...' : 'Login'}
              </button>
            </form>

            <div className="mt-4 text-center text-xs">
              <p className="text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                New student?{' '}
                <button
                  type="button"
                  onClick={() => switchView('register')}
                  className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
                >
                  Get Started
                </button>
              </p>
            </div>
          </div>
        </motion.main>
      )}

      {/* ==================== 3. STUDENT REGISTRATION PAGE (PANEL 3) ==================== */}
      {view === 'register' && (
        <motion.main
          key="register"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={
            isIOS
              ? { type: 'spring', stiffness: 390, damping: 32 }
              : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
          }
          className="container px-3 px-sm-4 flex-grow-1 d-flex align-items-center justify-content-center py-4 py-sm-5"
        >
          <div className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5">
            <button
              type="button"
              onClick={goBackView}
              className={`btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-semibold mb-3 align-self-start min-h-[36px] ${
                isIOS
                  ? 'text-[#5C3A21] dark:text-[#D4A373]'
                  : 'text-[#6F4E37] dark:text-[#C9B29F]'
              }`}
            >
              {isIOS ? (
                <ChevronLeft className="h-4 w-4 -ms-1" />
              ) : (
                <ArrowLeft className="h-3.5 w-3.5" />
              )}
              Back to {prevViewLabel}
            </button>
            <div className="text-center mb-4 space-y-2">
              <div className="d-flex justify-content-center">
                <GesLogo showTagline />
              </div>
              <h1 className="h4 fw-bold text-[#2B1810] dark:text-white pt-1">
                Create Your Account!
              </h1>
              <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                Join the Public Admin Learning Community
              </p>
            </div>

            {error && (
              <div className="alert alert-danger py-2.5 px-3 text-xs rounded-3 mb-3">
                {error}
              </div>
            )}

            <form onSubmit={handleRegister} className="space-y-3">
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Full Name
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <User className="h-4 w-4" />
                  </span>
                  <input
                    type="text"
                    required
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Miracle John"
                    className="form-control border-start-0"
                  />
                </div>
              </div>

              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Gmail Address
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <Mail className="h-4 w-4" />
                  </span>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="miracle@gmail.com"
                    className="form-control border-start-0"
                  />
                </div>
              </div>

              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Password
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    type={showRegPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min 8 chars (letters + number/symbol)"
                    className="form-control border-start-0 border-end-0"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPassword((prev) => !prev)}
                    className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-start-0 text-[#8C6B53] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] cursor-pointer"
                    aria-label={
                      showRegPassword ? 'Hide password' : 'Show password'
                    }
                  >
                    {showRegPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-[#6F4E37] dark:text-[#C9B29F]">
                  Use at least 8 characters with letters and a number or symbol.
                </p>
              </div>

              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Confirm Password
                </label>
                <div className="input-group">
                  <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                    <CheckCircle2 className="h-4 w-4" />
                  </span>
                  <input
                    type={showRegConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="form-control border-start-0 border-end-0"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegConfirmPassword((prev) => !prev)}
                    className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-[#E6D9CC] dark:border-[#3D281D] border-start-0 text-[#8C6B53] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] cursor-pointer"
                    aria-label={
                      showRegConfirmPassword ? 'Hide password' : 'Show password'
                    }
                  >
                    {showRegConfirmPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Select Academic Level
                </label>
                <select
                  value={academicLevel}
                  onChange={(e) => setAcademicLevel(e.target.value)}
                  className="form-select"
                >
                  {LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>

              {/* Compulsory Ges audio WhatsApp Group Step for New Accounts */}
              <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-3 space-y-2.5">
                <div className="d-flex align-items-center justify-content-between gap-2 text-xs">
                  <span className="fw-bold text-[#2B1810] dark:text-white d-inline-flex align-items-center gap-1.5">
                    <MessageCircle className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                    WhatsApp Updates Group
                  </span>
                  <span className="text-[11px] fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                    {whatsappJoinedConfirmed
                      ? 'Confirmed'
                      : whatsappLinkOpened
                        ? 'Opened'
                        : 'Required'}
                  </span>
                </div>
                <p className="text-[11px] text-[#6F4E37] dark:text-[#E7D8C9] lh-base mb-0">
                  Every new user must join the <strong>Public Admin Lecture</strong>{' '}
                  WhatsApp group for lecture updates and study materials before creating an
                  account.
                </p>
                <div className="d-flex gap-2">
                  <a
                    href={WHATSAPP_GROUP_URL}
                    target="_blank"
                    rel="external noopener noreferrer"
                    onClick={() => {
                      setWhatsappLinkOpened(true);
                      if (error?.toLowerCase().includes('whatsapp')) {
                        setError(null);
                      }
                    }}
                    className="btn btn-success btn-sm flex-grow-1 d-inline-flex align-items-center justify-content-center gap-1.5 py-2 text-xs fw-bold"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Join WhatsApp Group
                  </a>
                  <button
                    type="button"
                    onClick={async () => {
                      setWhatsappLinkOpened(true);
                      if (error?.toLowerCase().includes('whatsapp')) {
                        setError(null);
                      }
                      try {
                        await navigator.clipboard.writeText(WHATSAPP_GROUP_URL);
                        setWhatsappLinkCopied(true);
                        setTimeout(() => setWhatsappLinkCopied(false), 2500);
                      } catch {
                        // ignore clipboard permission fallback
                      }
                    }}
                    className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center justify-content-center gap-1 px-2.5 py-2 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
                    title="Copy WhatsApp group invite link"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {whatsappLinkCopied ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
                <p className="text-[10px] text-[#8C6B53] dark:text-[#C9B29F] lh-base mb-0">
                  If your browser does not open WhatsApp automatically, tap{' '}
                  <strong>Copy Link</strong> and open it directly in WhatsApp
                  or your mobile browser.
                </p>
                <label
                  className={`d-flex align-items-start gap-2 text-[11px] mb-0 ${
                    whatsappLinkOpened
                      ? 'cursor-pointer text-[#2B1810] dark:text-[#F5ECE3]'
                      : 'text-[#8C6B53] dark:text-[#8C6B53]'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!whatsappLinkOpened}
                    checked={whatsappJoinedConfirmed}
                    onChange={(e) => {
                      setWhatsappJoinedConfirmed(e.target.checked);
                      if (e.target.checked && error?.toLowerCase().includes('whatsapp')) {
                        setError(null);
                      }
                    }}
                    className="form-check-input mt-0.5 shrink-0"
                  />
                  <span>
                    {whatsappLinkOpened
                      ? 'I confirm that I have joined the Public Admin Lecture WhatsApp group.'
                      : 'Tap Join WhatsApp Group or Copy Link above first to unlock confirmation.'}
                  </span>
                </label>
              </div>

              {/* Compulsory Legal Terms & Developer Liability Shield */}
              <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-3">
                <label className="d-flex align-items-start gap-2 text-[11px] text-[#2B1810] dark:text-[#F5ECE3] cursor-pointer mb-0">
                  <input
                    type="checkbox"
                    checked={acceptedRegisterTerms}
                    onChange={(e) => {
                      setAcceptedRegisterTerms(e.target.checked);
                      if (e.target.checked && error?.toLowerCase().includes('legal')) {
                        setError(null);
                      }
                    }}
                    className="form-check-input mt-0.5 shrink-0"
                  />
                  <span>
                    I have read and accept the{' '}
                    <button
                      type="button"
                      onClick={() => setLegalModalTarget('register')}
                      className="btn btn-link p-0 text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] align-baseline"
                    >
                      Legal Terms &amp; Conditions, Strict No-Refund Policy, and Developer Liability Protection
                    </button>{' '}
                    before creating my account.
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="btn btn-success w-100 py-2.5 text-sm mt-2"
              >
                {busy ? 'Creating Account...' : 'Register Account'}
              </button>
            </form>

            <p className="mt-4 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => switchView('login')}
                className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
              >
                Login
              </button>
            </p>
          </div>
        </motion.main>
      )}

      {/* ==================== PASSWORD RESET ==================== */}
      {view === 'reset' && (
        <motion.main
          key="reset"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={
            isIOS
              ? { type: 'spring', stiffness: 390, damping: 32 }
              : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
          }
          className="container px-3 px-sm-4 flex-grow-1 d-flex align-items-center justify-content-center py-4 py-sm-5"
        >
          <div className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5">
            <button
              type="button"
              onClick={goBackView}
              className={`btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-semibold mb-3 align-self-start min-h-[36px] ${
                isIOS
                  ? 'text-[#5C3A21] dark:text-[#D4A373]'
                  : 'text-[#6F4E37] dark:text-[#C9B29F]'
              }`}
            >
              {isIOS ? (
                <ChevronLeft className="h-4 w-4 -ms-1" />
              ) : (
                <ArrowLeft className="h-3.5 w-3.5" />
              )}
              Back to {prevViewLabel}
            </button>

            <div className="text-center mb-4">
              <h1 className="h4 fw-bold text-[#2B1810] dark:text-white">
                Reset Password
              </h1>
              <p className="mt-1 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                Enter your registered Gmail address to receive a password reset link.
              </p>
            </div>

            {error && (
              <div className="alert alert-danger py-2.5 px-3 text-xs rounded-3 mb-3">
                {error}
              </div>
            )}
            {notice && (
              <div className="alert alert-success py-2.5 px-3 text-xs rounded-3 mb-3">
                {notice}
              </div>
            )}

            <form onSubmit={handleForgotPassword} className="space-y-3">
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Registered Gmail Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="student@gmail.com"
                  className="form-control"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="btn btn-primary w-100 py-2.5 text-sm mt-2"
              >
                {busy ? 'Sending...' : 'Send Password Reset Email'}
              </button>

              {resetRequested && (
                <button
                  type="button"
                  onClick={() => switchView('login')}
                  className="btn btn-outline-secondary w-100 py-2 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  Back to Login
                </button>
              )}
            </form>
          </div>
        </motion.main>
      )}

      </AnimatePresence>

      <AnimatePresence>
        {legalModalTarget && (
          <LegalTermsModal
            key="auth-legal-terms-modal"
            onClose={() => setLegalModalTarget(null)}
            onAccept={
              legalModalTarget === 'register'
                ? () => {
                    setAcceptedRegisterTerms(true);
                    setLegalModalTarget(null);
                    if (error?.toLowerCase().includes('legal')) {
                      setError(null);
                    }
                  }
                : undefined
            }
          />
        )}
      </AnimatePresence>
    </div>
  );
};
