import { useCallback, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { MailCheck, RefreshCw, LogOut } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AdminPortal } from './components/AdminPortal';
import { AuthView } from './components/AuthView';
import { GesLogo } from './components/GesLogo';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAOnboardingTour } from './components/PWAOnboardingTour';
import { StudentPortal } from './components/StudentPortal';
import { useDevicePlatform } from './hooks/useDevicePlatform';
import { setAuthToken, setFirebaseTokenProvider } from './lib/api';
import { auth } from './lib/firebase';
import {
  ensureInitialCatalogSeededForAdmin,
  getOrCreateUserProfile,
} from './lib/firestoreDb';
import type { UserProfile } from './types';

const PENDING_SIGNUP_KEY = 'ges_pending_signup';

interface PendingSignupExtras {
  fullName?: string;
  academicLevel?: string;
  whatsappConfirmed?: boolean;
  acceptedLegalTerms?: boolean;
}

function consumePendingSignupExtras(): PendingSignupExtras | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_SIGNUP_KEY);
    if (!raw) return undefined;
    sessionStorage.removeItem(PENDING_SIGNUP_KEY);
    return JSON.parse(raw) as PendingSignupExtras;
  } catch {
    return undefined;
  }
}

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  useDevicePlatform();

  useEffect(() => {
    const root = document.documentElement;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (darkMode) {
      root.classList.add('dark');
      root.setAttribute('data-bs-theme', 'dark');
      if (themeMeta) themeMeta.setAttribute('content', '#120B08');
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-bs-theme', 'light');
      if (themeMeta) themeMeta.setAttribute('content', '#4A2C1D');
    }
  }, [darkMode]);

  useEffect(() => {
    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
    const ogImageUrl = `${window.location.origin}/pwa-512x512.png`;

    const canonicalLink = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]'
    );
    if (canonicalLink) {
      canonicalLink.setAttribute('href', canonicalUrl);
    }
    const ogUrlMeta = document.querySelector<HTMLMetaElement>(
      'meta[property="og:url"]'
    );
    if (ogUrlMeta) {
      ogUrlMeta.setAttribute('content', canonicalUrl);
    }
    const ogImageMeta = document.querySelector<HTMLMetaElement>(
      'meta[property="og:image"]'
    );
    if (ogImageMeta) {
      ogImageMeta.setAttribute('content', ogImageUrl);
    }
    const twitterImageMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="twitter:image"]'
    );
    if (twitterImageMeta) {
      twitterImageMeta.setAttribute('content', ogImageUrl);
    }
  }, []);

  const hydrateVerifiedUser = useCallback(async (firebaseAccount: FirebaseUser) => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      const token = await firebaseAccount.getIdToken(true);
      setAuthToken(token);
      const extras = consumePendingSignupExtras();
      const profile = await getOrCreateUserProfile(firebaseAccount, extras);
      if (profile.role === 'admin') {
        await ensureInitialCatalogSeededForAdmin();
      }
      setUser(profile);
    } catch (err) {
      setProfileError(
        err instanceof Error
          ? err.message
          : 'Unable to load your profile from Firestore.'
      );
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    setFirebaseTokenProvider(async () => {
      if (auth.currentUser) {
        return await auth.currentUser.getIdToken();
      }
      return null;
    });

    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (nextFbUser) => {
      if (!active) return;
      setFbUser(nextFbUser);
      setVerifyNotice(null);

      if (!nextFbUser) {
        setAuthToken(null);
        setUser(null);
        setProfileError(null);
        setInitializing(false);
        return;
      }

      if (!nextFbUser.emailVerified) {
        setUser(null);
        setInitializing(false);
        return;
      }

      await hydrateVerifiedUser(nextFbUser);
      if (active) {
        setInitializing(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [hydrateVerifiedUser]);

  const handleLogout = async () => {
    setAuthToken(null);
    setUser(null);
    setFbUser(null);
    setProfileError(null);
    try {
      sessionStorage.removeItem('ges_student_nav_state');
      sessionStorage.removeItem('ges_admin_nav_state');
      sessionStorage.removeItem(PENDING_SIGNUP_KEY);
    } catch {
      // ignore storage errors
    }
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out error
    }
  };

  const handleCheckEmailVerified = async () => {
    if (!auth.currentUser || verifyBusy) return;
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      await auth.currentUser.reload();
      if (auth.currentUser.emailVerified) {
        await auth.currentUser.getIdToken(true);
        setFbUser(auth.currentUser);
        await hydrateVerifiedUser(auth.currentUser);
      } else {
        setVerifyNotice(
          'Your email is not verified yet. Please click the verification link in your Gmail inbox (check Spam/Promotions too), then tap "I Have Verified My Email".'
        );
      }
    } catch (err) {
      setVerifyNotice(
        err instanceof Error
          ? err.message
          : 'Unable to check verification status right now.'
      );
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!auth.currentUser || verifyBusy) return;
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setVerifyNotice(
        `Verification link sent to ${auth.currentUser.email}. Check your inbox and Spam folder.`
      );
    } catch (err) {
      setVerifyNotice(
        err instanceof Error
          ? err.message
          : 'Please wait a moment before requesting another verification email.'
      );
    } finally {
      setVerifyBusy(false);
    }
  };

  if (initializing || profileLoading) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="d-flex min-h-dvh-app align-items-center justify-content-center bg-[#FAF7F3] dark:bg-[#120B08] px-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="text-center d-flex flex-column align-items-center gap-3"
          >
            <GesLogo size="md" />
            <div
              className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]"
              role="status"
              aria-label="Loading"
            />
            <p className="text-xs sm:text-sm fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
              Preparing your lecture workspace...
            </p>
          </motion.div>
        </div>
      </MotionConfig>
    );
  }

  // Unverified email/password gate
  if (fbUser && !fbUser.emailVerified) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="min-h-dvh-app bg-[#FAF7F3] dark:bg-[#120B08] d-flex align-items-center justify-content-center p-4">
          <div className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 text-center space-y-4">
            <div className="mx-auto d-flex h-14 w-14 align-items-center justify-content-center rounded-circle bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
              <MailCheck className="h-7 w-7" />
            </div>
            <div>
              <h1 className="h5 fw-bold text-[#2B1810] dark:text-white">
                Verify Your Email Address
              </h1>
              <p className="mt-2 text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-relaxed">
                We sent a verification link to{' '}
                <strong>{fbUser.email}</strong>. Open the link in your inbox,
                then confirm below to unlock your lecture portal.
              </p>
            </div>

            {verifyNotice && (
              <div className="alert alert-info py-2.5 px-3 text-xs rounded-3 mb-0 text-start">
                {verifyNotice}
              </div>
            )}

            <div className="d-grid gap-2">
              <button
                type="button"
                disabled={verifyBusy}
                onClick={handleCheckEmailVerified}
                className="btn btn-success py-2.5 text-sm fw-semibold d-inline-flex align-items-center justify-content-center gap-2"
              >
                <RefreshCw
                  className={`h-4 w-4 ${verifyBusy ? 'animate-spin' : ''}`}
                />
                I Have Verified My Email
              </button>
              <button
                type="button"
                disabled={verifyBusy}
                onClick={handleResendVerification}
                className="btn btn-outline-secondary py-2 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
              >
                Resend Verification Email
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="btn btn-link py-2 text-xs text-[#6F4E37] dark:text-[#C9B29F] d-inline-flex align-items-center justify-content-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out &amp; Use Another Account
              </button>
            </div>
          </div>
        </div>
      </MotionConfig>
    );
  }

  // Profile load error recovery
  if (fbUser && !user && profileError) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="min-h-dvh-app bg-[#FAF7F3] dark:bg-[#120B08] d-flex align-items-center justify-content-center p-4">
          <div className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 text-center space-y-4">
            <GesLogo size="sm" />
            <h1 className="h5 fw-bold text-[#2B1810] dark:text-white">
              Unable to Load Account Profile
            </h1>
            <p className="text-xs text-red-600 dark:text-red-400 break-words">
              {profileError}
            </p>
            <div className="d-grid gap-2">
              <button
                type="button"
                onClick={() => fbUser && void hydrateVerifiedUser(fbUser)}
                className="btn btn-success py-2 text-sm"
              >
                Retry Connection
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="btn btn-outline-secondary py-2 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      </MotionConfig>
    );
  }

  const activeKey = !user
    ? 'auth'
    : user.role === 'admin'
      ? 'admin'
      : 'student';

  return (
    <MotionConfig reducedMotion="user">
      <OfflineIndicator />
      <PWAOnboardingTour />
      <AnimatePresence mode="wait">
        <motion.div
          key={activeKey}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        >
          {!user ? (
            <AuthView
              darkMode={darkMode}
              onToggleDark={() => setDarkMode((d) => !d)}
              onAuthenticated={(authenticatedUser, token) => {
                if (token) setAuthToken(token);
                setUser(authenticatedUser);
              }}
            />
          ) : user.role === 'admin' ? (
            <AdminPortal
              user={user}
              darkMode={darkMode}
              onToggleDark={() => setDarkMode((d) => !d)}
              onLogout={handleLogout}
            />
          ) : (
            <StudentPortal
              initialUser={user}
              darkMode={darkMode}
              onToggleDark={() => setDarkMode((d) => !d)}
              onUserUpdated={setUser}
              onLogout={handleLogout}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </MotionConfig>
  );
}
