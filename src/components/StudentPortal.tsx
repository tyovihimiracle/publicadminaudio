import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronLeft,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  HardDrive,
  Headphones,
  Home,
  LayoutDashboard,
  Lock,
  LogOut,
  Moon,
  Pause,
  Play,
  Search,
  Settings,
  Smartphone,
  Sun,
  Trash2,
  Trophy,
  TrendingUp,
  User,
  Video,
  X,
} from 'lucide-react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from 'firebase/auth';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { apiFetch } from '../lib/api';
import { auth } from '../lib/firebase';
import {
  getPendingPaymentByReference,
  getStudentDashboardData,
  markAllNotificationsReadInFirestore,
  markNotificationReadInFirestore,
  resolveLectureAudioBlob,
  resolvePdfBlob,
  updateUserProfileInFirestore,
  verifyAndUnlockCourseInFirestore,
} from '../lib/firestoreDb';
import {
  VaultTrackMeta,
  formatBytes,
  formatDuration,
  listVaultLectures,
  removeLectureFromVault,
  saveLectureToVault,
} from '../lib/offlineAudioVault';
import type {
  AcademicLevel,
  CourseBlock,
  LectureItem,
  NotificationItem,
  PdfMaterialItem,
  StudentDashboardPayload,
  UserProfile,
} from '../types';
import { AudioPlayerBar } from './AudioPlayerBar';
import { CheckoutModal } from './CheckoutModal';
import { FloatingAiChatbot } from './FloatingAiChatbot';
import { GesLogo } from './GesLogo';
import { LegalTermsModal } from './LegalTermsModal';
import { PWAInstallButton } from './PWAInstallButton';
import { PdfReaderModal } from './PdfReaderModal';
import { StudentAiTutorPanel } from './StudentAiTutorPanel';
import { VideoPlayerModal } from './VideoPlayerModal';

interface StudentPortalProps {
  initialUser: UserProfile;
  darkMode: boolean;
  onToggleDark: () => void;
  onUserUpdated: (user: UserProfile) => void;
  onLogout: () => void;
}

const LEVELS = ['100 Level', '200 Level', '300 Level', '400 Level'] as const;

type StudentTab =
  | 'dashboard'
  | 'courses'
  | 'ai-tutor'
  | 'vault'
  | 'payments'
  | 'progress'
  | 'notifications'
  | 'account';

type StudentCourseView = 'courses' | 'lectures';

interface StudentRouteState {
  tab: StudentTab;
  courseView: StudentCourseView;
  selectedCourseId: number | null;
}

