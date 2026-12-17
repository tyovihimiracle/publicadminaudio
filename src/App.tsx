import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  applyActionCode,
  checkActionCode,
  onAuthStateChanged,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AuthView } from './components/AuthView';
import { GesLogo } from './components/GesLogo';
import { OfflineIndicator } from './components/OfflineIndicator';

const AdminPortal = lazy(() =>
  import('./components/AdminPortal').then((m) => ({ default: m.AdminPortal }))
);
const StudentPortal = lazy(() =>
  import('./components/StudentPortal').then((m) => ({ default: m.StudentPortal }))
);
const EmailVerificationView = lazy(() =>
  import('./components/EmailVerificationView').then((m) => ({
    default: m.EmailVerificationView,
  }))
);
const PWAOnboardingTour = lazy(() =>
  import('./components/PWAOnboardingTour').then((m) => ({
    default: m.PWAOnboardingTour,
  }))
);
import { useDevicePlatform } from './hooks/useDevicePlatform';
import { setAuthToken, setFirebaseTokenProvider } from './lib/api';
import {
  clearAllPendingSignupExtras,
  clearPendingSignupExtrasForEmail,
  peekPendingSignupExtras,
  sendVerificationLinkWithRedirect,
} from './lib/authVerification';
import { auth } from './lib/firebase';
import {
  ensureInitialCatalogSeededForAdmin,
  getOrCreateUserProfile,
} from './lib/firestoreDb';
import type { UserProfile } from './types';

function hasEmailVerificationUrlParams(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode');
  const oobCode = params.get('oobCode');
  const verified = params.get('verified') === '1';
  return Boolean((mode === 'verifyEmail' && oobCode) || verified);
}

function stripVerificationParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const keys = ['mode', 'oobCode', 'apiKey', 'continueUrl', 'lang', 'verified'];
  let changed = false;
  for (const key of keys) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    const cleanSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`;
    window.history.replaceState({}, document.title, nextUrl);
  }
}

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [actionProcessing, setActionProcessing] = useState(() =>
    hasEmailVerificationUrlParams()
  );
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifiedTransition, setVerifiedTransition] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [verifyNoticeTone, setVerifyNoticeTone] = useState<
    'info' | 'success' | 'error'
  >('info');

  const [authInitialView, setAuthInitialView] = useState<
    'landing' | 'login' | 'register' | 'reset' | undefined
  >(undefined);
  const [authInitialEmail, setAuthInitialEmail] = useState<string | undefined>(
    undefined
  );
  const [authInitialNotice, setAuthInitialNotice] = useState<
    string | null | undefined
  >(undefined);

  const [darkMode, setDarkMode] = useState(false);

  const actionProcessingRef = useRef(hasEmailVerificationUrlParams());
  const redirectingToLoginRef = useRef(false);
  const silentCheckInFlightRef = useRef(false);

  useDevicePlatform();

  useEffect(() => {
    window.__gesAppMounted = true;
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    const iosStatusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (darkMode) {
      root.classList.add('dark');
      root.setAttribute('data-bs-theme', 'dark');
      if (themeMeta) themeMeta.setAttribute('content', '#120B08');
      if (colorSchemeMeta) colorSchemeMeta.setAttribute('content', 'dark');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'black-translucent');
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-bs-theme', 'light');
      if (themeMeta) themeMeta.setAttribute('content', '#4A2C1D');
      if (colorSchemeMeta) colorSchemeMeta.setAttribute('content', 'light');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'default');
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
      const extras = peekPendingSignupExtras(firebaseAccount.email);
      const profile = await getOrCreateUserProfile(firebaseAccount, extras);
      clearPendingSignupExtrasForEmail(firebaseAccount.email);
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

  const completeVerificationAndRedirectToLogin = useCallback(
    async (verifiedEmail?: string | null) => {
      if (redirectingToLoginRef.current) return;
      redirectingToLoginRef.current = true;
      setVerifyNotice(null);
      setVerifiedTransition(true);

      await new Promise((resolve) => window.setTimeout(resolve, 950));

      const cleanEmail = (verifiedEmail || auth.currentUser?.email || '').trim();
      setAuthInitialView('login');
      if (cleanEmail) {
        setAuthInitialEmail(cleanEmail);
      }
      setAuthInitialNotice(
        'Your Gmail address has been verified! Please log in below to open your lectures.'
      );
      setAuthToken(null);
      setUser(null);
      setFbUser(null);
      setProfileError(null);

      try {
        await signOut(auth);
      } catch {
        // ignore sign-out error
      } finally {
        setVerifiedTransition(false);
        redirectingToLoginRef.current = false;
      }
    },
    []
  );

  // Handle incoming Gmail verification link (?mode=verifyEmail&oobCode=... or ?verified=1)
  useEffect(() => {
    if (!actionProcessingRef.current) return;

    let cancelled = false;
    const processIncomingVerificationLink = async () => {
      const params = new URLSearchParams(window.location.search);
      const mode = params.get('mode');
      const oobCode = params.get('oobCode');
      const verifiedFlag = params.get('verified') === '1';

      stripVerificationParamsFromUrl();

      let targetEmail = auth.currentUser?.email || '';
      let targetNotice =
        'Your Gmail address has been verified! Please log in below to open your lectures.';

      try {
        if (mode === 'verifyEmail' && oobCode) {
          try {
            const actionInfo = await checkActionCode(auth, oobCode);
            if (actionInfo.data.email) {
              targetEmail = actionInfo.data.email;
            }
          } catch {
            // continue to applyActionCode
          }

          try {
            await applyActionCode(auth, oobCode);
          } catch {
            if (auth.currentUser) {
              try {
                await auth.currentUser.reload();
              } catch {
                // ignore reload error
              }
            }
            if (!auth.currentUser?.emailVerified) {
              targetNotice =
                'This verification link has expired or was already used. Log in below to access your verified account or request a fresh link.';
            }
          }
        } else if (verifiedFlag && auth.currentUser) {
          try {
            await auth.currentUser.reload();
          } catch {
            // ignore reload error
          }
        }

        try {
          if (auth.currentUser) {
            await signOut(auth);
          }
        } catch {
          // ignore sign-out error
        }
      } finally {
        if (!cancelled) {
          setAuthToken(null);
          setUser(null);
          setFbUser(null);
          setProfileError(null);
          setAuthInitialView('login');
          if (targetEmail) {
            setAuthInitialEmail(targetEmail);
          }
          setAuthInitialNotice(targetNotice);
          actionProcessingRef.current = false;
          setActionProcessing(false);
          setInitializing(false);
        }
      }
    };

    void processIncomingVerificationLink();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setFirebaseTokenProvider(async () => {
      if (auth.currentUser) {
        return await auth.currentUser.getIdToken();
      }
      return null;
    });

    let active = true;
    const isOffline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    const initTimeout = window.setTimeout(
      () => {
        if (active && !actionProcessingRef.current) {
          setInitializing(false);
        }
      },
      isOffline ? 800 : 3000
    );

    const unsubscribe = onAuthStateChanged(auth, async (nextFbUser) => {
      if (!active) return;
      window.clearTimeout(initTimeout);
      if (actionProcessingRef.current || redirectingToLoginRef.current) {
        return;
      }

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

      setAuthInitialView(undefined);
      setAuthInitialNotice(undefined);
      await hydrateVerifiedUser(nextFbUser);
      if (active) {
        setInitializing(false);
      }
    });

    return () => {
      active = false;
      window.clearTimeout(initTimeout);
      unsubscribe();
    };
  }, [hydrateVerifiedUser]);

  // Auto-detect when the user clicks the verification link in another tab/phone
  useEffect(() => {
    if (!fbUser || fbUser.emailVerified || verifiedTransition) return;

    const checkSilently = async () => {
      if (
        !auth.currentUser ||
        silentCheckInFlightRef.current ||
        redirectingToLoginRef.current
      ) {
        return;
      }
      silentCheckInFlightRef.current = true;
      try {
        await auth.currentUser.reload();
        if (auth.currentUser?.emailVerified) {
          await completeVerificationAndRedirectToLogin(auth.currentUser.email);
        }
      } catch {
        // ignore transient network check errors
      } finally {
        silentCheckInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkSilently();
      }
    }, 4000);

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkSilently();
      }
    };

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [fbUser, verifiedTransition, completeVerificationAndRedirectToLogin]);

  const handleLogout = async () => {
    setAuthToken(null);
    setUser(null);
    setFbUser(null);
    setProfileError(null);
    setAuthInitialView('landing');
    setAuthInitialEmail('');
    setAuthInitialNotice(null);
    try {
      sessionStorage.removeItem('ges_student_nav_state');
      sessionStorage.removeItem('ges_admin_nav_state');
    } catch {
      // ignore storage errors
    }
    clearAllPendingSignupExtras();
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out error
    }
  };

  const handleBackToLoginFromVerification = async () => {
    const emailHint = fbUser?.email || '';
    setAuthToken(null);
    setUser(null);
    setFbUser(null);
    setProfileError(null);
    setVerifyNotice(null);
    setAuthInitialView('login');
    if (emailHint) {
      setAuthInitialEmail(emailHint);
    }
    setAuthInitialNotice(null);
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out error
    }
  };

  const handleCheckEmailVerified = async () => {
    if (!auth.currentUser || verifyBusy || verifiedTransition) return;
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      await auth.currentUser.reload();
      if (auth.currentUser.emailVerified) {
        await completeVerificationAndRedirectToLogin(auth.currentUser.email);
      } else {
        setVerifyNoticeTone('info');
        setVerifyNotice(
          'Your Gmail is not verified yet. Please tap the verification link inside the message in your Gmail inbox (check Spam or Promotions too), then try again.'
        );
      }
    } catch (err) {
      setVerifyNoticeTone('error');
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
    if (!auth.currentUser || verifyBusy || verifiedTransition) return;
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      await sendVerificationLinkWithRedirect(auth.currentUser);
      setVerifyNoticeTone('success');
      setVerifyNotice(
        `A fresh verification link has been sent to ${auth.currentUser.email}. Check your inbox, Spam, or Promotions folder.`
      );
    } catch (err) {
      setVerifyNoticeTone('error');
      setVerifyNotice(
        err instanceof Error
          ? err.message
          : 'Please wait a moment before requesting another verification email.'
      );
    } finally {
      setVerifyBusy(false);
    }
  };

  if (initializing || profileLoading || actionProcessing) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="d-flex min-h-dvh-app align-items-center justify-content-center bg-[#FAF7F3] dark:bg-[#120B08] px-4">
          <div className="text-center d-flex flex-column align-items-center gap-3">
            <GesLogo size="md" />
            <div
              className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]"
              role="status"
              aria-label="Loading"
            />
            <p className="text-xs sm:text-sm fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
              {actionProcessing
                ? 'Confirming your Gmail verification link...'
                : 'Preparing your lecture workspace...'}
            </p>
          </div>
        </div>
      </MotionConfig>
    );
  }

  // Unverified email/password gate
  if (fbUser && !fbUser.emailVerified) {
    return (
      <MotionConfig reducedMotion="user">
        <Suspense
          fallback={
            <div className="d-flex min-h-dvh-app align-items-center justify-content-center bg-[#FAF7F3] dark:bg-[#120B08] px-4">
              <div className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]" />
            </div>
          }
        >
          <EmailVerificationView
            email={fbUser.email || ''}
            darkMode={darkMode}
            onToggleDark={() => setDarkMode((d) => !d)}
            busy={verifyBusy}
            verifiedTransition={verifiedTransition}
            notice={verifyNotice}
            noticeTone={verifyNoticeTone}
            onCheckVerified={handleCheckEmailVerified}
            onResendLink={handleResendVerification}
            onUseAnotherAccount={handleBackToLoginFromVerification}
          />
        </Suspense>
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

  const portalFallback = (
    <div className="d-flex min-h-dvh-app align-items-center justify-content-center bg-[#FAF7F3] dark:bg-[#120B08] px-4">
      <div className="text-center d-flex flex-column align-items-center gap-3">
        <GesLogo size="md" />
        <div
          className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]"
          role="status"
          aria-label="Loading portal"
        />
        <p className="text-xs sm:text-sm fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
          Opening your lecture portal...
        </p>
      </div>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <OfflineIndicator />
      <Suspense fallback={null}>
        <PWAOnboardingTour />
      </Suspense>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={activeKey}
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        >
          {!user ? (
            <AuthView
              darkMode={darkMode}
              onToggleDark={() => setDarkMode((d) => !d)}
              initialView={authInitialView}
              initialEmail={authInitialEmail}
              initialNotice={authInitialNotice}
              onAuthenticated={(authenticatedUser, token) => {
                if (token) setAuthToken(token);
                setAuthInitialView(undefined);
                setAuthInitialNotice(undefined);
                setUser(authenticatedUser);
              }}
            />
          ) : user.role === 'admin' ? (
            <Suspense fallback={portalFallback}>
              <AdminPortal
                user={user}
                darkMode={darkMode}
                onToggleDark={() => setDarkMode((d) => !d)}
                onLogout={handleLogout}
              />
            </Suspense>
          ) : (
            <Suspense fallback={portalFallback}>
              <StudentPortal
                initialUser={user}
                darkMode={darkMode}
                onToggleDark={() => setDarkMode((d) => !d)}
                onUserUpdated={setUser}
                onLogout={handleLogout}
              />
            </Suspense>
          )}
        </motion.div>
      </AnimatePresence>
    </MotionConfig>
  );
}
