import { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AdminPortal } from './components/AdminPortal';
import { AuthView } from './components/AuthView';
import { GesLogo } from './components/GesLogo';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAOnboardingTour } from './components/PWAOnboardingTour';
import { StudentPortal } from './components/StudentPortal';
import { useDevicePlatform } from './hooks/useDevicePlatform';
import {
  ApiError,
  apiFetch,
  getAuthToken,
  setAuthToken,
  setFirebaseTokenProvider,
} from './lib/api';
import { auth } from './lib/firebase';
import type { UserProfile } from './types';

async function restoreSessionFromServer(): Promise<UserProfile | null> {
  const delays = [0, 450, 1100];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) {
      await new Promise((r) => setTimeout(r, delays[i]));
    }
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/me');
      return res.user;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return null;
      }
      if (i === delays.length - 1) {
        return null;
      }
    }
  }
  return null;
}

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [initializing, setInitializing] = useState(true);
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

  useEffect(() => {
    setFirebaseTokenProvider(async () => {
      if (auth.currentUser) {
        return await auth.currentUser.getIdToken();
      }
      return null;
    });

    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;
      if (getAuthToken()) {
        setInitializing(false);
        return;
      }

      if (fbUser) {
        try {
          const idToken = await fbUser.getIdToken();
          const res = await apiFetch<{ user: UserProfile }>(
            '/api/auth/firebase-sync',
            {
              method: 'POST',
              body: JSON.stringify({ idToken }),
            }
          );
          if (active) {
            setUser(res.user);
            setInitializing(false);
          }
          return;
        } catch {
          // Fall back to cookie-backed session before signing user out
        }
      }

      // Restore email/password or cookie-backed session after page reload or Paystack redirect
      const restored = await restoreSessionFromServer();
      if (active) {
        setUser(restored);
        setInitializing(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleAuthenticated = (
    authenticatedUser: UserProfile,
    token: string | null
  ) => {
    if (token) {
      setAuthToken(token);
    }
    setUser(authenticatedUser);
  };

  const handleLogout = async () => {
    setAuthToken(null);
    setUser(null);
    try {
      sessionStorage.removeItem('ges_student_nav_state');
      sessionStorage.removeItem('ges_admin_nav_state');
    } catch {
      // ignore storage errors
    }
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore cookie clear errors if offline
    }
    try {
      await signOut(auth);
    } catch {
      // ignore if not signed in via Firebase
    }
  };

  if (initializing) {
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
              onAuthenticated={handleAuthenticated}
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