export const StudentPortal: React.FC<StudentPortalProps> = ({
  initialUser,
  darkMode,
  onToggleDark,
  onUserUpdated,
  onLogout,
}) => {
  const {
    platform,
    detectedPlatform,
    preference,
    isIOS,
    isAndroid,
    isStandalone,
    setPreference,
  } = useDevicePlatform();
  const { storagePersisted, requestPersistentVault } = usePWAInstall();

  const [initialNav] = useState<{
    tab: StudentTab;
    courseView: StudentCourseView;
    selectedCourseId: number | null;
    selectedLevel?: string;
  }>(() => {
    try {
      const raw = sessionStorage.getItem('ges_student_nav_state');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const validTabs: StudentTab[] = [
          'dashboard',
          'courses',
          'ai-tutor',
          'vault',
          'payments',
          'progress',
          'notifications',
          'account',
        ];
        const tab = validTabs.includes(parsed.tab as StudentTab)
          ? (parsed.tab as StudentTab)
          : 'dashboard';
        const courseView: StudentCourseView =
          parsed.courseView === 'lectures' ? 'lectures' : 'courses';
        const selectedCourseId =
          typeof parsed.selectedCourseId === 'number' && parsed.selectedCourseId > 0
            ? parsed.selectedCourseId
            : null;
        const selectedLevel =
          typeof parsed.selectedLevel === 'string' && parsed.selectedLevel
            ? parsed.selectedLevel
            : undefined;
        return {
          tab,
          courseView,
          selectedCourseId,
          selectedLevel,
        };
      }
    } catch {
      // ignore storage errors
    }
    return {
      tab: 'dashboard',
      courseView: 'courses',
      selectedCourseId: null,
    };
  });

  const [tab, setTab] = useState<StudentTab>(initialNav.tab);
  const [courseView, setCourseView] = useState<StudentCourseView>(
    initialNav.courseView
  );
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(
    initialNav.selectedCourseId
  );
  const [navHistory, setNavHistory] = useState<StudentRouteState[]>([]);
  const [dashboard, setDashboard] = useState<StudentDashboardPayload | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedLevel, setSelectedLevel] = useState<string | undefined>(
    initialNav.selectedLevel
  );
  const [courseSearchInput, setCourseSearchInput] = useState('');
  const [courseSearch, setCourseSearch] = useState('');
  const [semesterFilter, setSemesterFilter] = useState<'all' | 1 | 2>('all');
  const [trackSearch, setTrackSearch] = useState('');

  const [activeLecture, setActiveLecture] = useState<LectureItem | null>(null);
  const [activeVideoLecture, setActiveVideoLecture] =
    useState<LectureItem | null>(null);
  const [activePlaylist, setActivePlaylist] = useState<LectureItem[]>([]);
  const [activePdf, setActivePdf] = useState<PdfMaterialItem | null>(null);
  const [checkoutCourse, setCheckoutCourse] = useState<CourseBlock | null>(
    null
  );
  const [dismissedPromoId, setDismissedPromoId] = useState<number | null>(null);

  const [vaultTracks, setVaultTracks] = useState<VaultTrackMeta[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<
    Record<number, number>
  >({});
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [pdfDownloadingId, setPdfDownloadingId] = useState<number | null>(null);

  const [onboardingName, setOnboardingName] = useState(initialUser.fullName);
  const [onboardingLevel, setOnboardingLevel] =
    useState<AcademicLevel>('100 Level');
  const [profileName, setProfileName] = useState(initialUser.fullName);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);

  const [paymentVerifyBanner, setPaymentVerifyBanner] = useState<
    'verifying' | 'verified' | null
  >(null);
  const [floatingChatOpen, setFloatingChatOpen] = useState(false);
  const [showLegalTerms, setShowLegalTerms] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);

  const refreshVault = useCallback(async () => {
    try {
      const tracks = await listVaultLectures();
      setVaultTracks(tracks);
    } catch {
      // ignore
    }
  }, []);

  const loadDashboard = useCallback(
    async (_sessId?: number, lvl?: string) => {
      setLoading(true);
      setError(null);
      try {
        const data = await getStudentDashboardData(initialUser, lvl);
        setDashboard(data);
        onUserUpdated(data.user);
        setProfileName(data.user.fullName);
        setSelectedLevel(data.selectedLevel);

        const courses = data.courses || [];
        setSelectedCourseId((prev) => {
          if (prev && courses.some((c) => c.id === prev)) return prev;
          return courses[0]?.id ?? null;
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load dashboard right now. Offline Vault remains available.'
        );
      } finally {
        setLoading(false);
      }
    },
    [initialUser, onUserUpdated]
  );

  useEffect(() => {
    void loadDashboard(undefined, selectedLevel);
    void refreshVault();
  }, [selectedLevel]);

  useEffect(() => {
    try {
      const persistedCourseView: StudentCourseView =
        courseView === 'lectures' ? 'lectures' : 'courses';
      sessionStorage.setItem(
        'ges_student_nav_state',
        JSON.stringify({
          tab,
          courseView: persistedCourseView,
          selectedCourseId,
          selectedLevel,
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [tab, courseView, selectedCourseId, selectedLevel]);

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const callbackRef =
      searchParams.get('reference')?.trim() ||
      searchParams.get('trxref')?.trim() ||
      '';
    if (!/^(GES|PAD)-\d+-[A-F0-9]{6}$/.test(callbackRef)) {
      return;
    }

    let cancelled = false;
    setPaymentVerifyBanner('verifying');
    void (async () => {
      try {
        const pending = await getPendingPaymentByReference(
          callbackRef,
          initialUser.uid
        );
        await apiFetch('/api/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            reference: callbackRef,
            expectedAmountNgn: pending?.amountNgn,
          }),
        });
        await verifyAndUnlockCourseInFirestore(initialUser, callbackRef);
        if (!cancelled) {
          setPaymentVerifyBanner('verified');
          await loadDashboard();
        }
      } catch (err) {
        if (!cancelled) {
          setPaymentVerifyBanner(null);
          setError(
            err instanceof Error
              ? err.message
              : 'Paystack payment verification failed.'
          );
        }
      } finally {
        searchParams.delete('reference');
        searchParams.delete('trxref');
        const nextQuery = searchParams.toString();
        const cleanUrl = `${window.location.pathname}${
          nextQuery ? `?${nextQuery}` : ''
        }${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const courses = dashboard?.courses || [];

  const activeCourse = useMemo(() => {
    if (courses.length === 0) return null;
    if (selectedCourseId) {
      const match = courses.find((c) => c.id === selectedCourseId);
      if (match) return match;
    }
    return courses[0];
  }, [courses, selectedCourseId]);

  const filteredCourses = useMemo(() => {
    const q = courseSearch.trim().toLowerCase();
    const compactQuery = q.replace(/\s+/g, '');
    return courses.filter((c) => {
      if (semesterFilter !== 'all' && c.semesterNumber !== semesterFilter) {
        return false;
      }
      if (!q) return true;
      const code = c.courseCode.toLowerCase();
      const title = c.title.toLowerCase();
      const desc = c.description.toLowerCase();
      return (
        code.includes(q) ||
        code.replace(/\s+/g, '').includes(compactQuery) ||
        title.includes(q) ||
        desc.includes(q)
      );
    });
  }, [courses, courseSearch, semesterFilter]);

  const handleCourseSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCourseSearch(courseSearchInput.trim());
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleClearCourseSearch = () => {
    setCourseSearchInput('');
    setCourseSearch('');
  };

  const vaultIds = useMemo(
    () => new Set(vaultTracks.map((t) => t.lectureId)),
    [vaultTracks]
  );

  const totalVaultBytes = useMemo(
    () => vaultTracks.reduce((sum, t) => sum + (t.sizeBytes || 0), 0),
    [vaultTracks]
  );

  const unreadPromotionNotif = useMemo(() => {
    if (!dashboard) return null;
    return (
      dashboard.notifications.find(
        (n) =>
          !n.isRead &&
          n.id !== dismissedPromoId &&
          (n.type === 'promotion' || n.type === 'graduation')
      ) || null
    );
  }, [dashboard, dismissedPromoId]);

  const unreadCount = useMemo(
    () => dashboard?.notifications.filter((n) => !n.isRead).length || 0,
    [dashboard]
  );

  const allLecturesInLevel = useMemo(
    () => courses.flatMap((c) => c.lectures),
    [courses]
  );

  const progressStats = useMemo(() => {
    const total = allLecturesInLevel.length;
    let completed = 0;
    let inProgress = 0;
    let notStarted = 0;
    for (const l of allLecturesInLevel) {
      const st = l.progress?.status || 'not_started';
      if (st === 'completed') completed++;
      else if (st === 'in_progress') inProgress++;
      else notStarted++;
    }
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    const paidCourses = courses.filter((c) => c.isPaid).length;
    return {
      total,
      completed,
      inProgress,
      notStarted,
      pct,
      paidCourses,
      totalCourses: courses.length,
    };
  }, [allLecturesInLevel, courses]);

  const totalPaymentsNgn = useMemo(
    () =>
      (dashboard?.payments || [])
        .filter((p) => p.status === 'verified')
        .reduce((sum, p) => sum + p.amountNgn, 0),
    [dashboard]
  );

  const handleSaveToAppVault = async (lecture: LectureItem) => {
    setVaultError(null);
    if (lecture.audioMissing && !vaultIds.has(lecture.id)) {
      setVaultError(
        'Audio file missing from persistent storage. Please ask your administrator to re-upload this lecture audio.'
      );
      return;
    }
    setDownloadProgress((prev) => ({ ...prev, [lecture.id]: 1 }));
    try {
      const { blob, mimeType } = await resolveLectureAudioBlob(lecture, (pct) => {
        setDownloadProgress((prev) => ({ ...prev, [lecture.id]: pct }));
      });

      await saveLectureToVault({
        lectureId: lecture.id,
        sessionId: lecture.sessionId,
        courseId: lecture.courseId ?? activeCourse?.id ?? null,
        academicLevel: lecture.academicLevel,
        semesterNumber: lecture.semesterNumber,
        topicOrder: lecture.topicOrder,
        courseCode: lecture.courseCode,
        courseTitle: lecture.courseTitle || activeCourse?.title || '',
        topicTitle: lecture.topicTitle,
        description: lecture.description,
        durationSeconds: lecture.durationSeconds,
        mimeType: mimeType || lecture.audioMimeType,
        sizeBytes: blob.size,
        downloadedAt: new Date().toISOString(),
        blob,
      });

      await refreshVault();
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Unable to save lecture offline.'
      );
    } finally {
      setDownloadProgress((prev) => {
        const next = { ...prev };
        delete next[lecture.id];
        return next;
      });
    }
  };

  const handleDirectPdfDownload = async (pdf: PdfMaterialItem) => {
    setPdfDownloadingId(pdf.id);
    try {
      const { blob } = await resolvePdfBlob(pdf);
      const url = URL.createObjectURL(
        new Blob([blob], { type: 'application/pdf' })
      );
      const link = document.createElement('a');
      link.href = url;
      const safeName = pdf.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
      link.download = `${safeName}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Unable to download PDF.'
      );
    } finally {
      setPdfDownloadingId(null);
    }
  };

  const handleRemoveFromVault = async (lectureId: number) => {
    await removeLectureFromVault(lectureId);
    await refreshVault();
  };

  const handlePlayOfflineTrack = (meta: VaultTrackMeta) => {
    const item: LectureItem = {
      id: meta.lectureId,
      sessionId: meta.sessionId,
      courseId: meta.courseId ?? null,
      academicLevel: meta.academicLevel,
      semesterNumber: meta.semesterNumber,
      topicOrder: meta.topicOrder,
      courseCode: meta.courseCode,
      courseTitle: meta.courseTitle,
      topicTitle: meta.topicTitle,
      description: meta.description,
      durationSeconds: meta.durationSeconds,
      audioMimeType: meta.mimeType,
      audioSizeBytes: meta.sizeBytes,
      allowOfflineDownload: true,
      locked: false,
      progress: null,
    };
    const playlist = vaultTracks.map((m) => ({
      id: m.lectureId,
      sessionId: m.sessionId,
      courseId: m.courseId ?? null,
      academicLevel: m.academicLevel,
      semesterNumber: m.semesterNumber,
      topicOrder: m.topicOrder,
      courseCode: m.courseCode,
      courseTitle: m.courseTitle,
      topicTitle: m.topicTitle,
      description: m.description,
      durationSeconds: m.durationSeconds,
      audioMimeType: m.mimeType,
      audioSizeBytes: m.sizeBytes,
      allowOfflineDownload: true,
      locked: false,
      progress: null,
    }));
    setActivePlaylist(playlist);
    setActiveLecture(item);
  };

  const handleProgressUpdated = (
    lectureId: number,
    positionSeconds: number,
    status: 'not_started' | 'in_progress' | 'completed'
  ) => {
    setDashboard((prev) => {
      if (!prev) return prev;
      const updateLectures = (list: LectureItem[]) =>
        list.map((lec) =>
          lec.id === lectureId
            ? {
                ...lec,
                progress: {
                  positionSeconds,
                  status,
                  updatedAt: new Date().toISOString(),
                },
              }
            : lec
        );

      return {
        ...prev,
        courses: (prev.courses || []).map((course) => ({
          ...course,
          lectures: updateLectures(course.lectures),
        })),
      };
    });
  };

  const handlePromotionCta = async (notif: NotificationItem) => {
    try {
      await markNotificationReadInFirestore(notif.id);
    } catch {
      // ignore
    }
    const currentRawLevel =
      dashboard?.user?.academicLevel || initialUser.academicLevel;
    const lockedOwnLevel =
      currentRawLevel === 'Graduated' ? '400 Level' : currentRawLevel;
    setSelectedLevel(lockedOwnLevel);
    navigateTo('courses', 'courses');
    void loadDashboard(undefined, lockedOwnLevel);
  };

  const handleOnboardingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const updated = await updateUserProfileInFirestore(initialUser.uid, {
        fullName: onboardingName,
        academicLevel: onboardingLevel,
        needsOnboarding: false,
      });
      onUserUpdated(updated);
      setSelectedLevel(updated.academicLevel);
      await loadDashboard(undefined, updated.academicLevel);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save academic level.'
      );
    }
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountMessage(null);
    try {
      const updated = await updateUserProfileInFirestore(user.uid, {
        fullName: profileName,
      });
      onUserUpdated(updated);
      setAccountMessage('Profile updated successfully.');
    } catch (err) {
      setAccountMessage(
        err instanceof Error ? err.message : 'Unable to update profile.'
      );
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountMessage(null);
    try {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.email) {
        setAccountMessage('Please sign in again to change your password.');
        return;
      }
      const hasPasswordProvider = fbUser.providerData.some(
        (p) => p.providerId === 'password'
      );
      if (!hasPasswordProvider) {
        setAccountMessage(
          'This account does not have an email/password credential attached.'
        );
        return;
      }
      if (newPassword.length < 8) {
        setAccountMessage('New password must be at least 8 characters.');
        return;
      }
      const credential = EmailAuthProvider.credential(
        fbUser.email,
        currentPassword
      );
      await reauthenticateWithCredential(fbUser, credential);
      await updatePassword(fbUser, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setAccountMessage('Password updated successfully.');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setAccountMessage('Current password is incorrect.');
      } else if (code === 'auth/requires-recent-login') {
        setAccountMessage(
          'Please sign out and sign back in before changing your password.'
        );
      } else {
        setAccountMessage(
          err instanceof Error ? err.message : 'Unable to update password.'
        );
      }
    }
  };

  const user = dashboard?.user || initialUser;
  const firstName = user.fullName.split(' ')[0] || user.fullName;

  const filteredLectures = useMemo(() => {
    if (!activeCourse) return [];
    const q = trackSearch.trim().toLowerCase();
    if (!q) return activeCourse.lectures;
    return activeCourse.lectures.filter(
      (l) =>
        l.topicTitle.toLowerCase().includes(q) ||
        l.courseCode.toLowerCase().includes(q) ||
        l.description.toLowerCase().includes(q)
    );
  }, [activeCourse, trackSearch]);

  const isLecturePlayable = useCallback(
    (l: LectureItem) => {
      const canAudio =
        l.hasAudio !== false && (!l.audioMissing || vaultIds.has(l.id));
      const canVideo = Boolean(l.hasVideo) && !l.videoMissing;
      return canAudio || canVideo;
    },
    [vaultIds]
  );

  const featuredLecture = useMemo(() => {
    if (!activeCourse) return null;
    if (
      activeLecture &&
      activeCourse.lectures.some((l) => l.id === activeLecture.id)
    ) {
      return activeLecture;
    }
    const playable = activeCourse.lectures.filter((l) => isLecturePlayable(l));
    const pool = playable.length > 0 ? playable : activeCourse.lectures;
    return (
      pool.find((l) => l.progress?.status === 'in_progress') ||
      pool[0] ||
      null
    );
  }, [activeCourse, activeLecture, isLecturePlayable]);

  const featuredIndex = useMemo(() => {
    if (!activeCourse || !featuredLecture) return -1;
    return activeCourse.lectures.findIndex((l) => l.id === featuredLecture.id);
  }, [activeCourse, featuredLecture]);

  const playableCourseLectures = useMemo(() => {
    if (!activeCourse) return [];
    return activeCourse.lectures.filter(
      (l) =>
        !l.locked &&
        l.hasAudio !== false &&
        (!l.audioMissing || vaultIds.has(l.id))
    );
  }, [activeCourse, vaultIds]);

  const prevPlayableLecture = useMemo(() => {
    if (!activeCourse || featuredIndex <= 0) return null;
    for (let i = featuredIndex - 1; i >= 0; i--) {
      const candidate = activeCourse.lectures[i];
      if (
        !candidate.locked &&
        candidate.hasAudio !== false &&
        (!candidate.audioMissing || vaultIds.has(candidate.id))
      ) {
        return candidate;
      }
    }
    return null;
  }, [activeCourse, featuredIndex, vaultIds]);

  const nextPlayableLecture = useMemo(() => {
    if (!activeCourse || featuredIndex < 0) return null;
    for (let i = featuredIndex + 1; i < activeCourse.lectures.length; i++) {
      const candidate = activeCourse.lectures[i];
      if (
        !candidate.locked &&
        candidate.hasAudio !== false &&
        (!candidate.audioMissing || vaultIds.has(candidate.id))
      ) {
        return candidate;
      }
    }
    return null;
  }, [activeCourse, featuredIndex, vaultIds]);

  const navigateTo = useCallback(
    (
      nextTab: StudentTab,
      nextCourseView: StudentCourseView = 'courses',
      nextCourseId: number | null = selectedCourseId
    ) => {
      if (
        nextTab === tab &&
        nextCourseView === courseView &&
        nextCourseId === selectedCourseId
      ) {
        return;
      }
      setNavHistory((prev) => [
        ...prev.slice(-29),
        { tab, courseView, selectedCourseId },
      ]);
      setTab(nextTab);
      setCourseView(nextCourseView);
      setSelectedCourseId(nextCourseId);
      if (nextTab === 'vault') {
        void refreshVault();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [tab, courseView, selectedCourseId, refreshVault]
  );

  const goBack = useCallback(() => {
    setNavHistory((prev) => {
      if (prev.length === 0) {
        if (courseView === 'lectures') {
          setCourseView('courses');
        } else if (tab !== 'dashboard') {
          setTab('dashboard');
          setCourseView('courses');
        }
        return prev;
      }
      const target = prev[prev.length - 1];
      setTab(target.tab);
      setCourseView(target.courseView);
      setSelectedCourseId(target.selectedCourseId);
      if (target.tab === 'vault') {
        void refreshVault();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return prev.slice(0, -1);
    });
  }, [tab, courseView, refreshVault]);

  const getStudentRouteLabel = (route: StudentRouteState) => {
    switch (route.tab) {
      case 'dashboard':
        return 'Dashboard';
      case 'courses':
        if (route.courseView === 'lectures') {
          const matched = courses.find((c) => c.id === route.selectedCourseId);
          return matched ? matched.courseCode : 'Course Materials';
        }
        return `${dashboard?.selectedLevel || 'Level'} Courses`;
      case 'ai-tutor':
        return 'AI Tutor';
      case 'vault':
        return 'Offline Vault';
      case 'payments':
        return 'Payments';
      case 'progress':
        return 'Progress';
      case 'notifications':
        return 'Notifications';
      case 'account':
        return 'Settings';
    }
  };

  const prevRoute =
    navHistory.length > 0 ? navHistory[navHistory.length - 1] : null;
  const canGoBack =
    navHistory.length > 0 || tab !== 'dashboard' || courseView !== 'courses';
  const prevRouteLabel = prevRoute
    ? getStudentRouteLabel(prevRoute)
    : courseView === 'lectures'
      ? 'Courses'
      : 'Dashboard';

  const currentMobileTitle =
    tab === 'dashboard'
      ? `Welcome, ${firstName}`
      : tab === 'courses'
        ? courseView === 'lectures'
          ? activeCourse?.courseCode || 'Course'
          : `${dashboard?.selectedLevel || user.academicLevel} Courses`
        : tab === 'ai-tutor'
          ? 'AI Tutor'
          : tab === 'vault'
            ? 'Offline Vault'
            : tab === 'payments'
              ? 'Payments'
              : tab === 'progress'
                ? 'Progress'
                : tab === 'notifications'
                  ? 'Notifications'
                  : 'Settings';

  const openCourseDetail = (course: CourseBlock) => {
    setTrackSearch('');
    navigateTo('courses', 'lectures', course.id);
  };

  const sidebarItems: {
    id: StudentTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: <LayoutDashboard className="h-4 w-4" />,
    },
    {
      id: 'courses',
      label: 'My Courses',
      icon: <BookOpen className="h-4 w-4" />,
      badge: courses.length > 0 ? courses.length : undefined,
    },
    {
      id: 'ai-tutor',
      label: 'AI Tutor',
      icon: <Bot className="h-4 w-4" />,
    },
    {
      id: 'vault',
      label: 'Offline Vault',
      icon: <HardDrive className="h-4 w-4" />,
      badge: vaultTracks.length > 0 ? vaultTracks.length : undefined,
    },
    {
      id: 'payments',
      label: 'Payments',
      icon: <CreditCard className="h-4 w-4" />,
    },
    {
      id: 'progress',
      label: 'Progress',
      icon: <TrendingUp className="h-4 w-4" />,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: <Bell className="h-4 w-4" />,
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    {
      id: 'account',
      label: 'Settings',
      icon: <Settings className="h-4 w-4" />,
    },
  ];

  const mainScrollClearanceClass = activeLecture
    ? 'portal-main-student-player'
    : 'portal-main-student';

  return (
    <div className="min-h-dvh-app d-flex flex-column flex-md-row bg-[#FAF7F3] dark:bg-[#120B08] text-[#2B1810] dark:text-[#FFFFFF]">
      {/* ==================== DESKTOP/TABLET STICKY ROASTED COFFEE SIDEBAR ==================== */}
      <aside className="d-none d-md-flex flex-column w-56 lg:w-64 shrink-0 bg-[#3E2417] dark:bg-[#120B08] border-end border-[#543321] dark:border-[#3D281D] text-white p-3.5 p-lg-4 justify-between md:sticky md:top-0 md:h-dvh">
        <div className="space-y-6">
          <div className="d-flex align-items-center justify-content-between gap-2">
            <GesLogo variant="inverse" showTagline size="sm" />
          </div>
          <p className="text-[11px] fw-semibold text-[#D4A373] mb-0">
            {user.academicLevel}
          </p>

          <nav className="space-y-1">
            {sidebarItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id, 'courses')}
                  className={`w-100 d-flex align-items-center justify-content-between px-3 py-2.5 rounded-3 text-sm fw-semibold border-0 transition-all cursor-pointer ${
                    active
                      ? 'bg-[#7A4928] text-white shadow-sm'
                      : 'bg-transparent text-[#F5ECE3]/85 hover:text-white hover:bg-[#543321]/70 dark:hover:bg-[#261912]'
                  }`}
                >
                  <span className="d-flex align-items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge !== undefined && (
                    <span className="font-mono-tabular text-[11px] fw-bold text-[#D4A373]">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2.5 pt-4 border-top border-[#543321] dark:border-[#3D281D]">
          <PWAInstallButton
            variant="hero"
            label={isStandalone ? 'App Installed' : 'Install App'}
          />
          <button
            type="button"
            onClick={onToggleDark}
            className="w-100 d-flex align-items-center justify-content-between px-3 py-2 rounded-3 bg-[#543321]/60 dark:bg-[#1C120D] border-0 text-xs fw-semibold text-[#F5ECE3] hover:text-white cursor-pointer"
          >
            <span className="d-flex align-items-center gap-2">
              {darkMode ? (
                <Sun className="h-4 w-4 text-[#D4A373]" />
              ) : (
                <Moon className="h-4 w-4 text-[#E6D9CC]" />
              )}
              {darkMode ? 'Light Mode' : 'Dark Mode'}
            </span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="w-100 d-flex align-items-center gap-2 px-3 py-2 rounded-3 bg-transparent border-0 text-xs fw-semibold text-[#E6D9CC] hover:text-red-300 cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            Log Out
          </button>
        </div>
      </aside>

      {/* ==================== MAIN CONTENT AREA ==================== */}
      <div className="flex-grow-1 min-w-0 d-flex flex-column">
        {/* Platform-Native Top Header */}
        <header
          className={`d-md-none sticky top-0 z-20 px-3 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] pb-2.5 d-flex align-items-center justify-content-between gap-2 ${
            isIOS ? 'ios-glass-header' : 'android-m3-header'
          }`}
        >
          <div className="d-flex align-items-center gap-2 min-w-0 flex-grow-1">
            {canGoBack ? (
              <button
                type="button"
                onClick={goBack}
                className="btn btn-link p-1.5 min-h-[40px] min-w-[40px] d-inline-flex align-items-center justify-content-center gap-0.5 text-decoration-none text-[#5C3A21] dark:text-[#D4A373] shrink-0"
                aria-label={`Back to ${prevRouteLabel}`}
              >
                {isIOS ? (
                  <ChevronLeft className="h-5 w-5" />
                ) : (
                  <ArrowLeft className="h-5 w-5" />
                )}
                {isIOS && (
                  <span className="text-xs fw-semibold truncate max-w-[72px]">
                    {prevRouteLabel}
                  </span>
                )}
              </button>
            ) : (
              <span className="d-inline-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] text-[#5C3A21] dark:text-[#D4A373]">
                <GraduationCap className="h-5 w-5" />
              </span>
            )}

            <div className="min-w-0 flex-grow-1">
              <p className="text-sm fw-bold text-[#2B1810] dark:text-white truncate mb-0">
                {currentMobileTitle}
              </p>
              <p className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate mb-0">
                {dashboard?.selectedLevel || user.academicLevel} ·{' '}
                {dashboard?.selectedSession.name || '2026/2027'}
              </p>
            </div>
          </div>

          <div className="d-flex align-items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('notifications')}
              className="btn btn-link p-0 min-h-[40px] min-w-[40px] d-flex align-items-center justify-content-center position-relative text-[#6F4E37] dark:text-[#F5ECE3]"
              aria-label="Notifications"
            >
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="position-absolute top-2 end-2 h-2 w-2 rounded-circle bg-[#8B5A2B] dark:bg-[#D4A373]" />
              )}
            </button>
            <span className="d-none d-sm-inline-flex shrink-0">
              <PWAInstallButton
                variant="header"
                label={isStandalone ? 'App' : 'Install'}
              />
            </span>
            <button
              type="button"
              onClick={onToggleDark}
              className="btn btn-outline-secondary btn-sm p-0 min-h-[40px] min-w-[40px] d-flex align-items-center justify-content-center border-[#E6D9CC] dark:border-[#3D281D]"
              aria-label="Toggle theme"
            >
              {darkMode ? (
                <Sun className="h-4 w-4 text-[#D4A373]" />
              ) : (
                <Moon className="h-4 w-4 text-[#5C3A21]" />
              )}
            </button>
          </div>
        </header>

        {/* Desktop Back Bar */}
        <AnimatePresence>
          {canGoBack && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.16 }}
              className="d-none d-md-flex align-items-center justify-content-between gap-3 px-4 px-xl-5 py-2.5 bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D]"
            >
              <button
                type="button"
                onClick={goBack}
                className="btn btn-link p-0 d-inline-flex align-items-center gap-1.5 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373] text-decoration-none"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to {prevRouteLabel}
              </button>
              <span className="text-xs text-[#6F4E37] dark:text-[#C9B29F] truncate">
                {currentMobileTitle}
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        <main
          className={`container-fluid px-3 px-sm-4 px-xl-5 pt-4 flex-grow-1 max-w-6xl mx-auto ${mainScrollClearanceClass}`}
        >
          {paymentVerifyBanner && (
            <div className="alert bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] text-[#2B1810] dark:text-[#F5ECE3] d-flex align-items-center justify-content-between gap-3 mb-4 py-2.5 px-3 text-xs rounded-3">
              <div className="d-flex align-items-center gap-2">
                {paymentVerifyBanner === 'verifying' ? (
                  <span className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373] shrink-0" />
                )}
                <span className="fw-semibold">
                  {paymentVerifyBanner === 'verifying'
                    ? 'Confirming your Paystack payment with the server...'
                    : 'Payment verified! Your selected course audios, videos, and lecture notes are now unlocked.'}
                </span>
              </div>
              {paymentVerifyBanner === 'verified' && (
                <button
                  type="button"
                  onClick={() => setPaymentVerifyBanner(null)}
                  className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="alert alert-danger d-flex align-items-center gap-2 mb-4 py-2.5 px-3 text-xs rounded-3">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {vaultError && (
            <div className="alert alert-danger d-flex align-items-center gap-2 mb-4 py-2.5 px-3 text-xs rounded-3">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{vaultError}</span>
            </div>
          )}

          {/* Promotion / Graduation Banner */}
          {unreadPromotionNotif && (
            <div className="card bg-[#3E2417] dark:bg-[#1C120D] border-[#5C3A21] dark:border-[#7A4928] text-white p-4 mb-4">
              <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3">
                <div className="d-flex align-items-start gap-3">
                  <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-3 bg-[#7A4928] text-white">
                    <GraduationCap className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="h6 fw-bold text-white">
                      {unreadPromotionNotif.title}
                    </h3>
                    <p className="text-xs text-[#F5ECE3]/90 mt-1">
                      {unreadPromotionNotif.message}
                    </p>
                  </div>
                </div>
                <div className="d-flex align-items-center gap-2 shrink-0">
                  {unreadPromotionNotif.ctaLabel && (
                    <button
                      type="button"
                      onClick={() => handlePromotionCta(unreadPromotionNotif)}
                      className="btn btn-success btn-sm px-3 py-2 text-xs fw-bold"
                    >
                      {unreadPromotionNotif.ctaLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDismissedPromoId(unreadPromotionNotif.id)}
                    className="btn btn-link p-1 text-xs text-[#E6D9CC]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}

          <AnimatePresence mode="wait">
            <motion.div
              key={`${tab}-${tab === 'courses' ? `${courseView}-${selectedCourseId ?? 'all'}` : 'base'}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-4"
            >
              {/* ==================== STUDENT DASHBOARD ==================== */}
              {tab === 'dashboard' && (
                <section className="space-y-4">
                  {/* Hero Banner */}
                  <div className="card bg-[#3E2417] dark:bg-[#1C120D] border-[#543321] dark:border-[#3D281D] text-white p-4 p-sm-5">
                    <div className="row g-3 align-items-center justify-content-between">
                      <div className="col-12 col-lg-7 space-y-2">
                        <p className="text-xs fw-bold text-[#D4A373]">
                          Dedicated {dashboard?.selectedLevel || user.academicLevel} Portal ·{' '}
                          {dashboard?.selectedSession.name || '2026/2027'}
                        </p>
                        <h1 className="h3 fw-bold text-white mb-0">
                          Welcome back, {firstName}
                        </h1>
                        <p className="text-xs sm:text-sm text-[#F5ECE3]/85 mb-0">
                          Browse Public Administration courses strictly for{' '}
                          {dashboard?.selectedLevel || user.academicLevel}.
                          Choose any course you want to pay for to unlock its
                          audio lectures, video lectures, and lecture notes.
                        </p>
                      </div>

                      <div className="col-12 col-lg-5 d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-lg-end gap-2">
                        <button
                          type="button"
                          onClick={() => navigateTo('courses', 'courses')}
                          className="btn btn-success btn-sm w-full sm:w-auto px-3.5 py-2 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[42px] whitespace-nowrap"
                        >
                          <BookOpen className="h-4 w-4 shrink-0" />
                          Browse {dashboard?.selectedLevel || user.academicLevel} Courses
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* KPI Summary Cards */}
                  <div className="row g-3">
                    <div className="col-6 col-lg-3">
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 h-100">
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] fw-medium">
                          Available Courses
                        </p>
                        <p className="h3 fw-bold font-mono-tabular text-[#2B1810] dark:text-white mt-1">
                          {progressStats.totalCourses}
                        </p>
                        <p className="text-[11px] text-[#8C6B53] dark:text-[#A68B77] mt-1">
                          Strictly {dashboard?.selectedLevel || user.academicLevel}
                        </p>
                      </div>
                    </div>
                    <div className="col-6 col-lg-3">
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 h-100">
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] fw-medium">
                          Unlocked Courses
                        </p>
                        <p className="h3 fw-bold font-mono-tabular text-[#5C3A21] dark:text-[#D4A373] mt-1">
                          {progressStats.paidCourses}/{progressStats.totalCourses}
                        </p>
                        <p className="text-[11px] text-[#8C6B53] dark:text-[#A68B77] mt-1">
                          Paid individually
                        </p>
                      </div>
                    </div>
                    <div className="col-6 col-lg-3">
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 h-100">
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] fw-medium">
                          Lectures Completed
                        </p>
                        <p className="h3 fw-bold font-mono-tabular text-[#2B1810] dark:text-white mt-1">
                          {progressStats.completed}/{progressStats.total}
                        </p>
                        <p className="text-[11px] text-[#8C6B53] dark:text-[#A68B77] mt-1">
                          {progressStats.inProgress} in progress
                        </p>
                      </div>
                    </div>
                    <div className="col-6 col-lg-3">
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 h-100">
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] fw-medium">
                          Completion
                        </p>
                        <p className="h3 fw-bold font-mono-tabular text-[#5C3A21] dark:text-[#D4A373] mt-1">
                          {progressStats.pct}%
                        </p>
                        <p className="text-[11px] text-[#8C6B53] dark:text-[#A68B77] mt-1">
                          {vaultTracks.length} offline cached
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Courses Preview List */}
                  <div className="space-y-3">
                    <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2.5">
                      <div>
                        <h2 className="h5 fw-bold text-[#2B1810] dark:text-white mb-0">
                          {dashboard?.selectedLevel || user.academicLevel} Courses
                        </h2>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Select any course and pay to unlock its audio lectures, video lectures, and lecture notes.
                        </p>
                      </div>
                      <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                        <div className="d-flex gap-1.5" role="group" aria-label="Filter courses by semester">
                          {(['all', 1, 2] as const).map((semOpt) => (
                            <button
                              key={semOpt}
                              type="button"
                              onClick={() => setSemesterFilter(semOpt)}
                              className={`btn btn-sm px-2.5 py-1.5 text-xs fw-semibold min-h-[36px] ${
                                semesterFilter === semOpt
                                  ? 'btn-primary'
                                  : 'btn-outline-secondary border-[#E6D9CC] dark:border-[#3D281D]'
                              }`}
                            >
                              {semOpt === 'all'
                                ? 'All'
                                : semOpt === 1
                                  ? '1st Sem'
                                  : '2nd Sem'}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => navigateTo('courses', 'courses')}
                          className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373] shrink-0 min-h-[36px] d-inline-flex align-items-center"
                        >
                          View All Courses →
                        </button>
                      </div>
                    </div>

                    {courses.length > 0 && (
                      <form
                        onSubmit={handleCourseSearchSubmit}
                        className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center gap-2"
                        role="search"
                        aria-label="Search courses by title or course code"
                      >
                        <div className="position-relative flex-grow-1">
                          <Search className="h-4 w-4 text-[#8C6B53] position-absolute top-50 start-0 translate-middle-y ms-3 pointer-events-none" />
                          <input
                            type="search"
                            value={courseSearchInput}
                            onChange={(e) => {
                              setCourseSearchInput(e.target.value);
                              setCourseSearch(e.target.value);
                            }}
                            placeholder="Search by course title or course code (e.g. PAD 101)..."
                            aria-label="Search courses by title or course code"
                            className="form-control form-control-sm ps-5 pe-5 min-h-[42px]"
                          />
                          {courseSearchInput && (
                            <button
                              type="button"
                              onClick={handleClearCourseSearch}
                              aria-label="Clear course search"
                              className="btn btn-link p-1 position-absolute top-50 end-0 translate-middle-y me-1.5 text-[#8C6B53] hover:text-[#2B1810] dark:hover:text-white"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm px-3.5 py-2 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[42px] shrink-0 whitespace-nowrap"
                        >
                          <Search className="h-3.5 w-3.5" />
                          Search
                        </button>
                      </form>
                    )}

                    {loading && !dashboard ? (
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                        Loading your courses...
                      </div>
                    ) : courses.length === 0 ? (
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center space-y-2">
                        <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0">
                          No courses added yet for {dashboard?.selectedLevel || user.academicLevel}
                        </p>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Courses added by your administrator will appear here automatically.
                        </p>
                      </div>
                    ) : filteredCourses.length === 0 ? (
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center space-y-2">
                        <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0">
                          No matching courses found for &ldquo;{courseSearch}&rdquo;
                        </p>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Check the course code or course title and try again.
                        </p>
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={handleClearCourseSearch}
                            className="btn btn-outline-secondary btn-sm px-3 py-1.5 text-xs min-h-[38px]"
                          >
                            Show All Courses
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="row g-3">
                        {filteredCourses.map((course) => (
                          <div key={course.id} className="col-12 col-lg-6">
                            <CourseOfferCard
                              course={course}
                              onOpen={() => openCourseDetail(course)}
                              onPay={() => setCheckoutCourse(course)}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* ==================== MY COURSES: CATALOG VIEW ==================== */}
              {tab === 'courses' && courseView === 'courses' && (
                <section className="space-y-4">
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 p-sm-4 space-y-3">
                    <div className="d-flex flex-column flex-lg-row align-items-lg-center justify-content-between gap-3">
                      <div className="min-w-0">
                        <h2 className="h4 fw-bold text-[#2B1810] dark:text-white mb-0">
                          {dashboard?.selectedLevel || user.academicLevel} Public Admin Courses
                        </h2>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-1 mb-0">
                          Showing exclusively {dashboard?.selectedLevel || user.academicLevel} courses. Choose any course you want to pay for and unlock its lectures and notes.
                        </p>
                      </div>

                      <div className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center gap-2 w-full lg:w-auto">
                        <form
                          onSubmit={handleCourseSearchSubmit}
                          className="d-flex align-items-center gap-2 flex-grow-1"
                          role="search"
                          aria-label="Search courses by title or course code"
                        >
                          <div className="position-relative flex-grow-1 min-w-0 sm:min-w-[210px]">
                            <Search className="h-3.5 w-3.5 text-[#8C6B53] position-absolute top-50 start-0 translate-middle-y ms-2.5 pointer-events-none" />
                            <input
                              type="search"
                              value={courseSearchInput}
                              onChange={(e) => {
                                setCourseSearchInput(e.target.value);
                                setCourseSearch(e.target.value);
                              }}
                              placeholder="Search title or code (e.g. PAD 101)..."
                              aria-label="Search courses by title or course code"
                              className="form-control form-control-sm ps-4 pe-4 min-h-[42px]"
                            />
                            {courseSearchInput && (
                              <button
                                type="button"
                                onClick={handleClearCourseSearch}
                                aria-label="Clear course search"
                                className="btn btn-link p-1 position-absolute top-50 end-0 translate-middle-y me-1 text-[#8C6B53] hover:text-[#2B1810] dark:hover:text-white"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <button
                            type="submit"
                            className="btn btn-primary btn-sm px-3 py-2 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[42px] shrink-0 whitespace-nowrap"
                          >
                            <Search className="h-3.5 w-3.5" />
                            Search
                          </button>
                        </form>
                      </div>
                    </div>

                    {/* Semester filter tabs */}
                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pt-2 border-top border-[#E6D9CC] dark:border-[#3D281D]">
                      <div className="d-flex flex-wrap gap-1.5" role="group" aria-label="Filter courses by semester">
                        {(['all', 1, 2] as const).map((semOpt) => (
                          <button
                            key={semOpt}
                            type="button"
                            onClick={() => setSemesterFilter(semOpt)}
                            className={`btn btn-sm px-3 py-1.5 text-xs fw-semibold min-h-[38px] ${
                              semesterFilter === semOpt
                                ? 'btn-primary'
                                : 'btn-outline-secondary border-[#E6D9CC] dark:border-[#3D281D]'
                            }`}
                          >
                            {semOpt === 'all'
                              ? 'All Semesters'
                              : semOpt === 1
                                ? 'First Semester'
                                : 'Second Semester'}
                          </button>
                        ))}
                      </div>
                      <span className="text-xs font-mono-tabular fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
                        {filteredCourses.length} course{filteredCourses.length === 1 ? '' : 's'}
                      </span>
                    </div>
                  </div>

                  {filteredCourses.length === 0 ? (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center space-y-2">
                      <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0">
                        {courses.length === 0
                          ? `No courses available under ${dashboard?.selectedLevel || user.academicLevel} yet.`
                          : courseSearch
                            ? `No matching courses found for "${courseSearch}".`
                            : 'No courses assigned to this semester yet.'}
                      </p>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                        {courses.length === 0
                          ? 'Check back shortly once the administrator publishes courses for this level.'
                          : 'Try another course title, course code, or switch semester filter.'}
                      </p>
                      {courses.length > 0 && (courseSearch || semesterFilter !== 'all') && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              handleClearCourseSearch();
                              setSemesterFilter('all');
                            }}
                            className="btn btn-outline-secondary btn-sm px-3 py-1.5 text-xs min-h-[38px]"
                          >
                            Show All Courses
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="row g-3">
                      {filteredCourses.map((course) => (
                        <div key={course.id} className="col-12 col-lg-6">
                          <CourseOfferCard
                            course={course}
                            onOpen={() => openCourseDetail(course)}
                            onPay={() => setCheckoutCourse(course)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* ==================== COURSE DETAIL: AUDIO, VIDEO & LECTURE NOTES ==================== */}
              {tab === 'courses' && courseView === 'lectures' && activeCourse && (
                <section className="space-y-4">
                  {/* Course Header Bar */}
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 p-sm-4">
                    <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3">
                      <div className="min-w-0">
                        <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
                          <button
                            type="button"
                            onClick={() => navigateTo('courses', 'courses')}
                            className="btn btn-link p-0 d-inline-flex align-items-center gap-1 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
                          >
                            <ArrowLeft className="h-3.5 w-3.5" />
                            All {dashboard?.selectedLevel} Courses
                          </button>
                          <span className="text-[#D6C3B0] dark:text-[#4A3123]">·</span>
                          <span
                            className={`text-xs fw-bold ${
                              activeCourse.isPaid
                                ? 'text-[#5C3A21] dark:text-[#D4A373]'
                                : 'text-[#8B5A2B] dark:text-[#C9B29F]'
                            }`}
                          >
                            {activeCourse.isPaid
                              ? 'Paid & Unlocked'
                              : `Locked · ₦${activeCourse.priceNgn.toLocaleString()}`}
                          </span>
                        </div>
                        <h2 className="h4 fw-bold text-[#2B1810] dark:text-white mb-0">
                          {activeCourse.courseCode} — {activeCourse.title}
                        </h2>
                        {activeCourse.description && (
                          <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-1 mb-0">
                            {activeCourse.description}
                          </p>
                        )}
                      </div>

                      <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setFloatingChatOpen(true)}
                          className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 px-3 py-2 text-xs fw-semibold border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                        >
                          <Bot className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                          Ask AI Tutor
                        </button>
                        {!activeCourse.isPaid && activeCourse.isActive && (
                          <button
                            type="button"
                            onClick={() => setCheckoutCourse(activeCourse)}
                            className="btn btn-success btn-sm d-inline-flex align-items-center gap-1.5 px-3.5 py-2 text-xs fw-bold min-h-[40px]"
                          >
                            <CreditCard className="h-4 w-4" />
                            Pay ₦{activeCourse.priceNgn.toLocaleString()} for Course
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Course Payment Gate Banner if Locked */}
                  {!activeCourse.isPaid && (
                    <div className="card bg-[#3E2417] dark:bg-[#1C120D] border-[#543321] dark:border-[#7A4928] text-white p-4 p-sm-5">
                      <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-4">
                        <div className="d-flex align-items-start gap-3">
                          <div className="d-flex h-12 w-12 shrink-0 align-items-center justify-content-center rounded-3 bg-[#7A4928] text-white">
                            <Lock className="h-6 w-6" />
                          </div>
                          <div>
                            <h3 className="h5 fw-bold text-white mb-1">
                              Unlock {activeCourse.courseCode} — {activeCourse.title}
                            </h3>
                            <p className="text-xs sm:text-sm text-[#F5ECE3]/90 mb-0">
                              Pay ₦{activeCourse.priceNgn.toLocaleString()} once to unlock all audio lectures, video lectures, and lecture notes for{' '}
                              <strong>{activeCourse.courseCode}</strong> ({activeCourse.academicLevel}).
                            </p>
                          </div>
                        </div>

                        {activeCourse.isActive ? (
                          <button
                            type="button"
                            onClick={() => setCheckoutCourse(activeCourse)}
                            className="btn btn-success px-4 py-2.5 text-sm fw-bold shrink-0 min-h-[44px]"
                          >
                            Pay ₦{activeCourse.priceNgn.toLocaleString()}
                          </button>
                        ) : (
                          <span className="text-xs fw-bold text-[#D4A373] shrink-0">
                            Course Not Activated Yet
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Featured Media Stage (Only if Paid) */}
                  {activeCourse.isPaid && featuredLecture && (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 p-sm-4 space-y-3">
                      <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3">
                        <div className="d-flex align-items-start gap-3 min-w-0">
                          <div className="d-flex h-12 w-12 shrink-0 align-items-center justify-content-center rounded-3 bg-[#5C3A21] dark:bg-[#7A4928] text-white">
                            {featuredLecture.hasVideo && featuredLecture.hasAudio === false ? (
                              <Video className="h-6 w-6" />
                            ) : (
                              <Headphones className="h-6 w-6" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] mb-0.5">
                              {activeLecture?.id === featuredLecture.id
                                ? 'NOW PLAYING'
                                : 'NEXT UP IN COURSE'}{' '}
                              · TOPIC {featuredLecture.topicOrder}
                            </p>
                            <h3 className="h5 fw-bold text-[#2B1810] dark:text-white truncate mb-0.5">
                              {featuredLecture.topicTitle}
                            </h3>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              {featuredLecture.courseCode} ·{' '}
                              {featuredLecture.hasAudio !== false && featuredLecture.hasVideo
                                ? 'Audio & Video'
                                : featuredLecture.hasVideo
                                  ? 'Video Lecture'
                                  : 'Audio Lecture'}{' '}
                              · {formatDuration(featuredLecture.durationSeconds)}
                              {featuredLecture.audioSizeBytes > 0
                                ? ` · ${formatBytes(featuredLecture.audioSizeBytes)} audio`
                                : ''}
                              {featuredLecture.videoSizeBytes && featuredLecture.videoSizeBytes > 0
                                ? ` · ${formatBytes(featuredLecture.videoSizeBytes)} video`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                          {prevPlayableLecture && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveVideoLecture(null);
                                setActivePlaylist(playableCourseLectures);
                                setActiveLecture(prevPlayableLecture);
                              }}
                              className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1 border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                            >
                              <ArrowLeft className="h-3.5 w-3.5" />
                              Prev
                            </button>
                          )}

                          {featuredLecture.hasAudio !== false && (
                            <button
                              type="button"
                              disabled={
                                featuredLecture.audioMissing &&
                                !vaultIds.has(featuredLecture.id)
                              }
                              onClick={() => {
                                if (activeLecture?.id === featuredLecture.id) {
                                  setActiveLecture(null);
                                } else {
                                  setActiveVideoLecture(null);
                                  setActivePlaylist(playableCourseLectures);
                                  setActiveLecture(featuredLecture);
                                }
                              }}
                              className="btn btn-success btn-sm d-inline-flex align-items-center gap-1.5 px-3.5 py-2 text-xs fw-bold min-h-[40px]"
                            >
                              {activeLecture?.id === featuredLecture.id ? (
                                <>
                                  <Pause className="h-3.5 w-3.5" />
                                  Stop Audio
                                </>
                              ) : (
                                <>
                                  <Play className="h-3.5 w-3.5" />
                                  Play Audio
                                </>
                              )}
                            </button>
                          )}

                          {featuredLecture.hasVideo && !featuredLecture.videoMissing && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveLecture(null);
                                setActiveVideoLecture(featuredLecture);
                              }}
                              className="btn btn-primary btn-sm d-inline-flex align-items-center gap-1.5 px-3.5 py-2 text-xs fw-bold min-h-[40px]"
                            >
                              <Video className="h-3.5 w-3.5" />
                              Watch Video
                            </button>
                          )}

                          {nextPlayableLecture && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveVideoLecture(null);
                                setActivePlaylist(playableCourseLectures);
                                setActiveLecture(nextPlayableLecture);
                              }}
                              className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1 border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                            >
                              Next
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          )}

                          {featuredLecture.hasAudio !== false &&
                            featuredLecture.allowOfflineDownload &&
                            !vaultIds.has(featuredLecture.id) && (
                              <button
                                type="button"
                                disabled={
                                  downloadProgress[featuredLecture.id] !== undefined
                                }
                                onClick={() =>
                                  handleSaveToAppVault(featuredLecture)
                                }
                                className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                              >
                                <Download className="h-3.5 w-3.5" />
                                {downloadProgress[featuredLecture.id] !== undefined
                                  ? `${downloadProgress[featuredLecture.id]}%`
                                  : 'Save Offline'}
                              </button>
                            )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Course Audio & Video Lectures Playlist */}
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden">
                    <div className="p-3.5 p-sm-4 border-bottom border-[#E6D9CC] dark:border-[#3D281D] d-flex flex-wrap align-items-center justify-content-between gap-2">
                      <div>
                        <h3 className="h6 fw-bold text-[#2B1810] dark:text-white mb-0">
                          Course Lectures ({activeCourse.lectures.length})
                        </h3>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Listen to audio lectures, watch video lessons, or save audio for offline listening.
                        </p>
                      </div>
                      <div className="position-relative w-full sm:w-auto min-w-[180px]">
                        <Search className="h-3.5 w-3.5 text-[#8C6B53] position-absolute top-50 start-0 translate-middle-y ms-2.5 pointer-events-none" />
                        <input
                          type="text"
                          value={trackSearch}
                          onChange={(e) => setTrackSearch(e.target.value)}
                          placeholder="Search topics..."
                          className="form-control form-control-sm ps-4 min-h-[38px]"
                        />
                      </div>
                    </div>

                    {filteredLectures.length === 0 ? (
                      <div className="p-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                        {activeCourse.lectures.length === 0
                          ? 'No audio or video lectures uploaded for this course yet.'
                          : 'No topics match your search.'}
                      </div>
                    ) : (
                      <div className="list-group list-group-flush">
                        {filteredLectures.map((lecture) => {
                          const isPlayingThis = activeLecture?.id === lecture.id;
                          const inVault = vaultIds.has(lecture.id);
                          const dlPct = downloadProgress[lecture.id];
                          const isCompleted =
                            lecture.progress?.status === 'completed';
                          const hasAudio = lecture.hasAudio !== false;
                          const hasVideo = Boolean(lecture.hasVideo);
                          const mediaLabel =
                            hasAudio && hasVideo
                              ? 'Audio & Video'
                              : hasVideo
                                ? 'Video'
                                : 'Audio';

                          return (
                            <div
                              key={lecture.id}
                              className={`list-group-item p-3 p-sm-4 d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3 ${
                                isPlayingThis
                                  ? 'bg-[#F3ECE4] dark:bg-[#261912]'
                                  : ''
                              }`}
                            >
                              <div className="d-flex align-items-start gap-3 min-w-0">
                                <span
                                  className={`d-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-2 font-mono-tabular text-xs fw-bold ${
                                    lecture.locked
                                      ? 'bg-[#F3ECE4] dark:bg-[#261912] text-[#8C6B53] dark:text-[#A68B77]'
                                      : isCompleted
                                        ? 'bg-[#5C3A21] dark:bg-[#7A4928] text-white'
                                        : 'bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]'
                                  }`}
                                >
                                  {lecture.locked ? (
                                    <Lock className="h-4 w-4" />
                                  ) : (
                                    lecture.topicOrder
                                  )}
                                </span>

                                <div className="min-w-0">
                                  <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0.5">
                                    {lecture.topicTitle}
                                  </p>
                                  {lecture.description && (
                                    <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-1">
                                      {lecture.description}
                                    </p>
                                  )}
                                  <p className="text-[11px] font-mono-tabular text-[#8C6B53] dark:text-[#A68B77] mb-0">
                                    {mediaLabel} · {formatDuration(lecture.durationSeconds)}
                                    {hasAudio && lecture.audioSizeBytes > 0
                                      ? ` · ${formatBytes(lecture.audioSizeBytes)} audio`
                                      : ''}
                                    {hasVideo && lecture.videoSizeBytes && lecture.videoSizeBytes > 0
                                      ? ` · ${formatBytes(lecture.videoSizeBytes)} video`
                                      : ''}
                                    {isCompleted ? ' · Completed' : ''}
                                    {inVault ? ' · Saved Offline' : ''}
                                    {hasAudio && lecture.audioMissing && !inVault
                                      ? ' · Audio pending re-upload'
                                      : ''}
                                    {hasVideo && lecture.videoMissing
                                      ? ' · Video pending re-upload'
                                      : ''}
                                  </p>
                                </div>
                              </div>

                              <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                                {lecture.locked ? (
                                  <button
                                    type="button"
                                    disabled={!activeCourse.isActive}
                                    onClick={() => setCheckoutCourse(activeCourse)}
                                    className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 text-xs border-[#D6C3B0] dark:border-[#4A3123] min-h-[40px]"
                                  >
                                    <Lock className="h-3.5 w-3.5" />
                                    {activeCourse.isActive
                                      ? `Unlock Course (₦${activeCourse.priceNgn.toLocaleString()})`
                                      : 'Locked'}
                                  </button>
                                ) : (
                                  <>
                                    {hasAudio && (
                                      <button
                                        type="button"
                                        disabled={lecture.audioMissing && !inVault}
                                        onClick={() => {
                                          if (isPlayingThis) {
                                            setActiveLecture(null);
                                          } else {
                                            setActiveVideoLecture(null);
                                            setActivePlaylist(playableCourseLectures);
                                            setActiveLecture(lecture);
                                          }
                                        }}
                                        className={`btn btn-sm d-inline-flex align-items-center gap-1.5 text-xs fw-bold min-h-[40px] ${
                                          isPlayingThis
                                            ? 'btn-primary'
                                            : 'btn-success'
                                        }`}
                                      >
                                        {isPlayingThis ? (
                                          <>
                                            <Pause className="h-3.5 w-3.5" />
                                            Playing Audio
                                          </>
                                        ) : (
                                          <>
                                            <Play className="h-3.5 w-3.5" />
                                            Play Audio
                                          </>
                                        )}
                                      </button>
                                    )}

                                    {hasVideo && (
                                      <button
                                        type="button"
                                        disabled={Boolean(lecture.videoMissing)}
                                        onClick={() => {
                                          setActiveLecture(null);
                                          setActiveVideoLecture(lecture);
                                        }}
                                        className="btn btn-primary btn-sm d-inline-flex align-items-center gap-1.5 text-xs fw-bold min-h-[40px]"
                                      >
                                        <Video className="h-3.5 w-3.5" />
                                        Watch Video
                                      </button>
                                    )}

                                    {hasAudio && lecture.allowOfflineDownload && (
                                      <button
                                        type="button"
                                        disabled={
                                          inVault ||
                                          dlPct !== undefined ||
                                          (lecture.audioMissing && !inVault)
                                        }
                                        onClick={() => handleSaveToAppVault(lecture)}
                                        className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1 text-xs border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                                      >
                                        {inVault ? (
                                          <>
                                            <CheckCircle2 className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                                            Offline
                                          </>
                                        ) : dlPct !== undefined ? (
                                          `${dlPct}%`
                                        ) : (
                                          <>
                                            <Download className="h-3.5 w-3.5" />
                                            Save Offline
                                          </>
                                        )}
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Lecture Notes & Course Materials (PDFs) */}
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden">
                    <div className="p-3.5 p-sm-4 border-bottom border-[#E6D9CC] dark:border-[#3D281D]">
                      <h3 className="h6 fw-bold text-[#2B1810] dark:text-white mb-0">
                        Lecture Notes &amp; Course Materials ({activeCourse.pdfs.length})
                      </h3>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                        Read official {dashboard?.selectedLevel || user.academicLevel} lecture notes inside the portal or download PDFs.
                      </p>
                    </div>

                    {activeCourse.pdfs.length === 0 ? (
                      <div className="p-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                        No lecture notes uploaded for this course yet.
                      </div>
                    ) : (
                      <div className="list-group list-group-flush">
                        {activeCourse.pdfs.map((pdf) => (
                          <div
                            key={pdf.id}
                            className="list-group-item p-3 p-sm-4 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3"
                          >
                            <div className="d-flex align-items-start gap-3 min-w-0">
                              <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                                <FileText className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0.5">
                                  {pdf.title}
                                </p>
                                <p className="text-[11px] text-[#8C6B53] dark:text-[#C9B29F] mb-0">
                                  {pdf.category} · {formatBytes(pdf.fileSizeBytes)}
                                </p>
                              </div>
                            </div>

                            <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                              {pdf.locked ? (
                                <button
                                  type="button"
                                  disabled={!activeCourse.isActive}
                                  onClick={() => setCheckoutCourse(activeCourse)}
                                  className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 text-xs border-[#D6C3B0] dark:border-[#4A3123] min-h-[40px]"
                                >
                                  <Lock className="h-3.5 w-3.5" />
                                  Locked
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setActivePdf(pdf)}
                                    className="btn btn-primary btn-sm d-inline-flex align-items-center gap-1.5 text-xs fw-bold min-h-[40px]"
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    Read Note
                                  </button>
                                  <button
                                    type="button"
                                    disabled={pdfDownloadingId === pdf.id}
                                    onClick={() => handleDirectPdfDownload(pdf)}
                                    className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 text-xs border-[#E6D9CC] dark:border-[#3D281D] min-h-[40px]"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    {pdfDownloadingId === pdf.id ? 'Saving...' : 'Download'}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* ==================== AI TUTOR ==================== */}
              {tab === 'ai-tutor' && (
                <StudentAiTutorPanel
                  user={user}
                  selectedLevel={dashboard?.selectedLevel || user.academicLevel}
                  selectedSemester={
                    activeCourse?.semesterNumber === 2
                      ? 2
                      : activeCourse?.semesterNumber === 1
                        ? 1
                        : undefined
                  }
                  selectedSessionId={dashboard?.selectedSession.id}
                  selectedCourseId={activeCourse?.id ?? null}
                  selectedCourseLabel={
                    activeCourse
                      ? `${activeCourse.courseCode} — ${activeCourse.title}`
                      : null
                  }
                />
              )}

              {/* ==================== OFFLINE AUDIO VAULT ==================== */}
              {tab === 'vault' && (
                <section className="space-y-4">
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-4 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3">
                    <div>
                      <h2 className="h4 fw-bold text-[#2B1810] dark:text-white mb-0">
                        Offline Audio Vault
                      </h2>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-1 mb-0">
                        {vaultTracks.length} saved track(s) ·{' '}
                        {formatBytes(totalVaultBytes)} stored inside your app.
                      </p>
                    </div>
                    <div className="d-flex flex-wrap gap-2">
                      {!storagePersisted && (
                        <button
                          type="button"
                          onClick={requestPersistentVault}
                          className="btn btn-outline-secondary btn-sm text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                        >
                          Protect Offline Storage
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => navigateTo('courses', 'courses')}
                        className="btn btn-primary btn-sm text-xs fw-bold"
                      >
                        Browse Courses
                      </button>
                    </div>
                  </div>

                  {vaultTracks.length === 0 ? (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center space-y-3">
                      <div className="mx-auto d-flex h-12 w-12 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                        <HardDrive className="h-6 w-6" />
                      </div>
                      <div>
                        <h3 className="h6 fw-bold text-[#2B1810] dark:text-white">
                          Your Offline Vault is Empty
                        </h3>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-1">
                          Open any paid course and tap Save Offline next to a
                          lecture to listen without internet data.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden">
                      <div className="list-group list-group-flush">
                        {vaultTracks.map((track) => (
                          <div
                            key={track.lectureId}
                            className="list-group-item p-3 p-sm-4 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3"
                          >
                            <div className="min-w-0">
                              <p className="text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] mb-0.5">
                                {track.courseCode}
                                {track.courseTitle ? ` — ${track.courseTitle}` : ''} ·{' '}
                                {track.academicLevel}
                              </p>
                              <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0.5">
                                {track.topicTitle}
                              </p>
                              <p className="text-[11px] font-mono-tabular text-[#8C6B53] dark:text-[#A68B77] mb-0">
                                {formatDuration(track.durationSeconds)} ·{' '}
                                {formatBytes(track.sizeBytes)}
                              </p>
                            </div>

                            <div className="d-flex align-items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handlePlayOfflineTrack(track)}
                                className="btn btn-success btn-sm d-inline-flex align-items-center gap-1.5 text-xs fw-bold"
                              >
                                <Play className="h-3.5 w-3.5" />
                                Play Offline
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveFromVault(track.lectureId)}
                                className="btn btn-outline-danger btn-sm p-2"
                                aria-label="Remove offline lecture"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* ==================== PROGRESS ==================== */}
              {tab === 'progress' && (
                <section className="space-y-4">
                  <div>
                    <h2 className="h4 fw-bold text-[#2B1810] dark:text-white">
                      Listening &amp; Study Progress
                    </h2>
                    <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                      Track completed lectures across your{' '}
                      {dashboard?.selectedLevel || user.academicLevel} courses.
                    </p>
                  </div>

                  <div className="row g-4">
                    <div className="col-12 col-md-6">
                      <div className="card h-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-4 d-flex align-items-center justify-content-center">
                        <div className="position-relative d-flex align-items-center justify-content-center h-40 w-40">
                          <svg
                            viewBox="0 0 120 120"
                            className="h-100 w-100 -rotate-90"
                          >
                            <circle
                              cx="60"
                              cy="60"
                              r="50"
                              fill="none"
                              stroke={darkMode ? '#3D281D' : '#E6D9CC'}
                              strokeWidth="12"
                            />
                            <circle
                              cx="60"
                              cy="60"
                              r="50"
                              fill="none"
                              stroke={darkMode ? '#D4A373' : '#5C3A21'}
                              strokeWidth="12"
                              strokeLinecap="round"
                              strokeDasharray={314}
                              strokeDashoffset={
                                314 - (314 * progressStats.pct) / 100
                              }
                            />
                          </svg>
                          <div className="position-absolute text-center">
                            <span className="h2 fw-bold font-mono-tabular text-[#2B1810] dark:text-white d-block">
                              {progressStats.pct}%
                            </span>
                            <span className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F]">
                              Overall Progress
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="col-12 col-md-6">
                      <div className="card h-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-4 d-flex flex-column justify-content-center gap-3">
                        <div className="d-flex align-items-center justify-content-between text-sm">
                          <span className="d-inline-flex align-items-center gap-2 fw-semibold">
                            <CheckCircle2 className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                            Completed
                          </span>
                          <span className="font-mono-tabular fw-bold">
                            {progressStats.completed}
                          </span>
                        </div>
                        <div className="d-flex align-items-center justify-content-between text-sm">
                          <span className="d-inline-flex align-items-center gap-2 fw-semibold">
                            <Clock className="h-4 w-4 text-[#8B5A2B] dark:text-[#D4A373]" />
                            In Progress
                          </span>
                          <span className="font-mono-tabular fw-bold">
                            {progressStats.inProgress}
                          </span>
                        </div>
                        <div className="d-flex align-items-center justify-content-between text-sm">
                          <span className="d-inline-flex align-items-center gap-2 fw-semibold">
                            <BookOpen className="h-4 w-4 text-[#8C6B53] dark:text-[#A68B77]" />
                            Not Started
                          </span>
                          <span className="font-mono-tabular fw-bold">
                            {progressStats.notStarted}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-4">
                    <div className="d-flex align-items-center gap-3">
                      <div className="d-flex h-14 w-14 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] text-[#5C3A21] dark:text-[#D4A373]">
                        <Trophy className="h-8 w-8" />
                      </div>
                      <div>
                        <h3 className="h6 fw-bold text-[#2B1810] dark:text-white">
                          {progressStats.pct >= 75
                            ? 'Dean’s Audio Scholar'
                            : progressStats.completed > 0
                              ? 'Learning Star'
                              : 'Ready to Begin'}
                        </h3>
                        <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-1">
                          {progressStats.completed > 0
                            ? `You have completed ${progressStats.completed} of ${progressStats.total} lectures. Keep going!`
                            : 'Unlock any course and start listening to track your progress.'}
                        </p>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* ==================== PAYMENT HISTORY ==================== */}
              {tab === 'payments' && (
                <section className="space-y-4">
                  <div>
                    <h2 className="h4 fw-bold text-[#2B1810] dark:text-white">
                      Payment History
                    </h2>
                    <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                      Verified course Paystack receipts and transaction
                      references.
                    </p>
                  </div>

                  {!dashboard || dashboard.payments.length === 0 ? (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center text-sm text-[#6F4E37] dark:text-[#C9B29F]">
                      No course payments recorded yet.
                    </div>
                  ) : (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden">
                      <div className="table-responsive">
                        <table className="table table-hover align-middle mb-0 text-xs">
                          <thead className="bg-[#F3ECE4] dark:bg-[#261912] text-[#6F4E37] dark:text-[#C9B29F] text-uppercase">
                            <tr>
                              <th>Date</th>
                              <th>Level</th>
                              <th>Course</th>
                              <th>Reference</th>
                              <th className="text-end">Amount</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dashboard.payments.map((p) => (
                              <tr key={p.id}>
                                <td className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                                  {new Date(
                                    p.paidAt || p.createdAt
                                  ).toLocaleDateString()}
                                </td>
                                <td className="fw-bold text-[#2B1810] dark:text-white">
                                  {p.academicLevel}
                                </td>
                                <td>
                                  {p.courseCode
                                    ? `${p.courseCode}${
                                        p.courseTitle ? ` — ${p.courseTitle}` : ''
                                      }`
                                    : `${
                                        p.semesterNumber === 2
                                          ? 'Second Semester'
                                          : 'First Semester'
                                      }`}
                                </td>
                                <td className="font-mono-tabular text-[#8C6B53] dark:text-[#A68B77]">
                                  {p.reference}
                                </td>
                                <td className="text-end font-mono-tabular fw-bold text-[#2B1810] dark:text-white">
                                  ₦{p.amountNgn.toLocaleString()}
                                </td>
                                <td className="fw-bold">
                                  {p.status === 'verified' ? (
                                    <span className="d-inline-flex align-items-center gap-1 text-[#5C3A21] dark:text-[#D4A373]">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      Paid
                                    </span>
                                  ) : (
                                    <span className="text-[#8B5A2B] dark:text-[#C9B29F]">
                                      Pending
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="card-footer d-flex justify-content-end fw-bold font-mono-tabular text-sm text-[#2B1810] dark:text-white border-[#E6D9CC] dark:border-[#3D281D]">
                        Total: ₦{totalPaymentsNgn.toLocaleString()}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* ==================== NOTIFICATIONS ==================== */}
              {tab === 'notifications' && (
                <section className="space-y-4">
                  <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
                    <div>
                      <h2 className="h4 fw-bold text-[#2B1810] dark:text-white">
                        Notifications
                      </h2>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                        Academic promotions, new course alerts, and payment
                        confirmations.
                      </p>
                    </div>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          await markAllNotificationsReadInFirestore(user.uid);
                          await loadDashboard(undefined, selectedLevel);
                        }}
                        className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>

                  {!dashboard || dashboard.notifications.length === 0 ? (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-5 text-center text-sm text-[#6F4E37] dark:text-[#C9B29F]">
                      No notifications yet.
                    </div>
                  ) : (
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden">
                      <div className="list-group list-group-flush">
                        {dashboard.notifications.map((n) => (
                          <div
                            key={n.id}
                            className={`list-group-item p-4 d-flex align-items-start gap-3 ${
                              !n.isRead ? 'bg-[#F3ECE4]/60 dark:bg-[#261912]' : ''
                            }`}
                          >
                            <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] text-[#5C3A21] dark:text-[#D4A373]">
                              {n.type === 'promotion' || n.type === 'graduation' ? (
                                <GraduationCap className="h-5 w-5" />
                              ) : (
                                <Bell className="h-5 w-5" />
                              )}
                            </div>
                            <div className="flex-grow-1 min-w-0">
                              <div className="d-flex align-items-start justify-content-between gap-2">
                                <h3 className="text-sm fw-bold text-[#2B1810] dark:text-white">
                                  {n.title}
                                </h3>
                                <span className="font-mono-tabular text-[11px] text-[#8C6B53] dark:text-[#A68B77] shrink-0">
                                  {new Date(n.createdAt).toLocaleDateString()}
                                </span>
                              </div>
                              <p className="mt-1 whitespace-pre-line text-xs text-[#6F4E37] dark:text-[#E7D8C9] lh-relaxed">
                                {n.message}
                              </p>
                              {n.ctaLabel && (
                                <button
                                  type="button"
                                  onClick={() => handlePromotionCta(n)}
                                  className="btn btn-success btn-sm mt-2 px-3 py-1.5 text-xs"
                                >
                                  {n.ctaLabel}
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* ==================== ACCOUNT SETTINGS ==================== */}
              {tab === 'account' && (
                <section className="row g-4">
                  {/* Mobile Quick Links */}
                  <div className="col-12 d-md-none">
                    <div className="row g-2.5">
                      <div className="col-6">
                        <button
                          type="button"
                          onClick={() => navigateTo('payments')}
                          className="card card-interactive w-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-3 text-start d-flex flex-row align-items-center gap-2.5 border"
                        >
                          <span className="d-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-2 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                            <CreditCard className="h-4 w-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="d-block text-xs fw-bold text-[#2B1810] dark:text-white truncate">
                              Payments
                            </span>
                            <span className="d-block text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate">
                              Receipts &amp; history
                            </span>
                          </span>
                        </button>
                      </div>
                      <div className="col-6">
                        <button
                          type="button"
                          onClick={() => navigateTo('progress')}
                          className="card card-interactive w-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-3 text-start d-flex flex-row align-items-center gap-2.5 border"
                        >
                          <span className="d-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-2 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                            <TrendingUp className="h-4 w-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="d-block text-xs fw-bold text-[#2B1810] dark:text-white truncate">
                              Progress
                            </span>
                            <span className="d-block text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate">
                              Lecture progress
                            </span>
                          </span>
                        </button>
                      </div>
                      <div className="col-12">
                        <button
                          type="button"
                          onClick={() => navigateTo('notifications')}
                          className="card card-interactive w-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-3 text-start d-flex flex-row align-items-center gap-2.5 border"
                        >
                          <span className="d-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-2 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                            <Bell className="h-4 w-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="d-block text-xs fw-bold text-[#2B1810] dark:text-white truncate">
                              Alerts{unreadCount > 0 ? ` (${unreadCount})` : ''}
                            </span>
                            <span className="d-block text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate">
                              Notices &amp; updates
                            </span>
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="col-12 col-lg-6">
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-3 p-sm-4 space-y-4">
                      <div className="text-center space-y-2">
                        <h2 className="h5 fw-bold text-[#2B1810] dark:text-white">
                          My Profile
                        </h2>
                        <div className="mx-auto d-flex h-20 w-20 align-items-center justify-content-center rounded-circle bg-[#5C3A21] dark:bg-[#7A4928] fs-3 fw-bold text-[#FFFFFF]">
                          {user.fullName.charAt(0).toUpperCase()}
                        </div>
                      </div>

                      {accountMessage && (
                        <div className="alert bg-[#F3ECE4] dark:bg-[#261912] border border-[#D6C3B0] dark:border-[#7A4928] text-[#2B1810] dark:text-[#F5ECE3] py-2 px-3 text-xs rounded-3">
                          {accountMessage}
                        </div>
                      )}

                      <form onSubmit={handleUpdateProfile} className="space-y-3">
                        <div className="list-group list-group-flush text-xs">
                          <div className="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2 px-0 py-2.5">
                            <span className="fw-semibold text-[#6F4E37] dark:text-[#C9B29F] shrink-0">
                              Full Name
                            </span>
                            <input
                              type="text"
                              required
                              value={profileName}
                              onChange={(e) => setProfileName(e.target.value)}
                              className="form-control form-control-sm w-full sm:w-auto sm:max-w-[240px] text-start text-sm-end fw-bold"
                            />
                          </div>
                          <div className="list-group-item d-flex align-items-center justify-content-between gap-3 px-0 py-2.5">
                            <span className="fw-semibold text-[#6F4E37] dark:text-[#C9B29F] shrink-0">
                              Gmail Address
                            </span>
                            <span className="fw-semibold truncate">
                              {user.email}
                            </span>
                          </div>
                          <div className="list-group-item d-flex align-items-center justify-content-between gap-3 px-0 py-2.5">
                            <span className="fw-semibold text-[#6F4E37] dark:text-[#C9B29F] shrink-0">
                              Academic Level
                            </span>
                            <span className="fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                              {user.academicLevel}
                            </span>
                          </div>
                          <div className="list-group-item d-flex align-items-center justify-content-between gap-3 px-0 py-2.5">
                            <span className="fw-semibold text-[#6F4E37] dark:text-[#C9B29F] shrink-0">
                              Session
                            </span>
                            <span className="font-mono-tabular fw-semibold">
                              {dashboard?.selectedSession.name || '2026/2027'}
                            </span>
                          </div>
                        </div>

                        <button
                          type="submit"
                          className="btn btn-primary w-100 py-2 text-sm"
                        >
                          Update Profile
                        </button>
                      </form>
                    </div>
                  </div>

                  <div className="col-12 col-lg-6">
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-4 space-y-4">
                      <h3 className="h6 fw-bold text-[#2B1810] dark:text-white">
                        Security &amp; Session
                      </h3>

                      <form onSubmit={handleChangePassword} className="space-y-3">
                        <div>
                          <label className="form-label text-xs fw-semibold mb-1">
                            Current Password (if set)
                          </label>
                          <div className="input-group">
                            <input
                              type={showCurrentPassword ? 'text' : 'password'}
                              value={currentPassword}
                              onChange={(e) => setCurrentPassword(e.target.value)}
                              placeholder="Current password"
                              className="form-control border-end-0"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setShowCurrentPassword((prev) => !prev)
                              }
                              className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-start-0 text-[#8C6B53] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] cursor-pointer"
                              aria-label={
                                showCurrentPassword
                                  ? 'Hide current password'
                                  : 'Show current password'
                              }
                            >
                              {showCurrentPassword ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="form-label text-xs fw-semibold mb-1">
                            New Password (min 8 chars, letters &amp; numbers)
                          </label>
                          <div className="input-group">
                            <input
                              type={showNewPassword ? 'text' : 'password'}
                              required
                              minLength={8}
                              value={newPassword}
                              onChange={(e) => setNewPassword(e.target.value)}
                              placeholder="Min 8 chars (letters & numbers)"
                              className="form-control border-end-0"
                            />
                            <button
                              type="button"
                              onClick={() => setShowNewPassword((prev) => !prev)}
                              className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-start-0 text-[#8C6B53] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] cursor-pointer"
                              aria-label={
                                showNewPassword
                                  ? 'Hide new password'
                                  : 'Show new password'
                              }
                            >
                              {showNewPassword ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>
                        <button
                          type="submit"
                          className="btn btn-outline-secondary w-100 py-2 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                        >
                          Update Password
                        </button>
                      </form>

                      <div className="d-grid gap-2">
                        <button
                          type="button"
                          disabled={revokingSessions}
                          onClick={async () => {
                            setRevokingSessions(true);
                            setRevokingSessions(false);
                            onLogout();
                          }}
                          className="btn btn-outline-secondary w-100 py-2 text-xs fw-semibold border-[#D6C3B0] dark:border-[#4A3123]"
                        >
                          {revokingSessions
                            ? 'Revoking All Devices...'
                            : 'Sign Out All Devices'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowLegalTerms(true)}
                          className="btn btn-outline-secondary w-100 py-2 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                        >
                          Legal Terms &amp; No-Refund Policy
                        </button>
                        <button
                          type="button"
                          onClick={onLogout}
                          className="btn btn-outline-danger w-100 py-2.5 text-xs fw-semibold"
                        >
                          Log Out
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Platform Interface Style Card */}
                  <div className="col-12">
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] p-4 p-sm-5">
                      <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3">
                        <div className="d-flex align-items-start gap-3">
                          <div className="d-flex h-11 w-11 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                            <Smartphone className="h-5 w-5" />
                          </div>
                          <div>
                            <h3 className="h6 fw-bold text-[#2B1810] dark:text-white mb-1">
                              App Interface Style
                            </h3>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Active layout:{' '}
                              <strong className="text-[#2B1810] dark:text-white">
                                {platform === 'ios'
                                  ? 'iOS Cupertino (Frosted Apple WebKit)'
                                  : platform === 'android'
                                    ? 'Android Material 3 (Chrome WebAPK)'
                                    : 'Responsive Desktop'}
                              </strong>
                              {preference === 'auto'
                                ? ` · Auto-detected (${detectedPlatform})`
                                : ' · Manual preview'}
                            </p>
                          </div>
                        </div>

                        <div
                          className="grid grid-cols-3 sm:inline-flex gap-1.5 w-full md:w-auto shrink-0"
                          role="group"
                          aria-label="Choose app interface layout"
                        >
                          {(
                            [
                              ['auto', 'Auto'],
                              ['android', 'Android UI'],
                              ['ios', 'iOS UI'],
                            ] as const
                          ).map(([mode, label]) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setPreference(mode)}
                              className={`btn btn-sm px-2.5 px-sm-3 py-2 text-xs fw-semibold whitespace-nowrap min-h-[40px] ${
                                preference === mode
                                  ? 'btn-success'
                                  : 'btn-outline-secondary border-[#E6D9CC] dark:border-[#3D281D]'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Onboarding Modal */}
      <AnimatePresence>
        {user.needsOnboarding && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#120B08]/75 dark:bg-black/85 backdrop-blur-xs ${
              isIOS || isAndroid
                ? 'align-items-end align-items-sm-center p-0 p-sm-3'
                : 'align-items-center p-3'
            }`}
          >
            <motion.form
              initial={
                isIOS || isAndroid
                  ? { opacity: 0, y: 36 }
                  : { opacity: 0, scale: 0.96, y: 10 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                isIOS || isAndroid
                  ? { opacity: 0, y: 32 }
                  : { opacity: 0, scale: 0.96, y: 10 }
              }
              transition={
                isIOS
                  ? { type: 'spring', stiffness: 390, damping: 32 }
                  : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }
              }
              onSubmit={handleOnboardingSubmit}
              className={`card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-lg space-y-3 ${
                isIOS || isAndroid
                  ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]'
                  : ''
              }`}
            >
              {(isIOS || isAndroid) && (
                <div
                  className="d-sm-none mx-auto mb-1 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123]"
                  aria-hidden="true"
                />
              )}
              <div>
                <h2 className="h5 fw-bold text-[#2B1810] dark:text-white">
                  Select Your Academic Level
                </h2>
                <p className="mt-1 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                  Your academic level is saved to your account so you open
                  directly to your courses on every login.
                </p>
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={onboardingName}
                  onChange={(e) => setOnboardingName(e.target.value)}
                  className="form-control"
                />
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Academic Level
                </label>
                <select
                  value={onboardingLevel}
                  onChange={(e) =>
                    setOnboardingLevel(e.target.value as AcademicLevel)
                  }
                  className="form-select"
                >
                  {LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="btn btn-success w-100 py-2.5 text-sm">
                Continue to Dashboard
              </button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== PLATFORM-DISTINCT MOBILE BOTTOM NAVIGATION ==================== */}
      <nav
        aria-label="Student mobile navigation"
        className={`fixed bottom-0 start-0 end-0 z-30 grid grid-cols-5 d-md-none touch-manipulation pb-[calc(0.45rem+env(safe-area-inset-bottom,0px))] ${
          isIOS
            ? 'ios-glass-tabbar pt-1.5 min-h-[60px]'
            : 'android-m3-navbar pt-1.5 min-h-[66px]'
        }`}
      >
        {(
          [
            {
              id: 'dashboard',
              label: 'Home',
              icon: Home,
              active: tab === 'dashboard',
              onClick: () => navigateTo('dashboard'),
            },
            {
              id: 'courses',
              label: 'Courses',
              icon: BookOpen,
              active: tab === 'courses',
              onClick: () => navigateTo('courses', 'courses'),
            },
            {
              id: 'ai-tutor',
              label: 'AI Tutor',
              icon: Bot,
              active: tab === 'ai-tutor',
              onClick: () => navigateTo('ai-tutor'),
            },
            {
              id: 'vault',
              label: 'Vault',
              icon: HardDrive,
              active: tab === 'vault',
              onClick: () => navigateTo('vault'),
            },
            {
              id: 'account',
              label: 'Profile',
              icon: User,
              active:
                tab === 'account' ||
                tab === 'payments' ||
                tab === 'progress' ||
                tab === 'notifications',
              onClick: () => navigateTo('account'),
            },
          ] as const
        ).map((item) => {
          const NavIcon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              aria-current={item.active ? 'page' : undefined}
              className={`position-relative border-0 bg-transparent d-flex flex-column align-items-center justify-content-center w-100 min-w-0 p-1 min-h-[52px] overflow-hidden cursor-pointer ${
                isIOS ? 'gap-0.5 text-[10px]' : 'gap-1 text-[11px]'
              } ${
                item.active
                  ? isIOS
                    ? 'text-[#5C3A21] dark:text-[#D4A373] fw-semibold'
                    : 'text-[#3E2417] dark:text-[#FFFFFF] fw-bold'
                  : 'text-[#8C6B53] dark:text-[#A68B77] fw-medium'
              }`}
            >
              {isIOS ? (
                <>
                  {item.active && (
                    <motion.span
                      layoutId="ios-tab-indicator"
                      transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                      className="position-absolute top-0 h-[2.5px] w-7 rounded-full bg-[#5C3A21] dark:bg-[#D4A373]"
                      aria-hidden="true"
                    />
                  )}
                  <motion.span
                    animate={{ scale: item.active ? 1.08 : 1 }}
                    transition={{ type: 'spring', stiffness: 450, damping: 28 }}
                    className="d-inline-flex"
                  >
                    <NavIcon className="h-[20px] w-[20px]" />
                  </motion.span>
                </>
              ) : (
                <span className="position-relative d-inline-flex align-items-center justify-content-center px-2.5 sm:px-3.5 py-1">
                  {item.active && (
                    <motion.span
                      layoutId="android-m3-nav-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                      className="position-absolute inset-0 rounded-full bg-[#5C3A21]/14 dark:bg-[#D4A373]/22"
                      aria-hidden="true"
                    />
                  )}
                  <NavIcon
                    className={`position-relative h-[19px] w-[19px] ${
                      item.active ? 'text-[#5C3A21] dark:text-[#D4A373]' : ''
                    }`}
                  />
                </span>
              )}
              <span className="truncate max-w-full leading-none px-0.5">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>

      <AnimatePresence>
        {activeLecture && (
          <AudioPlayerBar
            key="student-audio-bar"
            user={user}
            lecture={activeLecture}
            playlist={activePlaylist}
            onSelectLecture={(nextLec) => setActiveLecture(nextLec)}
            onProgressUpdated={handleProgressUpdated}
            onClose={() => setActiveLecture(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {activeVideoLecture && (
          <VideoPlayerModal
            key="student-video-modal"
            user={user}
            lecture={activeVideoLecture}
            onProgressUpdated={handleProgressUpdated}
            onClose={() => setActiveVideoLecture(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {activePdf && (
          <PdfReaderModal
            key="student-pdf-modal"
            pdf={activePdf}
            onClose={() => setActivePdf(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {checkoutCourse && dashboard && (
          <CheckoutModal
            key="student-checkout-modal"
            user={user}
            sessionId={dashboard.selectedSession.id}
            sessionName={dashboard.selectedSession.name}
            academicLevel={dashboard.selectedLevel}
            course={checkoutCourse}
            studentEmail={user.email}
            onSuccess={async () => {
              await loadDashboard(undefined, selectedLevel);
            }}
            onClose={() => setCheckoutCourse(null)}
          />
        )}
      </AnimatePresence>

      {!user.needsOnboarding && tab !== 'ai-tutor' && (
        <FloatingAiChatbot
          user={user}
          selectedLevel={dashboard?.selectedLevel || user.academicLevel}
          selectedSemester={
            activeCourse?.semesterNumber === 2
              ? 2
              : activeCourse?.semesterNumber === 1
                ? 1
                : undefined
          }
          selectedSessionId={dashboard?.selectedSession.id}
          selectedCourseId={activeCourse?.id ?? null}
          selectedCourseLabel={
            activeCourse ? `${activeCourse.courseCode} — ${activeCourse.title}` : null
          }
          hasAudioPlayer={Boolean(activeLecture)}
          isOpen={floatingChatOpen}
          onToggleOpen={setFloatingChatOpen}
        />
      )}

      <AnimatePresence>
        {showLegalTerms && (
          <LegalTermsModal
            key="student-legal-modal"
            onClose={() => setShowLegalTerms(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

interface CourseOfferCardProps {
  course: CourseBlock;
  onOpen: () => void;
  onPay: () => void;
}

const CourseOfferCard: React.FC<CourseOfferCardProps> = ({
  course,
  onOpen,
  onPay,
}) => {
  return (
    <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] p-4 d-flex flex-column justify-content-between gap-3">
      <div className="space-y-2.5">
        <div className="d-flex align-items-start justify-content-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] fw-bold font-mono-tabular text-[#5C3A21] dark:text-[#D4A373] mb-0.5">
              {course.courseCode} · {course.semesterNumber === 2 ? 'Second Semester' : 'First Semester'}
            </p>
            <h3 className="h6 fw-bold text-[#2B1810] dark:text-white mb-0">
              {course.title}
            </h3>
          </div>
          {course.isPaid ? (
            <span className="d-inline-flex align-items-center gap-1 text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] shrink-0">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Unlocked
            </span>
          ) : (
            <span className="font-mono-tabular text-xs fw-bold text-[#2B1810] dark:text-white shrink-0">
              ₦{course.priceNgn.toLocaleString()}
            </span>
          )}
        </div>

        {course.description && (
          <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] lh-base mb-0">
            {course.description}
          </p>
        )}

        <div className="d-flex flex-wrap gap-3 text-[11px] text-[#8C6B53] dark:text-[#A68B77] pt-1">
          <span className="d-inline-flex align-items-center gap-1">
            <Headphones className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
            {course.audioCount ?? course.lectureCount} audio{(course.audioCount ?? course.lectureCount) === 1 ? '' : 's'}
          </span>
          {(course.videoCount ?? 0) > 0 && (
            <span className="d-inline-flex align-items-center gap-1">
              <Video className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
              {course.videoCount} video{course.videoCount === 1 ? '' : 's'}
            </span>
          )}
          <span className="d-inline-flex align-items-center gap-1">
            <FileText className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
            {course.pdfCount} note{course.pdfCount === 1 ? '' : 's'}
          </span>
          <span className="d-inline-flex align-items-center gap-1">
            <Clock className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
            {formatDuration(course.totalDurationSeconds)}
          </span>
        </div>
      </div>

      <div className="pt-2 border-top border-[#E6D9CC] dark:border-[#3D281D] d-flex flex-wrap align-items-center justify-content-between gap-2">
        {course.isPaid ? (
          <button
            type="button"
            onClick={onOpen}
            className="btn btn-primary btn-sm w-100 py-2 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[42px]"
          >
            Open Lectures &amp; Notes
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={!course.isActive}
              onClick={onPay}
              className="btn btn-success btn-sm flex-grow-1 py-2 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[42px]"
            >
              <CreditCard className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {course.isActive
                  ? `Pay ₦${course.priceNgn.toLocaleString()}`
                  : 'Not Activated'}
              </span>
            </button>
            <button
              type="button"
              onClick={onOpen}
              className="btn btn-outline-secondary btn-sm py-2 px-3 text-xs border-[#E6D9CC] dark:border-[#3D281D] min-h-[42px] shrink-0"
            >
              Outline
            </button>
          </>
        )}
      </div>
    </div>
  );
};
