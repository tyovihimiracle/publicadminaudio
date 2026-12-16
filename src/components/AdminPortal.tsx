import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  BookOpen,
  Bot,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  CreditCard,
  Edit3,
  FileText,
  Film,
  GraduationCap,
  Headphones,
  Image as ImageIcon,
  LayoutDashboard,
  LogOut,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Sun,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { apiFetch } from '../lib/api';
import { auth } from '../lib/firebase';
import {
  type StudentRow,
  broadcastAdminNotificationInFirestore,
  createAdminCourseInFirestore,
  createAdminLectureInFirestore,
  createAdminPdfInFirestore,
  createAdminSessionInFirestore,
  deleteAdminCourseInFirestore,
  deleteAdminLectureInFirestore,
  deleteAdminPdfInFirestore,
  deleteAdminStudentInFirestore,
  getAdminCoursesData,
  getAdminLecturesForCourse,
  getAdminOverviewData,
  getAdminPaymentsData,
  getAdminPdfsForCourse,
  getAdminStudentsData,
  graduateEveryoneAndPromoteInFirestore,
  grantStudentCourseAccessInFirestore,
  inspectAdminStudentInFirestore,
  removeMissingLecturesInFirestore,
  reorderAdminCoursesInFirestore,
  reorderAdminLecturesInFirestore,
  resetAdminTotalRevenueInFirestore,
  resolveLectureAudioBlob,
  updateAdminCourseInFirestore,
  updateAdminLectureInFirestore,
  uploadMediaChunksToFirestore,
} from '../lib/firestoreDb';
import { formatBytes, formatDuration } from '../lib/offlineAudioVault';
import type {
  AcademicSession,
  AdminOverviewPayload,
  CourseRow,
  LectureItem,
  PaymentRecord,
  PdfMaterialItem,
  UserProfile,
} from '../types';
import { AdminTextbooksPanel } from './AdminTextbooksPanel';
import { AudioPlayerBar } from './AudioPlayerBar';
import { GesLogo } from './GesLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { PdfReaderModal } from './PdfReaderModal';
import { VideoPlayerModal } from './VideoPlayerModal';

interface AdminPortalProps {
  user: UserProfile;
  darkMode: boolean;
  onToggleDark: () => void;
  onLogout: () => void;
}

const LEVELS = ['100 Level', '200 Level', '300 Level', '400 Level'] as const;

type AdminSection =
  | 'overview'
  | 'students'
  | 'courses'
  | 'textbooks'
  | 'payments'
  | 'promotion';

export const AdminPortal: React.FC<AdminPortalProps> = ({
  user,
  darkMode,
  onToggleDark,
  onLogout,
}) => {
  const {
    platform,
    detectedPlatform,
    preference,
    isIOS,
    isAndroid,
    setPreference,
  } = useDevicePlatform();

  const [initialAdminNav] = useState<{
    section: AdminSection;
    selectedSessionId: number;
    selectedLevel: string;
    selectedCourseId: number | null;
    courseViewMode: 'list' | 'manage';
  }>(() => {
    try {
      const raw = sessionStorage.getItem('ges_admin_nav_state');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const validSections: AdminSection[] = [
          'overview',
          'students',
          'courses',
          'textbooks',
          'payments',
          'promotion',
        ];
        const section = validSections.includes(parsed.section as AdminSection)
          ? (parsed.section as AdminSection)
          : 'overview';
        const selectedSessionId =
          typeof parsed.selectedSessionId === 'number' &&
          parsed.selectedSessionId > 0
            ? parsed.selectedSessionId
            : 0;
        const selectedLevel = LEVELS.includes(
          parsed.selectedLevel as (typeof LEVELS)[number]
        )
          ? (parsed.selectedLevel as string)
          : '100 Level';
        const selectedCourseId =
          typeof parsed.selectedCourseId === 'number' &&
          parsed.selectedCourseId > 0
            ? parsed.selectedCourseId
            : null;
        const courseViewMode =
          parsed.courseViewMode === 'manage' && selectedCourseId !== null
            ? 'manage'
            : 'list';
        return {
          section,
          selectedSessionId,
          selectedLevel,
          selectedCourseId,
          courseViewMode,
        };
      }
    } catch {
      // ignore storage errors
    }
    return {
      section: 'overview',
      selectedSessionId: 0,
      selectedLevel: '100 Level',
      selectedCourseId: null,
      courseViewMode: 'list',
    };
  });

  const [section, setSection] = useState<AdminSection>(initialAdminNav.section);
  const [sectionHistory, setSectionHistory] = useState<AdminSection[]>([]);

  const [overview, setOverview] = useState<AdminOverviewPayload | null>(null);
  const [sessions, setSessions] = useState<AcademicSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<number>(
    initialAdminNav.selectedSessionId
  );
  const [selectedLevel, setSelectedLevel] = useState<string>(
    initialAdminNav.selectedLevel
  );
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(
    initialAdminNav.selectedCourseId
  );
  const [courseViewMode, setCourseViewMode] = useState<'list' | 'manage'>(
    initialAdminNav.courseViewMode
  );
  const [adminSemesterFilter, setAdminSemesterFilter] = useState<'all' | 1 | 2>('all');
  const [managePriceInput, setManagePriceInput] = useState('');
  const [savingManagePrice, setSavingManagePrice] = useState(false);

  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [allSessionCourses, setAllSessionCourses] = useState<CourseRow[]>([]);
  const [lectures, setLectures] = useState<LectureItem[]>([]);
  const [pdfs, setPdfs] = useState<PdfMaterialItem[]>([]);
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);

  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add / Edit Course state
  const [newCourseCode, setNewCourseCode] = useState('');
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseDesc, setNewCourseDesc] = useState('');
  const [newCoursePrice, setNewCoursePrice] = useState('1500');
  const [newCourseSemester, setNewCourseSemester] = useState<1 | 2>(1);
  const [newCourseActive, setNewCourseActive] = useState(true);
  const [creatingCourse, setCreatingCourse] = useState(false);

  const [editingCourse, setEditingCourse] = useState<CourseRow | null>(null);
  const [savingCourseEdit, setSavingCourseEdit] = useState(false);
  const [confirmDeleteCourseId, setConfirmDeleteCourseId] = useState<number | null>(null);

  // Sessions & Promotion state
  const [newSessionName, setNewSessionName] = useState('');
  const [gradTargetSession, setGradTargetSession] = useState('');
  const [graduating, setGraduating] = useState(false);

  // Upload Audio/Video & Lecture Notes state (per selected course)
  const [lecCourseCode, setLecCourseCode] = useState('PAD 101');
  const [lecTitle, setLecTitle] = useState('');
  const [lecDesc, setLecDesc] = useState('');
  const [lecDuration, setLecDuration] = useState('180');
  const [lecMediaMode, setLecMediaMode] = useState<'audio' | 'video' | 'both'>('audio');
  const [lecAllowOffline, setLecAllowOffline] = useState(true);
  const [lecFile, setLecFile] = useState<File | null>(null);
  const [lecVideoFile, setLecVideoFile] = useState<File | null>(null);
  const [editLecFile, setEditLecFile] = useState<File | null>(null);
  const [editLecVideoFile, setEditLecVideoFile] = useState<File | null>(null);
  const [editLecClearAudio, setEditLecClearAudio] = useState(false);
  const [editLecClearVideo, setEditLecClearVideo] = useState(false);
  const [lecOptionalPdf, setLecOptionalPdf] = useState<File | null>(null);
  const [uploadingLecture, setUploadingLecture] = useState(false);
  const [lectureUploadPct, setLectureUploadPct] = useState(0);
  const [savingLectureEdit, setSavingLectureEdit] = useState(false);
  const [editLectureUploadPct, setEditLectureUploadPct] = useState(0);
  const [removingMissingLectures, setRemovingMissingLectures] = useState(false);
  const [transcribingLectureId, setTranscribingLectureId] = useState<number | null>(null);
  const [confirmRemoveMissing, setConfirmRemoveMissing] = useState(false);
  const [editingLecture, setEditingLecture] = useState<LectureItem | null>(null);
  const [previewLecture, setPreviewLecture] = useState<LectureItem | null>(null);
  const [previewVideoLecture, setPreviewVideoLecture] = useState<LectureItem | null>(null);

  const [pdfTitle, setPdfTitle] = useState('');
  const [pdfCategory, setPdfCategory] = useState('Lecture Note');
  const [pdfLectureId, setPdfLectureId] = useState('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [pdfUploadPct, setPdfUploadPct] = useState(0);
  const [previewPdf, setPreviewPdf] = useState<PdfMaterialItem | null>(null);

  const lecFileInputRef = useRef<HTMLInputElement | null>(null);
  const lecVideoInputRef = useRef<HTMLInputElement | null>(null);
  const lecOptPdfInputRef = useRef<HTMLInputElement | null>(null);
  const pdfFileInputRef = useRef<HTMLInputElement | null>(null);
  const editLecFileInputRef = useRef<HTMLInputElement | null>(null);
  const editLecVideoInputRef = useRef<HTMLInputElement | null>(null);

  // Students inspect & broadcast notifications
  const [studentSearch, setStudentSearch] = useState('');
  const [studentLevelFilter, setStudentLevelFilter] = useState('ALL');
  const [inspectedStudent, setInspectedStudent] = useState<{
    student: UserProfile;
    payments: PaymentRecord[];
    progress: Array<{
      lectureId: number;
      status: string;
      positionSeconds: number;
      topicTitle: string;
      academicLevel: string;
      semesterNumber: number;
    }>;
  } | null>(null);
  const [issuedResetCode, setIssuedResetCode] = useState<string | null>(null);
  const [grantCourseId, setGrantCourseId] = useState('');
  const [confirmDeleteStudentId, setConfirmDeleteStudentId] = useState<number | null>(null);
  const [deletingStudentId, setDeletingStudentId] = useState<number | null>(null);
  const [confirmDeleteModalStudent, setConfirmDeleteModalStudent] = useState(false);
  const [paymentsTotalRevenueNgn, setPaymentsTotalRevenueNgn] = useState<number | null>(null);
  const [revenueResetAt, setRevenueResetAt] = useState<string | null>(null);
  const [confirmResetRevenueModal, setConfirmResetRevenueModal] = useState(false);
  const [resettingRevenue, setResettingRevenue] = useState(false);

  const [notifTargetLevel, setNotifTargetLevel] = useState('ALL');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifMessage, setNotifMessage] = useState('');
  const [paymentSearch, setPaymentSearch] = useState('');
  const [adminCourseSearchInput, setAdminCourseSearchInput] = useState('');
  const [adminCourseSearch, setAdminCourseSearch] = useState('');

  const loadOverview = useCallback(async () => {
    try {
      const data = await getAdminOverviewData();
      setOverview(data);
      setSessions(data.sessions);
      if (!selectedSessionId && data.currentSession) {
        setSelectedSessionId(data.currentSession.id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to load admin overview.'
      );
    }
  }, [selectedSessionId]);

  const loadCourses = useCallback(
    async (sessId: number, lvl?: string) => {
      if (!sessId) return [];
      const list = await getAdminCoursesData(sessId, lvl);
      setCourses(list);
      return list;
    },
    []
  );

  const loadAllSessionCourses = useCallback(async (sessId: number) => {
    if (!sessId) return [];
    const list = await getAdminCoursesData(sessId);
    setAllSessionCourses(list || []);
    return list || [];
  }, []);

  const activeCourse = useMemo(() => {
    if (courses.length === 0) return null;
    if (selectedCourseId) {
      const match = courses.find((c) => c.id === selectedCourseId);
      if (match) return match;
    }
    return courses[0] || null;
  }, [courses, selectedCourseId]);

  const filteredAdminCourses = useMemo(() => {
    const q = adminCourseSearch.trim().toLowerCase();
    const compactQ = q.replace(/\s+/g, '');
    return courses.filter((c) => {
      if (
        adminSemesterFilter !== 'all' &&
        c.semesterNumber !== adminSemesterFilter
      ) {
        return false;
      }
      if (!q) return true;
      const code = c.courseCode.toLowerCase();
      const title = c.title.toLowerCase();
      const desc = c.description.toLowerCase();
      return (
        code.includes(q) ||
        code.replace(/\s+/g, '').includes(compactQ) ||
        title.includes(q) ||
        desc.includes(q)
      );
    });
  }, [courses, adminCourseSearch, adminSemesterFilter]);

  const handleAdminCourseSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAdminCourseSearch(adminCourseSearchInput.trim());
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleClearAdminCourseSearch = () => {
    setAdminCourseSearchInput('');
    setAdminCourseSearch('');
  };

  useEffect(() => {
    if (activeCourse) {
      setLecCourseCode(activeCourse.courseCode);
      setManagePriceInput(String(activeCourse.priceNgn));
      if (selectedCourseId !== activeCourse.id) {
        setSelectedCourseId(activeCourse.id);
      }
    }
  }, [activeCourse, selectedCourseId]);

  const openCourseManager = useCallback((courseId: number) => {
    setSelectedCourseId(courseId);
    setCourseViewMode('manage');
    setConfirmDeleteCourseId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const loadLecturesForCourse = useCallback(async (courseId: number | null) => {
    if (!courseId) {
      setLectures([]);
      return;
    }
    const list = await getAdminLecturesForCourse(courseId);
    setLectures(list);
  }, []);

  const loadPdfsForCourse = useCallback(async (courseId: number | null) => {
    if (!courseId) {
      setPdfs([]);
      return;
    }
    const list = await getAdminPdfsForCourse(courseId);
    setPdfs(list);
  }, []);

  const loadStudents = useCallback(async () => {
    const list = await getAdminStudentsData(studentSearch, studentLevelFilter);
    setStudents(list);
  }, [studentSearch, studentLevelFilter]);

  const loadPayments = useCallback(async () => {
    const res = await getAdminPaymentsData();
    setPayments(res.payments);
    setPaymentsTotalRevenueNgn(res.totalRevenueNgn);
    setRevenueResetAt(res.revenueResetAt);
  }, []);

  useEffect(() => {
    void loadOverview();
    void loadPayments();
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        'ges_admin_nav_state',
        JSON.stringify({
          section,
          selectedSessionId,
          selectedLevel,
          selectedCourseId,
          courseViewMode,
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [section, selectedSessionId, selectedLevel, selectedCourseId, courseViewMode]);

  useEffect(() => {
    if (!selectedSessionId) return;
    if (section === 'courses') {
      void loadCourses(selectedSessionId, selectedLevel);
    }
    if (section === 'students') {
      void loadStudents();
      void loadAllSessionCourses(selectedSessionId);
    }
    if (section === 'payments' || section === 'overview') {
      void loadPayments();
    }
  }, [
    section,
    selectedSessionId,
    selectedLevel,
    loadCourses,
    loadAllSessionCourses,
    loadStudents,
    loadPayments,
  ]);

  useEffect(() => {
    if (section !== 'courses') return;
    void loadLecturesForCourse(activeCourse?.id ?? null);
    void loadPdfsForCourse(activeCourse?.id ?? null);
  }, [section, activeCourse?.id, loadLecturesForCourse, loadPdfsForCourse]);

  // Course & Semester CRUD handlers
  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingCourse || !selectedSessionId) return;
    setErrorMsg(null);
    setBannerMsg(null);

    if (!newCourseCode.trim() || !newCourseTitle.trim()) {
      setErrorMsg('Please enter both a Course Code and a Course Title.');
      return;
    }

    const parsedPrice = Math.max(0, Math.floor(Number(newCoursePrice || 1500)));
    if (isNaN(parsedPrice)) {
      setErrorMsg('Please enter a valid course price in Naira.');
      return;
    }

    setCreatingCourse(true);
    try {
      const course = await createAdminCourseInFirestore({
        sessionId: selectedSessionId,
        academicLevel: selectedLevel,
        semesterNumber: newCourseSemester === 2 ? 2 : 1,
        courseCode: newCourseCode.trim(),
        title: newCourseTitle.trim(),
        description: newCourseDesc.trim(),
        priceNgn: parsedPrice,
        isActive: newCourseActive,
      });
      setNewCourseCode('');
      setNewCourseTitle('');
      setNewCourseDesc('');
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setSelectedCourseId(course.id);
      setBannerMsg(
        `Added ${course.courseCode} — ${course.title} (₦${course.priceNgn.toLocaleString()}) under ${selectedLevel}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to add course.'
      );
    } finally {
      setCreatingCourse(false);
    }
  };

  const handleToggleCourseActive = async (course: CourseRow) => {
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await updateAdminCourseInFirestore(course.id, {
        isActive: !course.isActive,
      });
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setBannerMsg(
        `${course.courseCode} (${course.academicLevel}) is now ${
          !course.isActive ? 'Open for Payment' : 'Inactive'
        }.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update course status.'
      );
    }
  };

  const handleSaveManagePrice = async () => {
    if (!activeCourse || savingManagePrice) return;
    const parsedPrice = Math.max(0, Math.floor(Number(managePriceInput)));
    if (isNaN(parsedPrice)) {
      setErrorMsg('Please enter a valid course price in Naira.');
      return;
    }
    setSavingManagePrice(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await updateAdminCourseInFirestore(activeCourse.id, {
        priceNgn: parsedPrice,
      });
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setBannerMsg(
        `Updated ${activeCourse.courseCode} price to ₦${parsedPrice.toLocaleString()}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update course price.'
      );
    } finally {
      setSavingManagePrice(false);
    }
  };

  const handleSaveCourseEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCourse || savingCourseEdit) return;
    const parsedPrice = Math.max(0, Math.floor(Number(editingCourse.priceNgn)));
    if (isNaN(parsedPrice)) {
      setErrorMsg('Please enter a valid course price in Naira.');
      return;
    }
    setSavingCourseEdit(true);
    setErrorMsg(null);
    try {
      await updateAdminCourseInFirestore(editingCourse.id, {
        courseCode: editingCourse.courseCode.trim(),
        title: editingCourse.title.trim(),
        description: editingCourse.description.trim(),
        priceNgn: parsedPrice,
        semesterNumber: editingCourse.semesterNumber === 2 ? 2 : 1,
        isActive: editingCourse.isActive,
      });
      setEditingCourse(null);
      await loadCourses(selectedSessionId, selectedLevel);
      await loadLecturesForCourse(activeCourse?.id ?? null);
      await loadOverview();
      setBannerMsg('Course details updated.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update course.'
      );
    } finally {
      setSavingCourseEdit(false);
    }
  };

  const handleMoveCourse = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= courses.length) return;
    const reordered = [...courses];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    setCourses(reordered);
    try {
      await reorderAdminCoursesInFirestore(reordered.map((c) => c.id));
      await loadCourses(selectedSessionId, selectedLevel);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reorder courses.');
    }
  };

  const handleDeleteCourse = async (courseId: number) => {
    setErrorMsg(null);
    try {
      await deleteAdminCourseInFirestore(courseId);
      setConfirmDeleteCourseId(null);
      if (selectedCourseId === courseId) {
        setSelectedCourseId(null);
        setCourseViewMode('list');
      }
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setBannerMsg('Course and its uploaded materials deleted.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete course.');
    }
  };

  // Sessions & Promotion handlers
  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const session = await createAdminSessionInFirestore(newSessionName, true);
      setNewSessionName('');
      await loadOverview();
      setSelectedSessionId(session.id);
      await loadCourses(session.id, selectedLevel);
      await loadAllSessionCourses(session.id);
      setBannerMsg(`Academic session ${session.name} created and activated.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to create session.'
      );
    }
  };

  const handleGraduateEveryone = async () => {
    setGraduating(true);
    setErrorMsg(null);
    try {
      const res = await graduateEveryoneAndPromoteInFirestore(
        gradTargetSession.trim() || undefined
      );
      setGradTargetSession('');
      setSelectedSessionId(res.session.id);
      await loadOverview();
      setBannerMsg(
        `Academic promotion complete (${res.session.name}): ${res.summary.promotedTo200} to 200L, ${res.summary.promotedTo300} to 300L, ${res.summary.promotedTo400} to 400L, and ${res.summary.graduated} graduated.`
      );
      navigateSection('overview');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Bulk promotion failed.'
      );
    } finally {
      setGraduating(false);
    }
  };

  // Lectures & Lecture Notes handlers (scoped to activeCourse)
  const handleUploadLecture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadingLecture) return;
    setErrorMsg(null);
    setBannerMsg(null);
    if (!activeCourse) {
      setErrorMsg('Please select or create a course first.');
      return;
    }

    const wantsAudio = lecMediaMode === 'audio' || lecMediaMode === 'both';
    const wantsVideo = lecMediaMode === 'video' || lecMediaMode === 'both';

    if (wantsAudio && !lecFile) {
      setErrorMsg('Please select an audio file (.mp3, .wav, .m4a, .ogg).');
      return;
    }
    if (wantsVideo && !lecVideoFile) {
      setErrorMsg('Please select a video file (.mp4, .webm, .mov, .m4v, .mkv).');
      return;
    }

    setUploadingLecture(true);
    setLectureUploadPct(1);
    try {
      const stages =
        (wantsAudio ? 1 : 0) + (wantsVideo ? 1 : 0) + (lecOptionalPdf ? 1 : 0);
      let completedStages = 0;
      const updateStagePct = (pct: number) => {
        const overall = Math.round(((completedStages + pct / 100) / Math.max(1, stages)) * 100);
        setLectureUploadPct(Math.max(1, Math.min(99, overall)));
      };

      let audioMeta: { fileName: string; sizeBytes: number; mimeType: string } | null = null;
      if (wantsAudio && lecFile) {
        audioMeta = await uploadMediaChunksToFirestore(
          lecFile,
          'audio',
          String(activeCourse.id),
          updateStagePct
        );
        completedStages++;
      }

      let videoMeta: { fileName: string; sizeBytes: number; mimeType: string } | null = null;
      if (wantsVideo && lecVideoFile) {
        videoMeta = await uploadMediaChunksToFirestore(
          lecVideoFile,
          'video',
          String(activeCourse.id),
          updateStagePct
        );
        completedStages++;
      }

      const uploaded = await createAdminLectureInFirestore({
        sessionId: selectedSessionId,
        courseId: activeCourse.id,
        academicLevel: activeCourse.academicLevel,
        semesterNumber: activeCourse.semesterNumber === 2 ? 2 : 1,
        courseCode: lecCourseCode || activeCourse.courseCode,
        topicTitle: lecTitle,
        description: lecDesc,
        durationSeconds: Number(lecDuration || 0),
        allowOfflineDownload: wantsAudio ? lecAllowOffline : false,
        audioFileName: audioMeta?.fileName ?? null,
        audioMimeType: audioMeta?.mimeType,
        audioSizeBytes: audioMeta?.sizeBytes,
        videoFileName: videoMeta?.fileName ?? null,
        videoMimeType: videoMeta?.mimeType,
        videoSizeBytes: videoMeta?.sizeBytes,
      });

      if (lecOptionalPdf) {
        const uploadedPdf = await uploadMediaChunksToFirestore(
          lecOptionalPdf,
          'pdf',
          String(activeCourse.id),
          updateStagePct
        );
        completedStages++;
        await createAdminPdfInFirestore({
          sessionId: selectedSessionId,
          courseId: activeCourse.id,
          academicLevel: activeCourse.academicLevel,
          semesterNumber: activeCourse.semesterNumber === 2 ? 2 : 1,
          title: `${lecTitle} (Lecture Note)`,
          category: 'Lecture Note',
          lectureId: uploaded.id,
          fileName: uploadedPdf.fileName,
          fileSizeBytes: uploadedPdf.sizeBytes,
        });
      }

      setLecTitle('');
      setLecDesc('');
      setLecFile(null);
      setLecVideoFile(null);
      setLecOptionalPdf(null);
      if (lecFileInputRef.current) lecFileInputRef.current.value = '';
      if (lecVideoInputRef.current) lecVideoInputRef.current.value = '';
      if (lecOptPdfInputRef.current) lecOptPdfInputRef.current.value = '';
      await loadLecturesForCourse(activeCourse.id);
      await loadPdfsForCourse(activeCourse.id);
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      const formatLabel =
        lecMediaMode === 'both'
          ? 'Audio & Video lecture'
          : lecMediaMode === 'video'
            ? 'Video lecture'
            : 'Audio lecture';
      setBannerMsg(
        lecOptionalPdf
          ? `${formatLabel} and attached lecture note uploaded to ${activeCourse.courseCode}.`
          : `${formatLabel} uploaded to ${activeCourse.courseCode}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to upload lecture.'
      );
    } finally {
      setUploadingLecture(false);
      setLectureUploadPct(0);
    }
  };

  const handleSaveLectureEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLecture || savingLectureEdit) return;

    const willHaveAudio = Boolean(
      editLecFile || (editingLecture.hasAudio !== false && !editLecClearAudio)
    );
    const willHaveVideo = Boolean(
      editLecVideoFile || (editingLecture.hasVideo && !editLecClearVideo)
    );
    if (!willHaveAudio && !willHaveVideo) {
      setErrorMsg('Each lecture must keep at least an audio file or a video file.');
      return;
    }

    setSavingLectureEdit(true);
    setEditLectureUploadPct(editLecFile || editLecVideoFile ? 1 : 0);
    setErrorMsg(null);
    try {
      const stages = (editLecFile ? 1 : 0) + (editLecVideoFile ? 1 : 0);
      let completedStages = 0;
      const updatePct = (pct: number) => {
        if (stages === 0) return;
        setEditLectureUploadPct(
          Math.max(1, Math.min(99, Math.round(((completedStages + pct / 100) / stages) * 100)))
        );
      };

      const targetCourseId = String(editingLecture.courseId || activeCourse?.id || '');

      let audioMeta: { fileName: string; sizeBytes: number; mimeType: string } | null = null;
      if (editLecFile) {
        audioMeta = await uploadMediaChunksToFirestore(
          editLecFile,
          'audio',
          targetCourseId,
          updatePct
        );
        completedStages++;
      }

      let videoMeta: { fileName: string; sizeBytes: number; mimeType: string } | null = null;
      if (editLecVideoFile) {
        videoMeta = await uploadMediaChunksToFirestore(
          editLecVideoFile,
          'video',
          targetCourseId,
          updatePct
        );
        completedStages++;
      }

      await updateAdminLectureInFirestore(editingLecture.id, {
        courseCode: editingLecture.courseCode,
        topicTitle: editingLecture.topicTitle,
        description: editingLecture.description,
        durationSeconds: Number(editingLecture.durationSeconds || 0),
        allowOfflineDownload: Boolean(editingLecture.allowOfflineDownload),
        ...(audioMeta
          ? {
              audioFileName: audioMeta.fileName,
              audioMimeType: audioMeta.mimeType,
              audioSizeBytes: audioMeta.sizeBytes,
            }
          : {}),
        ...(videoMeta
          ? {
              videoFileName: videoMeta.fileName,
              videoMimeType: videoMeta.mimeType,
              videoSizeBytes: videoMeta.sizeBytes,
            }
          : {}),
        clearAudio: editLecClearAudio && !audioMeta,
        clearVideo: editLecClearVideo && !videoMeta,
      });

      setEditingLecture(null);
      setEditLecFile(null);
      setEditLecVideoFile(null);
      setEditLecClearAudio(false);
      setEditLecClearVideo(false);
      if (editLecFileInputRef.current) editLecFileInputRef.current.value = '';
      if (editLecVideoInputRef.current) editLecVideoInputRef.current.value = '';
      await loadLecturesForCourse(activeCourse?.id ?? null);
      await loadCourses(selectedSessionId, selectedLevel);
      setBannerMsg(
        audioMeta || videoMeta
          ? 'Lecture media updated and saved.'
          : 'Topic updated successfully.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update topic.'
      );
    } finally {
      setSavingLectureEdit(false);
      setEditLectureUploadPct(0);
    }
  };

  const handleMoveLecture = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= lectures.length) return;
    const reordered = [...lectures];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    setLectures(reordered);
    await reorderAdminLecturesInFirestore(reordered.map((l) => l.id));
    await loadLecturesForCourse(activeCourse?.id ?? null);
  };

  const handleDeleteLecture = async (id: number) => {
    await deleteAdminLectureInFirestore(id);
    await loadLecturesForCourse(activeCourse?.id ?? null);
    await loadCourses(selectedSessionId, selectedLevel);
    await loadOverview();
  };

  const handleTranscribeLecture = async (lec: LectureItem) => {
    if (transcribingLectureId !== null) return;
    setTranscribingLectureId(lec.id);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const { blob, mimeType } = await resolveLectureAudioBlob(lec);
      const fd = new FormData();
      fd.append('audio', blob, `lecture_${lec.id}.audio`);
      fd.append('courseCode', lec.courseCode);
      fd.append('topicTitle', lec.topicTitle);
      fd.append('mimeType', mimeType || lec.audioMimeType || 'audio/mpeg');

      const res = await apiFetch<{ transcriptText: string }>(
        '/api/admin/lectures/transcribe',
        {
          method: 'POST',
          timeoutMs: 90_000,
          body: fd,
        }
      );

      if (res.transcriptText) {
        await updateAdminLectureInFirestore(lec.id, {
          transcriptText: res.transcriptText,
        });
      }
      await loadLecturesForCourse(activeCourse?.id ?? null);
      await loadOverview();
      setBannerMsg(
        `AI finished listening to "${lec.topicTitle}". It is now ready for the AI Study Tutor.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to listen to and transcribe this audio lecture right now.'
      );
    } finally {
      setTranscribingLectureId(null);
    }
  };

  const handleRemoveMissingLectures = async () => {
    if (removingMissingLectures || !selectedSessionId) return;
    setRemovingMissingLectures(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const deletedCount = await removeMissingLecturesInFirestore(
        selectedSessionId,
        selectedLevel
      );
      setConfirmRemoveMissing(false);
      await loadLecturesForCourse(activeCourse?.id ?? null);
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setBannerMsg(
        deletedCount > 0
          ? `Removed ${deletedCount} lecture entry(s) with missing media files.`
          : 'No missing media entries found.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to remove missing lectures.'
      );
    } finally {
      setRemovingMissingLectures(false);
    }
  };

  const handleUploadPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadingPdf || !activeCourse) return;
    setErrorMsg(null);
    if (!pdfFile) {
      setErrorMsg('Please select a PDF file (.pdf).');
      return;
    }

    setUploadingPdf(true);
    setPdfUploadPct(1);
    try {
      const uploadedPdf = await uploadMediaChunksToFirestore(
        pdfFile,
        'pdf',
        String(activeCourse.id),
        (pct) => {
          setPdfUploadPct(pct);
        }
      );
      await createAdminPdfInFirestore({
        sessionId: selectedSessionId,
        courseId: activeCourse.id,
        academicLevel: activeCourse.academicLevel,
        semesterNumber: activeCourse.semesterNumber === 2 ? 2 : 1,
        title: pdfTitle,
        category: pdfCategory,
        lectureId: pdfLectureId ? Number(pdfLectureId) : null,
        fileName: uploadedPdf.fileName,
        fileSizeBytes: uploadedPdf.sizeBytes,
      });
      setPdfTitle('');
      setPdfFile(null);
      if (pdfFileInputRef.current) pdfFileInputRef.current.value = '';
      await loadPdfsForCourse(activeCourse.id);
      await loadCourses(selectedSessionId, selectedLevel);
      await loadOverview();
      setBannerMsg(`Lecture note uploaded to ${activeCourse.courseCode}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to upload lecture note PDF.'
      );
    } finally {
      setUploadingPdf(false);
      setPdfUploadPct(0);
    }
  };

  const handleInspectStudent = async (studentUid: string) => {
    setIssuedResetCode(null);
    setConfirmDeleteModalStudent(false);
    const data = await inspectAdminStudentInFirestore(studentUid);
    setInspectedStudent(data);
    const targetSessId =
      selectedSessionId ||
      overview?.currentSession?.id ||
      data?.student.currentSessionId ||
      sessions[0]?.id;
    let pool = allSessionCourses;
    if (pool.length === 0 && targetSessId) {
      pool = await loadAllSessionCourses(targetSessId);
    }
    const matchingLevelCourse = pool.find(
      (c) => c.academicLevel === data?.student.academicLevel
    );
    const defaultCourse = matchingLevelCourse || pool[0];
    setGrantCourseId(defaultCourse ? String(defaultCourse.id) : '');
  };

  const handleDeleteStudent = async (
    studentUid: string,
    studentId: number,
    studentName: string
  ) => {
    setDeletingStudentId(studentId);
    setErrorMsg(null);
    try {
      await deleteAdminStudentInFirestore(studentUid);
      setConfirmDeleteStudentId(null);
      setConfirmDeleteModalStudent(false);
      if (inspectedStudent?.student.uid === studentUid) {
        setInspectedStudent(null);
      }
      await Promise.all([loadStudents(), loadOverview(), loadPayments()]);
      setBannerMsg(`Student "${studentName}" has been deleted.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to delete student account.'
      );
    } finally {
      setDeletingStudentId(null);
    }
  };

  const handleResetTotalRevenue = async () => {
    setResettingRevenue(true);
    setErrorMsg(null);
    try {
      const res = await resetAdminTotalRevenueInFirestore();
      setPaymentsTotalRevenueNgn(res.totalRevenueNgn);
      setRevenueResetAt(res.revenueResetAt);
      setConfirmResetRevenueModal(false);
      await Promise.all([loadOverview(), loadPayments()]);
      setBannerMsg(
        'Total Revenue has been reset to ₦0. Existing students keep their unlocked courses.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to reset Total Revenue.'
      );
    } finally {
      setResettingRevenue(false);
    }
  };

  const handleBroadcastNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const sentCount = await broadcastAdminNotificationInFirestore({
        targetLevel: notifTargetLevel,
        title: notifTitle,
        message: notifMessage,
      });
      setNotifTitle('');
      setNotifMessage('');
      setBannerMsg(`Academic notification sent to ${sentCount} students.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to send notification.'
      );
    }
  };

  const filteredPayments = payments.filter((p) => {
    if (!paymentSearch.trim()) return true;
    const q = paymentSearch.toLowerCase();
    return (
      p.reference.toLowerCase().includes(q) ||
      (p.studentName || '').toLowerCase().includes(q) ||
      (p.studentEmail || '').toLowerCase().includes(q) ||
      (p.courseCode || '').toLowerCase().includes(q) ||
      (p.courseTitle || '').toLowerCase().includes(q)
    );
  });

  const navItems: {
    id: AdminSection;
    label: string;
    mobileLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'overview', label: 'Dashboard', mobileLabel: 'Dashboard', icon: LayoutDashboard },
    { id: 'students', label: 'Students', mobileLabel: 'Students', icon: Users },
    { id: 'courses', label: 'Levels & Courses', mobileLabel: 'Courses', icon: BookOpen },
    { id: 'textbooks', label: 'AI Textbooks', mobileLabel: 'AI Books', icon: ImageIcon },
    { id: 'payments', label: 'Payments', mobileLabel: 'Payments', icon: CreditCard },
    { id: 'promotion', label: 'Promotion', mobileLabel: 'Promotion', icon: GraduationCap },
  ];

  const navigateSection = useCallback(
    (next: AdminSection) => {
      if (next === 'courses') {
        if (section === 'courses' && courseViewMode === 'manage') {
          setCourseViewMode('list');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        setCourseViewMode('list');
      }
      if (next === section) return;
      setSectionHistory((prev) => [...prev.slice(-29), section]);
      setSection(next);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [section, courseViewMode]
  );

  const isManagingCourseView =
    section === 'courses' && courseViewMode === 'manage' && Boolean(activeCourse);

  const goBackSection = useCallback(() => {
    if (isManagingCourseView) {
      setCourseViewMode('list');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setSectionHistory((prev) => {
      if (prev.length === 0) {
        if (section !== 'overview') {
          setSection('overview');
        }
        return prev;
      }
      const target = prev[prev.length - 1];
      setSection(target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return prev.slice(0, -1);
    });
  }, [section, isManagingCourseView]);

  const prevSection =
    sectionHistory.length > 0
      ? sectionHistory[sectionHistory.length - 1]
      : null;
  const canGoBack =
    isManagingCourseView || sectionHistory.length > 0 || section !== 'overview';
  const prevSectionLabel = isManagingCourseView
    ? `${selectedLevel} Courses`
    : prevSection
      ? navItems.find((n) => n.id === prevSection)?.label || 'Dashboard'
      : 'Dashboard';

  const maxLevelCount = Math.max(
    1,
    ...LEVELS.map((l) => overview?.stats.levelCounts[l] || 0)
  );

  return (
    <div className="d-flex min-h-dvh-app w-100 bg-[#FAF7F3] dark:bg-[#120B08] text-[#2B1810] dark:text-[#FFFFFF]">
      {/* ==================== ESPRESSO COFFEE ADMIN SIDEBAR ==================== */}
      <aside className="d-none d-lg-flex w-64 shrink-0 flex-column bg-[#3E2417] dark:bg-[#120B08] border-e border-[#5C3A21]/40 dark:border-[#3D281D] text-white sticky-top h-dvh-app overflow-hidden p-3">
        <div className="shrink-0 space-y-3">
          <div className="px-2 pt-1">
            <GesLogo variant="inverse" size="sm" />
          </div>

          <div className="d-flex align-items-center gap-3 rounded-3 bg-[#5C3A21]/60 dark:bg-[#1C120D] border border-[#D4A373]/25 dark:border-[#3D281D] p-3">
            <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-circle bg-[#D4A373] text-sm fw-bold text-[#2B1810]">
              A
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm fw-bold text-[#FFFFFF] mb-0">
                {user.fullName || 'Admin'}
              </p>
              <p className="truncate text-xs text-[#E6D9CC] dark:text-[#C9B29F] mb-0">
                Super Admin
              </p>
            </div>
          </div>
        </div>

        <nav className="nav flex-column flex-nowrap gap-1 flex-grow-1 min-h-0 overflow-y-auto py-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateSection(item.id)}
                className={`btn position-relative overflow-hidden text-start d-flex align-items-center px-3 py-2 text-sm border-0 shrink-0 ${
                  active
                    ? 'text-[#FFFFFF] fw-semibold'
                    : 'text-[#E6D9CC] dark:text-[#C9B29F] hover:bg-white/10 dark:hover:bg-[#1C120D] hover:text-[#FFFFFF]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="admin-sidebar-active"
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                    className="position-absolute inset-0 rounded-3 bg-[#7A4928] dark:bg-[#7A4928]"
                  />
                )}
                <span className="position-relative d-flex align-items-center gap-3 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active
                        ? 'text-[#D4A373] dark:text-[#FFFFFF]'
                        : 'text-[#C9B29F]'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="shrink-0 pt-3 border-top border-[#D4A373]/20 dark:border-[#3D281D] mt-auto">
          <button
            type="button"
            onClick={onLogout}
            className="btn w-100 text-start d-flex align-items-center gap-3 px-3 py-2 text-sm text-[#F5ECE3] hover:bg-white/10 dark:hover:bg-[#1C120D] hover:text-white border-0"
          >
            <LogOut className="h-4 w-4 text-red-400" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* ==================== MAIN ADMIN CONTENT ==================== */}
      <div className="flex-grow-1 d-flex flex-column min-w-0">
        <header
          className={`navbar sticky-top z-30 pt-[calc(0.45rem+env(safe-area-inset-top,0px))] pb-0 transition-colors duration-200 ${
            isIOS
              ? 'ios-glass-header'
              : isAndroid
                ? 'android-m3-header'
                : 'border-bottom border-[#E6D9CC] dark:border-[#3D281D] bg-[#FFFFFF]/95 dark:bg-[#120B08]/95 backdrop-blur-md'
          }`}
        >
          <div className="container-fluid position-relative px-3 px-sm-4 py-1.5 d-flex flex-nowrap align-items-center justify-content-between gap-2 gap-sm-3">
            <div className="d-flex align-items-center gap-2 gap-sm-3 min-w-0 flex-grow-1">
              {canGoBack && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={goBackSection}
                  className={
                    isIOS
                      ? 'btn btn-link text-decoration-none d-inline-flex align-items-center justify-content-center gap-0.5 px-1.5 py-1.5 text-[#5C3A21] dark:text-[#D4A373] shrink-0 min-h-[40px] min-w-[40px]'
                      : isAndroid
                        ? 'btn btn-link text-decoration-none d-inline-flex align-items-center justify-content-center h-10 w-10 rounded-circle p-0 text-[#2B1810] dark:text-white hover:bg-[#F3ECE4] dark:hover:bg-[#261912] shrink-0'
                        : 'btn btn-outline-secondary btn-sm d-inline-flex align-items-center justify-content-center gap-1.5 px-2 px-sm-2.5 py-1.5 border-[#D6C3B0] dark:border-[#4A3123] shrink-0 min-h-[40px] min-w-[40px]'
                  }
                  aria-label={`Back to ${prevSectionLabel}`}
                  title={`Back to ${prevSectionLabel}`}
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

              {(!isIOS || !canGoBack) && (
                <div className="d-lg-none shrink-0">
                  <span className="d-sm-none d-inline-flex h-8 w-8 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] text-[#5C3A21] dark:text-[#D4A373]">
                    <GraduationCap className="h-4 w-4" />
                  </span>
                  <span className="d-none d-sm-inline-flex">
                    <GesLogo size="sm" />
                  </span>
                </div>
              )}

              <span
                className={`text-xs sm:text-sm fw-semibold text-[#6F4E37] dark:text-[#C9B29F] truncate ${
                  isIOS && canGoBack ? 'd-none d-lg-inline' : ''
                }`}
              >
                <span className="d-none d-sm-inline">Admin / </span>
                <strong className="text-[#2B1810] dark:text-[#FFFFFF]">
                  {isManagingCourseView && activeCourse
                    ? `${navItems.find((n) => n.id === section)?.label} / ${activeCourse.courseCode}`
                    : navItems.find((n) => n.id === section)?.label}
                </strong>
              </span>
            </div>

            {isIOS && canGoBack && (
              <div className="d-lg-none position-absolute start-50 translate-middle-x text-center pointer-events-none max-w-[42%] px-1">
                <span className="truncate d-block text-sm fw-semibold text-[#2B1810] dark:text-[#FFFFFF]">
                  {isManagingCourseView && activeCourse
                    ? activeCourse.courseCode
                    : navItems.find((n) => n.id === section)?.label}
                </span>
              </div>
            )}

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
                      : 'btn-outline-secondary btn-sm border-[#D6C3B0] dark:border-[#4A3123]'
                }`}
                aria-label="Toggle color theme"
              >
                {darkMode ? (
                  <Sun className="h-4 w-4 text-[#D4A373]" />
                ) : (
                  <Moon className="h-4 w-4 text-[#5C3A21]" />
                )}
              </motion.button>
              <span className="d-none d-sm-inline-flex shrink-0">
                <PWAInstallButton />
              </span>
              <motion.button
                whileTap={{ scale: 0.92 }}
                type="button"
                onClick={onLogout}
                className="btn d-lg-none d-flex align-items-center justify-content-center p-0 min-h-[40px] min-w-[40px] btn-outline-danger"
                aria-label="Log Out"
                title="Log Out"
              >
                <LogOut className="h-4 w-4" />
              </motion.button>
            </div>
          </div>

          <div className="d-flex d-lg-none flex-nowrap overflow-x-auto no-scrollbar w-100 px-3 py-2 gap-1.5 border-top border-[#E6D9CC] dark:border-[#3D281D]">
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateSection(item.id)}
                  className={`btn btn-sm position-relative px-3 py-1.5 text-xs whitespace-nowrap shrink-0 min-h-[40px] rounded-3 border-0 ${
                    active
                      ? 'bg-[#5C3A21] dark:bg-[#7A4928] text-[#FFFFFF] fw-semibold'
                      : 'bg-[#F3ECE4] dark:bg-[#261912] text-[#6F4E37] dark:text-[#C9B29F]'
                  }`}
                >
                  {item.mobileLabel}
                </button>
              );
            })}
          </div>
        </header>

        <main
          className={`container-xl pt-3 pt-sm-4 px-3 px-sm-4 flex-grow-1 space-y-4 ${
            previewLecture
              ? 'portal-main-admin-player'
              : 'portal-main-admin'
          }`}
        >
          <AnimatePresence>
            {bannerMsg && (
              <motion.div
                key="admin-banner"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18 }}
                className="alert alert-success d-flex align-items-center justify-content-between gap-3 rounded-3 text-sm mb-3"
              >
                <span>{bannerMsg}</span>
                <button
                  type="button"
                  onClick={() => setBannerMsg(null)}
                  className="btn btn-link p-1 text-reset"
                >
                  <X className="h-4 w-4" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {errorMsg && (
              <motion.div
                key="admin-error"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18 }}
                className="alert alert-danger d-flex align-items-center justify-content-between gap-3 rounded-3 text-sm mb-3"
              >
                <span>{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="btn btn-link p-1 text-reset"
                >
                  <X className="h-4 w-4" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait">
            <motion.div
              key={section}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* ==================== ADMIN OVERVIEW ==================== */}
              {section === 'overview' && overview && (
                <div className="space-y-4">
                  <div className="row g-3 g-md-4">
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22, delay: 0.02, ease: [0.16, 1, 0.3, 1] }}
                      className="col-6 col-lg-3"
                    >
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3.5 p-sm-4">
                        <p className="text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Total Students
                        </p>
                        <p className="mt-2 h2 fw-bold font-mono-tabular text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                          {overview.stats.totalStudents.toLocaleString()}
                        </p>
                      </div>
                    </motion.div>

                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
                      className="col-6 col-lg-3"
                    >
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3.5 p-sm-4 d-flex flex-column justify-content-between gap-2">
                        <div>
                          <div className="d-flex align-items-center justify-content-between gap-1">
                            <p className="text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Total Revenue
                            </p>
                            <button
                              type="button"
                              onClick={() => setConfirmResetRevenueModal(true)}
                              className="btn btn-link p-0 text-[11px] fw-bold text-[#8C6B53] hover:text-red-600 dark:text-[#C9B29F] dark:hover:text-red-400 text-decoration-none d-inline-flex align-items-center gap-1"
                              title="Reset Total Revenue to ₦0"
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>Reset</span>
                            </button>
                          </div>
                          <p className="mt-2 h2 fw-bold font-mono-tabular text-[#5C3A21] dark:text-[#D4A373] mb-0">
                            ₦{overview.stats.totalRevenueNgn.toLocaleString()}
                          </p>
                        </div>
                        {overview.stats.revenueResetAt && (
                          <p className="text-[10px] text-[#8C6B53] dark:text-[#C9B29F] mb-0">
                            Since {new Date(overview.stats.revenueResetAt).toLocaleDateString()}
                          </p>
                        )}
                      </div>
                    </motion.div>

                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
                      className="col-6 col-lg-3"
                    >
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3.5 p-sm-4">
                        <p className="text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          Courses · Media &amp; Notes
                        </p>
                        <p className="mt-2 h2 fw-bold font-mono-tabular text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                          {overview.stats.activeCoursesCount ?? 0}
                          <span className="h6 fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
                            {' '}· {overview.stats.totalLectures}L / {overview.stats.totalPdfs}N
                          </span>
                        </p>
                      </div>
                    </motion.div>

                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22, delay: 0.14, ease: [0.16, 1, 0.3, 1] }}
                      className="col-6 col-lg-3"
                    >
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3.5 p-sm-4 d-flex flex-column justify-content-between gap-2">
                        <div>
                          <p className="text-xs fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                            Current Session
                          </p>
                          <p className="mt-1 h4 fw-bold font-mono-tabular text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                            {overview.currentSession?.name || '2026/2027'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigateSection('courses')}
                          className="btn btn-primary btn-sm w-100 py-2 text-xs fw-semibold"
                        >
                          Manage Courses ({overview.stats.totalCoursesCount ?? 0})
                        </button>
                      </div>
                    </motion.div>
                  </div>

                  {/* AI Textbooks & Media Workspace */}
                  <div className="row g-3 g-md-4">
                    <div className="col-12 col-md-6">
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 d-flex flex-column justify-content-between gap-3">
                        <div className="d-flex align-items-start gap-3">
                          <div className="d-flex h-11 w-11 shrink-0 align-items-center justify-content-center rounded-3 bg-[#5C3A21] dark:bg-[#7A4928] text-[#FFFFFF]">
                            <Bot className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <h2 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
                              AI Textbooks &amp; Study Tutor
                            </h2>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Upload Public Admin textbook page photos for students&apos; AI Study Tutor.{' '}
                              <span className="font-mono-tabular fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                                {overview.stats.totalTextbookPages ?? 0} pages
                              </span>{' '}
                              ·{' '}
                              <span className="font-mono-tabular fw-semibold text-[#2B1810] dark:text-[#FFFFFF]">
                                {overview.stats.transcribedLecturesCount ?? 0} AI-listened audios
                              </span>
                            </p>
                          </div>
                        </div>
                        <div>
                          <button
                            type="button"
                            onClick={() => navigateSection('textbooks')}
                            className="btn btn-primary btn-sm px-3.5 py-2 text-xs fw-semibold d-inline-flex align-items-center gap-2"
                          >
                            <ImageIcon className="h-4 w-4" />
                            Upload &amp; Manage AI Textbooks
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="col-12 col-md-6">
                      <div className="card card-interactive h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 d-flex flex-column justify-content-between gap-3">
                        <div className="d-flex align-items-start gap-3">
                          <div className="d-flex h-11 w-11 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                            <Video className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <h2 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
                              Audio, Video &amp; Lecture Notes
                            </h2>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Upload audio-only, video-only, or dual media lectures plus Public Admin lecture notes per level &amp; course.{' '}
                              <span className="font-mono-tabular fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                                {overview.stats.totalLectures ?? 0} lecture{(overview.stats.totalLectures ?? 0) === 1 ? '' : 's'}
                              </span>{' '}
                              ·{' '}
                              <span className="font-mono-tabular fw-semibold text-[#2B1810] dark:text-[#FFFFFF]">
                                {overview.stats.totalPdfs ?? 0} note{(overview.stats.totalPdfs ?? 0) === 1 ? '' : 's'}
                              </span>
                            </p>
                          </div>
                        </div>
                        <div>
                          <button
                            type="button"
                            onClick={() => navigateSection('courses')}
                            className="btn btn-outline-secondary btn-sm px-3.5 py-2 text-xs fw-semibold d-inline-flex align-items-center gap-2 border-[#D6C3B0] dark:border-[#4A3123]"
                          >
                            <Film className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                            Manage Courses, Media &amp; Notes
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="row g-4">
                    <div className="col-12 col-lg-7">
                      <div className="card h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-4">
                        <div className="d-flex align-items-center justify-content-between">
                          <h2 className="h6 fw-bold font-display text-[#2B1810] dark:text-[#FFFFFF]">
                            Students by Level
                          </h2>
                          <span className="text-xs font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                            Graduated:{' '}
                            {overview.stats.levelCounts['Graduated'] || 0}
                          </span>
                        </div>

                        <div className="d-flex align-items-end justify-content-around gap-2 gap-sm-3 h-48 pt-3 border-bottom border-[#E6D9CC] dark:border-[#3D281D] pb-2">
                          {LEVELS.map((lvl, idx) => {
                            const count = overview.stats.levelCounts[lvl] || 0;
                            const heightPct = Math.max(
                              8,
                              Math.round((count / maxLevelCount) * 100)
                            );
                            return (
                              <div
                                key={lvl}
                                className="d-flex flex-column align-items-center justify-content-end h-100 flex-grow-1 gap-2"
                              >
                                <span className="text-xs font-mono-tabular fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                                  {count}
                                </span>
                                <motion.div
                                  initial={{ scaleY: 0 }}
                                  animate={{ scaleY: 1 }}
                                  transition={{
                                    duration: 0.45,
                                    delay: idx * 0.06,
                                    ease: [0.16, 1, 0.3, 1],
                                  }}
                                  className="w-8 sm:w-12 rounded-top bg-[#5C3A21] dark:bg-[#D4A373]"
                                  style={{
                                    height: `${heightPct}%`,
                                    transformOrigin: 'bottom',
                                  }}
                                />
                                <span className="text-[11px] fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
                                  {lvl.replace(' Level', '')}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="col-12 col-lg-5">
                      <div className="card h-100 bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3">
                        <div className="d-flex align-items-center justify-content-between">
                          <h2 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                            Recent Course Payments
                          </h2>
                          <button
                            type="button"
                            onClick={() => navigateSection('payments')}
                            className="btn btn-link p-0 text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]"
                          >
                            View all
                          </button>
                        </div>

                        {payments.length === 0 ? (
                          <p className="py-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                            No verified payments recorded yet.
                          </p>
                        ) : (
                          <div className="list-group list-group-flush">
                            {payments.slice(0, 5).map((p) => (
                              <div
                                key={p.id}
                                className="list-group-item d-flex align-items-center justify-content-between px-0 py-2.5 text-xs"
                              >
                                <div className="min-w-0 pe-3">
                                  <p className="truncate fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                    {p.studentName || p.studentEmail}
                                  </p>
                                  <p className="truncate text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                                    {p.courseCode
                                      ? `${p.courseCode}${p.courseTitle ? ` · ${p.courseTitle}` : ''}`
                                      : p.semesterNumber === 2
                                        ? 'Second Semester'
                                        : 'First Semester'}{' '}
                                    · {p.academicLevel}
                                  </p>
                                </div>
                                <span className="font-mono-tabular fw-bold text-[#5C3A21] dark:text-[#D4A373] shrink-0">
                                  ₦{p.amountNgn.toLocaleString()}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== LEVELS & MULTI-COURSE MANAGER ==================== */}
              {section === 'courses' && (courseViewMode === 'list' || !activeCourse) && (
                <div className="space-y-4">
                  {/* Top Bar: Session, Level Tabs, Quick Links */}
                  <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3">
                    <div className="d-flex flex-column flex-md-row align-items-stretch align-items-md-center justify-content-between gap-2.5">
                      <div className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center gap-2 flex-grow-1">
                        <select
                          aria-label="Academic session"
                          value={selectedSessionId}
                          onChange={(e) => {
                            setSelectedSessionId(Number(e.target.value));
                            setCourseViewMode('list');
                          }}
                          className="form-select form-select-sm w-full sm:w-auto font-mono-tabular fw-bold min-h-[42px]"
                        >
                          {sessions.map((s) => (
                            <option key={s.id} value={s.id}>
                              Session {s.name}
                            </option>
                          ))}
                        </select>

                        <div className="grid grid-cols-4 sm:inline-flex gap-1.5 w-full sm:w-auto" role="group" aria-label="Academic level filter">
                          {LEVELS.map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              onClick={() => {
                                setSelectedLevel(lvl);
                                setSelectedCourseId(null);
                                setCourseViewMode('list');
                                setAdminCourseSearchInput('');
                                setAdminCourseSearch('');
                              }}
                              className={`btn btn-sm px-2.5 px-sm-3 py-2 text-xs fw-semibold min-h-[42px] whitespace-nowrap ${
                                selectedLevel === lvl
                                  ? 'btn-primary'
                                  : 'btn-outline-secondary border-[#D6C3B0] dark:border-[#4A3123]'
                              }`}
                            >
                              {lvl.replace(' Level', 'L')}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="d-flex align-items-center justify-content-end shrink-0">
                        <button
                          type="button"
                          onClick={() => navigateSection('textbooks')}
                          className="btn btn-outline-secondary btn-sm w-full sm:w-auto d-inline-flex align-items-center justify-content-center gap-1.5 text-xs border-[#D6C3B0] dark:border-[#4A3123] min-h-[42px] whitespace-nowrap"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                          AI Textbooks
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Row 1: Create Course Form + Course List for Selected Level */}
                  <div className="row g-4">
                    <div className="col-12 col-lg-5">
                      <form
                        onSubmit={handleCreateCourse}
                        className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3"
                      >
                        <div>
                          <h2 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0.5">
                            Add Course to {selectedLevel}
                          </h2>
                          <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                            Create unlimited Public Admin courses under {selectedLevel} with individual course pricing.
                          </p>
                        </div>

                        <div className="row g-2">
                          <div className="col-6">
                            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                              Course Code
                            </label>
                            <input
                              type="text"
                              required
                              value={newCourseCode}
                              onChange={(e) => setNewCourseCode(e.target.value)}
                              placeholder="e.g. PAD 101"
                              className="form-control form-control-sm"
                            />
                          </div>
                          <div className="col-6">
                            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                              Price (NGN)
                            </label>
                            <input
                              type="number"
                              min={0}
                              required
                              value={newCoursePrice}
                              onChange={(e) => setNewCoursePrice(e.target.value)}
                              className="form-control form-control-sm font-mono-tabular"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                            Course Title
                          </label>
                          <input
                            type="text"
                            required
                            value={newCourseTitle}
                            onChange={(e) => setNewCourseTitle(e.target.value)}
                            placeholder="e.g. Elements of Public Administration"
                            className="form-control form-control-sm"
                          />
                        </div>

                        <div className="row g-2">
                          <div className="col-6">
                            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                              Semester
                            </label>
                            <select
                              value={newCourseSemester}
                              onChange={(e) =>
                                setNewCourseSemester(
                                  Number(e.target.value) === 2 ? 2 : 1
                                )
                              }
                              className="form-select form-select-sm fw-semibold"
                            >
                              <option value={1}>First Semester</option>
                              <option value={2}>Second Semester</option>
                            </select>
                          </div>
                          <div className="col-6">
                            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                              Overview (Optional)
                            </label>
                            <input
                              type="text"
                              value={newCourseDesc}
                              onChange={(e) => setNewCourseDesc(e.target.value)}
                              placeholder="Course topics"
                              className="form-control form-control-sm"
                            />
                          </div>
                        </div>

                        <label className="form-check-label d-flex align-items-center gap-2 text-xs text-[#2B1810] dark:text-[#F5ECE3]">
                          <input
                            type="checkbox"
                            checked={newCourseActive}
                            onChange={(e) => setNewCourseActive(e.target.checked)}
                            className="form-check-input mt-0"
                          />
                          Activate for student payment immediately
                        </label>

                        <button
                          type="submit"
                          disabled={creatingCourse}
                          className="btn btn-primary w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2 text-xs sm:text-sm fw-bold"
                        >
                          <Plus className="h-4 w-4" />
                          {creatingCourse ? 'Adding Course...' : `Add Course to ${selectedLevel}`}
                        </button>
                      </form>
                    </div>

                    <div className="col-12 col-lg-7">
                      <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] overflow-hidden h-100">
                        <div className="card-header bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D] py-3 px-3 px-sm-4 space-y-2.5">
                          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
                            <div>
                              <h2 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                {selectedLevel} Courses ({courses.length})
                              </h2>
                              <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                                Select any course below to upload audio/video lectures and lecture notes.
                              </p>
                            </div>
                            <div className="d-flex flex-wrap gap-1" role="group" aria-label="Filter level courses by semester">
                              {(['all', 1, 2] as const).map((semOpt) => (
                                <button
                                  key={semOpt}
                                  type="button"
                                  onClick={() => setAdminSemesterFilter(semOpt)}
                                  className={`btn btn-sm px-2.5 py-1 text-[11px] fw-semibold min-h-[34px] ${
                                    adminSemesterFilter === semOpt
                                      ? 'btn-primary'
                                      : 'btn-outline-secondary border-[#D6C3B0] dark:border-[#4A3123]'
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
                          </div>

                          {courses.length > 0 && (
                            <form
                              onSubmit={handleAdminCourseSearchSubmit}
                              className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center gap-2"
                              role="search"
                              aria-label="Search level courses by title or course code"
                            >
                              <div className="position-relative flex-grow-1">
                                <Search className="h-3.5 w-3.5 text-[#8C6B53] position-absolute top-50 start-0 translate-middle-y ms-2.5 pointer-events-none" />
                                <input
                                  type="search"
                                  value={adminCourseSearchInput}
                                  onChange={(e) => {
                                    setAdminCourseSearchInput(e.target.value);
                                    setAdminCourseSearch(e.target.value);
                                  }}
                                  placeholder="Search by course title or course code (e.g. PAD 101)..."
                                  aria-label="Search courses by title or course code"
                                  className="form-control form-control-sm ps-4 pe-4 min-h-[40px]"
                                />
                                {adminCourseSearchInput && (
                                  <button
                                    type="button"
                                    onClick={handleClearAdminCourseSearch}
                                    aria-label="Clear course search"
                                    className="btn btn-link p-1 position-absolute top-50 end-0 translate-middle-y me-1 text-[#8C6B53] hover:text-[#2B1810] dark:hover:text-white"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              <button
                                type="submit"
                                className="btn btn-primary btn-sm px-3 py-1.5 text-xs fw-bold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[40px] shrink-0 whitespace-nowrap"
                              >
                                <Search className="h-3.5 w-3.5" />
                                Search
                              </button>
                            </form>
                          )}
                        </div>

                        {courses.length === 0 ? (
                          <div className="p-5 text-center space-y-2">
                            <BookOpen className="mx-auto h-8 w-8 text-[#8C6B53] dark:text-[#C9B29F]" />
                            <p className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                              No courses in {selectedLevel} yet
                            </p>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Use the form on the left to add Course 1, Course 2, Course 3, and more.
                            </p>
                          </div>
                        ) : filteredAdminCourses.length === 0 ? (
                          <div className="p-5 text-center space-y-2">
                            <Search className="mx-auto h-7 w-7 text-[#8C6B53] dark:text-[#C9B29F]" />
                            <p className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                              {adminCourseSearch
                                ? `No matching courses for "${adminCourseSearch}"`
                                : 'No courses assigned to this semester yet'}
                            </p>
                            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                              Try searching with another course code or switch semester filter.
                            </p>
                            <div className="pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  handleClearAdminCourseSearch();
                                  setAdminSemesterFilter('all');
                                }}
                                className="btn btn-outline-secondary btn-sm px-3 py-1.5 text-xs min-h-[38px]"
                              >
                                Show All Courses
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="list-group list-group-flush">
                            {filteredAdminCourses.map((course) => {
                              const origIdx = courses.findIndex((c) => c.id === course.id);
                              return (
                                <CourseRowCard
                                  key={course.id}
                                  course={course}
                                  index={origIdx >= 0 ? origIdx : 0}
                                  total={courses.length}
                                  isSelected={activeCourse?.id === course.id}
                                  confirmDelete={confirmDeleteCourseId === course.id}
                                  onSelect={() => openCourseManager(course.id)}
                                  onToggleActive={() => handleToggleCourseActive(course)}
                                  onMove={(dir) => handleMoveCourse(origIdx, dir)}
                                  onEdit={() => setEditingCourse(course)}
                                  onRequestDelete={() => setConfirmDeleteCourseId(course.id)}
                                  onCancelDelete={() => setConfirmDeleteCourseId(null)}
                                  onConfirmDelete={() => handleDeleteCourse(course.id)}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== DEDICATED MANAGE COURSE INTERFACE ==================== */}
              {section === 'courses' && courseViewMode === 'manage' && activeCourse && (
                <div className="space-y-4">
                  <div className="card bg-[#3E2417] dark:bg-[#1C120D] border-[#5C3A21] dark:border-[#3D281D] text-white p-3.5 p-sm-4 space-y-3">
                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCourseViewMode('list');
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="btn btn-sm d-inline-flex align-items-center gap-1.5 bg-[#5C3A21] hover:bg-[#7A4928] text-[#FFFFFF] border border-[#D4A373]/30 px-3 py-1.5 text-xs fw-semibold min-h-[40px]"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Back to {selectedLevel} Courses
                      </button>

                      <div className="d-flex flex-wrap align-items-center gap-2">
                        <span
                          className={`px-2.5 py-1 rounded-2 text-[11px] fw-bold ${
                            activeCourse.isActive
                              ? 'bg-[#D4A373] text-[#2B1810]'
                              : 'bg-[#5C3A21] text-[#E6D9CC]'
                          }`}
                        >
                          {activeCourse.isActive ? 'Open for Payment' : 'Inactive'}
                        </span>
                        <span className="font-mono-tabular text-xs fw-bold text-[#F5ECE3] bg-[#5C3A21] dark:bg-[#261912] px-3 py-1.5 rounded-2">
                          {lectures.filter((l) => l.hasAudio !== false).length} Audio · {lectures.filter((l) => l.hasVideo).length} Video · {pdfs.length} Notes
                        </span>
                      </div>
                    </div>

                    <div className="d-flex flex-column flex-lg-row align-items-stretch align-items-lg-end justify-content-between gap-3 pt-1 border-top border-[#D4A373]/20">
                      <div className="min-w-0">
                        <p className="text-[11px] font-mono-tabular text-[#D4A373] mb-0.5">
                          COURSE MANAGEMENT · {activeCourse.academicLevel} ·{' '}
                          {activeCourse.semesterNumber === 2
                            ? 'Second Semester'
                            : 'First Semester'}
                        </p>
                        <h2 className="h4 fw-bold text-[#FFFFFF] mb-0.5">
                          {activeCourse.courseCode} — {activeCourse.title}
                        </h2>
                        {activeCourse.description && (
                          <p className="text-xs text-[#E6D9CC] mb-0">
                            {activeCourse.description}
                          </p>
                        )}
                      </div>

                      <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                        <div className="input-group input-group-sm w-auto">
                          <span className="input-group-text bg-[#5C3A21] border-[#D4A373]/30 text-[#F5ECE3]">
                            ₦
                          </span>
                          <input
                            type="number"
                            min={0}
                            value={managePriceInput}
                            onChange={(e) => setManagePriceInput(e.target.value)}
                            aria-label="Course price in Naira"
                            className="form-control font-mono-tabular w-24 min-h-[40px]"
                          />
                          <button
                            type="button"
                            disabled={savingManagePrice}
                            onClick={handleSaveManagePrice}
                            className="btn bg-[#D4A373] hover:bg-[#c39262] text-[#2B1810] border-0 fw-bold px-3 min-h-[40px]"
                          >
                            {savingManagePrice ? 'Saving...' : 'Save Price'}
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleToggleCourseActive(activeCourse)}
                          className={`btn btn-sm px-3 py-1.5 text-xs fw-semibold min-h-[40px] ${
                            activeCourse.isActive
                              ? 'btn-outline-light'
                              : 'bg-[#D4A373] text-[#2B1810] border-0 fw-bold'
                          }`}
                        >
                          {activeCourse.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCourse(activeCourse)}
                          className="btn btn-sm btn-outline-light d-inline-flex align-items-center justify-content-center gap-1.5 px-3 py-1.5 text-xs fw-semibold min-h-[40px]"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit Course
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="row g-4">
                        <div className="col-12 col-lg-5">
                          <form
                            onSubmit={handleUploadLecture}
                            className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3"
                          >
                            <div>
                              <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0.5">
                                Upload Lecture to {activeCourse.courseCode}
                              </h3>
                              <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                                Choose Audio Only, Video Only, or Both Audio &amp; Video.
                              </p>
                            </div>

                            <div>
                              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                Lecture Media Format
                              </label>
                              <div className="grid grid-cols-3 gap-1.5 w-100" role="group" aria-label="Lecture media format">
                                {(
                                  [
                                    ['audio', 'Audio Only'],
                                    ['video', 'Video Only'],
                                    ['both', 'Audio + Video'],
                                  ] as const
                                ).map(([mode, label]) => (
                                  <button
                                    key={mode}
                                    type="button"
                                    onClick={() => setLecMediaMode(mode)}
                                    className={`btn btn-sm py-2 px-1.5 text-[11px] sm:text-xs fw-semibold whitespace-nowrap min-h-[42px] ${
                                      lecMediaMode === mode
                                        ? 'btn-primary'
                                        : 'btn-outline-secondary border-[#D6C3B0] dark:border-[#4A3123]'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="row g-2">
                              <div className="col-6">
                                <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                  Course Code
                                </label>
                                <input
                                  type="text"
                                  required
                                  value={lecCourseCode}
                                  onChange={(e) => setLecCourseCode(e.target.value)}
                                  className="form-control form-control-sm"
                                />
                              </div>
                              <div className="col-6">
                                <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                  Duration (Sec)
                                </label>
                                <input
                                  type="number"
                                  min={1}
                                  required
                                  value={lecDuration}
                                  onChange={(e) => setLecDuration(e.target.value)}
                                  className="form-control form-control-sm font-mono-tabular"
                                />
                              </div>
                            </div>

                            <div>
                              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                Topic Title
                              </label>
                              <input
                                type="text"
                                required
                                value={lecTitle}
                                onChange={(e) => setLecTitle(e.target.value)}
                                placeholder="e.g. Meaning & Scope of Public Administration"
                                className="form-control form-control-sm"
                              />
                            </div>

                            <div>
                              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                Description (Optional)
                              </label>
                              <input
                                type="text"
                                value={lecDesc}
                                onChange={(e) => setLecDesc(e.target.value)}
                                placeholder="Key concepts covered"
                                className="form-control form-control-sm"
                              />
                            </div>

                            {(lecMediaMode === 'audio' || lecMediaMode === 'both') && (
                              <div>
                                <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                  Audio File (.mp3, .wav, .m4a, .ogg)
                                </label>
                                <input
                                  ref={lecFileInputRef}
                                  type="file"
                                  accept="audio/*,.mp3,.wav,.m4a,.ogg,.aac,.webm,.flac"
                                  onChange={(e) =>
                                    setLecFile(e.target.files?.[0] || null)
                                  }
                                  className="form-control form-control-sm"
                                />
                              </div>
                            )}

                            {(lecMediaMode === 'video' || lecMediaMode === 'both') && (
                              <div>
                                <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                  Video File (.mp4, .webm, .mov, .m4v, .mkv · up to 150 MB)
                                </label>
                                <input
                                  ref={lecVideoInputRef}
                                  type="file"
                                  accept="video/*,.mp4,.webm,.mov,.m4v,.mkv,.avi,.ogv"
                                  onChange={(e) =>
                                    setLecVideoFile(e.target.files?.[0] || null)
                                  }
                                  className="form-control form-control-sm"
                                />
                              </div>
                            )}

                            <div>
                              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                                Attach Lecture Note PDF (Optional)
                              </label>
                              <input
                                ref={lecOptPdfInputRef}
                                type="file"
                                accept="application/pdf,.pdf"
                                onChange={(e) =>
                                  setLecOptionalPdf(e.target.files?.[0] || null)
                                }
                                className="form-control form-control-sm"
                              />
                            </div>

                            {(lecMediaMode === 'audio' || lecMediaMode === 'both') && (
                              <label className="form-check-label d-flex align-items-center gap-2 text-xs text-[#2B1810] dark:text-[#F5ECE3]">
                                <input
                                  type="checkbox"
                                  checked={lecAllowOffline}
                                  onChange={(e) => setLecAllowOffline(e.target.checked)}
                                  className="form-check-input mt-0"
                                />
                                Allow App Offline Audio Vault download
                              </label>
                            )}

                            <button
                              type="submit"
                              disabled={uploadingLecture}
                              className="btn btn-primary w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2.5 text-sm fw-bold"
                            >
                              <Plus className="h-4 w-4" />
                              {uploadingLecture
                                ? `Uploading Media (${lectureUploadPct}%)...`
                                : lecMediaMode === 'both'
                                  ? 'Upload Audio & Video Lecture'
                                  : lecMediaMode === 'video'
                                    ? 'Upload Video Lecture'
                                    : 'Upload Audio Lecture'}
                            </button>
                          </form>
                        </div>

                        <div className="col-12 col-lg-7 space-y-4">
                          <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] overflow-hidden">
                            <div className="card-header bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D] py-3 px-4">
                              <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                Course Lectures · {activeCourse.courseCode} ({lectures.length})
                              </h3>
                            </div>

                            {lectures.some((l) => l.audioMissing || l.videoMissing) && (() => {
                              const missingCount = lectures.filter(
                                (l) => l.audioMissing || l.videoMissing
                              ).length;
                              return (
                                <div className="border-bottom border-[#E6D9CC] dark:border-[#3D281D] bg-[#FAF7F3] dark:bg-[#261912] px-4 py-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
                                  <div className="d-flex align-items-start gap-2 text-xs text-[#5C3A21] dark:text-[#F5ECE3] min-w-0 flex-grow-1">
                                    <AlertTriangle className="h-4 w-4 text-[#8B5A2B] dark:text-[#D4A373] shrink-0 mt-0.5" />
                                    <span>
                                      <strong>{missingCount} topic{missingCount === 1 ? ' has' : 's have'} missing media files</strong>. Click <strong>Edit</strong> to re-upload, or remove broken entries.
                                    </span>
                                  </div>
                                  {confirmRemoveMissing ? (
                                    <div className="d-flex align-items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        disabled={removingMissingLectures}
                                        onClick={handleRemoveMissingLectures}
                                        className="btn btn-danger btn-sm text-xs px-2.5 py-1"
                                      >
                                        {removingMissingLectures
                                          ? 'Removing...'
                                          : `Confirm Remove (${missingCount})`}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={removingMissingLectures}
                                        onClick={() => setConfirmRemoveMissing(false)}
                                        className="btn btn-outline-secondary btn-sm text-xs px-2 py-1"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveMissing(true)}
                                      className="btn btn-outline-danger btn-sm text-xs px-2.5 py-1 shrink-0"
                                    >
                                      Remove Missing ({missingCount})
                                    </button>
                                  )}
                                </div>
                              );
                            })()}

                            {lectures.length === 0 ? (
                              <div className="p-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                                No audio or video lectures uploaded for {activeCourse.courseCode} yet.
                              </div>
                            ) : (
                              <div className="list-group list-group-flush">
                                {lectures.map((lec, idx) => {
                                  const hasAudio = lec.hasAudio !== false;
                                  const hasVideo = Boolean(lec.hasVideo);
                                  const formatTag =
                                    hasAudio && hasVideo
                                      ? 'Audio & Video'
                                      : hasVideo
                                        ? 'Video'
                                        : 'Audio';
                                  return (
                                    <div
                                      key={lec.id}
                                      className="list-group-item d-flex flex-wrap flex-sm-nowrap align-items-center justify-content-between gap-2 px-3 px-sm-4 py-3"
                                    >
                                      <div className="min-w-0 flex-grow-1">
                                        <p className="text-[11px] font-mono-tabular fw-bold text-[#5C3A21] dark:text-[#D4A373] mb-0.5">
                                          Topic {lec.topicOrder} · {lec.courseCode} · {formatTag} ·{' '}
                                          {formatDuration(lec.durationSeconds)}
                                          {lec.transcriptAvailable ? ' · AI Listened' : ''}
                                        </p>
                                        <h4 className="truncate text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                          {lec.topicTitle}
                                        </h4>
                                        {(lec.audioMissing || lec.videoMissing) && (
                                          <p className="mt-1 d-inline-flex align-items-center gap-1 text-[11px] fw-bold text-[#8B5A2B] dark:text-[#D4A373] mb-0">
                                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                            {lec.audioMissing && lec.videoMissing
                                              ? 'Audio & video files missing — click Edit to re-upload'
                                              : lec.audioMissing
                                                ? 'Audio file missing — click Edit to re-upload'
                                                : 'Video file missing — click Edit to re-upload'}
                                          </p>
                                        )}
                                      </div>

                                      <div className="d-flex flex-wrap align-items-center gap-1 shrink-0">
                                        {hasAudio && !lec.audioMissing && !lec.transcriptAvailable && (
                                          <button
                                            type="button"
                                            disabled={transcribingLectureId === lec.id}
                                            onClick={() => handleTranscribeLecture(lec)}
                                            className="btn btn-outline-secondary btn-sm px-2 py-1 text-[11px] fw-semibold d-inline-flex align-items-center gap-1 me-1 border-[#D6C3B0] dark:border-[#4A3123]"
                                            title="Let AI listen to and transcribe this audio"
                                          >
                                            <RefreshCw
                                              className={`h-3 w-3 ${
                                                transcribingLectureId === lec.id ? 'animate-spin' : ''
                                              }`}
                                            />
                                            <span>
                                              {transcribingLectureId === lec.id ? 'Listening...' : 'AI Listen'}
                                            </span>
                                          </button>
                                        )}
                                        {hasAudio && (
                                          <button
                                            type="button"
                                            disabled={Boolean(lec.audioMissing)}
                                            onClick={() => {
                                              setPreviewVideoLecture(null);
                                              setPreviewLecture(lec);
                                            }}
                                            className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] disabled:opacity-30"
                                            title="Preview audio"
                                          >
                                            <Play className="h-4 w-4" />
                                          </button>
                                        )}
                                        {hasVideo && (
                                          <button
                                            type="button"
                                            disabled={Boolean(lec.videoMissing)}
                                            onClick={() => {
                                              setPreviewLecture(null);
                                              setPreviewVideoLecture(lec);
                                            }}
                                            className="btn btn-link p-1.5 text-[#5C3A21] dark:text-[#D4A373] disabled:opacity-30"
                                            title="Watch video"
                                          >
                                            <Video className="h-4 w-4" />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          disabled={idx === 0}
                                          onClick={() => handleMoveLecture(idx, -1)}
                                          className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] dark:hover:text-white"
                                          title="Move up"
                                        >
                                          <ArrowUp className="h-4 w-4" />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={idx === lectures.length - 1}
                                          onClick={() => handleMoveLecture(idx, 1)}
                                          className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] dark:hover:text-white"
                                          title="Move down"
                                        >
                                          <ArrowDown className="h-4 w-4" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEditLecFile(null);
                                            setEditLecVideoFile(null);
                                            setEditLecClearAudio(false);
                                            setEditLecClearVideo(false);
                                            if (editLecFileInputRef.current) editLecFileInputRef.current.value = '';
                                            if (editLecVideoInputRef.current) editLecVideoInputRef.current.value = '';
                                            setEditingLecture(lec);
                                          }}
                                          className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373]"
                                          title="Edit topic"
                                        >
                                          <Edit3 className="h-4 w-4" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteLecture(lec.id)}
                                          className="btn btn-link p-1.5 text-[#8C6B53] hover:text-red-600 dark:hover:text-red-400"
                                          title="Delete topic"
                                        >
                                          <Trash2 className="h-4 w-4" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          {/* Lecture Notes & Course Materials (PDFs) */}
                          <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3">
                            <div className="d-flex align-items-center gap-2">
                              <FileText className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                              <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                Lecture Notes &amp; Course Materials · {activeCourse.courseCode} ({pdfs.length})
                              </h3>
                            </div>

                            <form
                              onSubmit={handleUploadPdf}
                              className="row g-2 pb-3 border-bottom border-[#E6D9CC] dark:border-[#3D281D]"
                            >
                              <div className="col-12 col-sm-6">
                                <input
                                  type="text"
                                  required
                                  value={pdfTitle}
                                  onChange={(e) => setPdfTitle(e.target.value)}
                                  placeholder="Lecture Note Title"
                                  className="form-control form-control-sm"
                                />
                              </div>
                              <div className="col-12 col-sm-6">
                                <select
                                  value={pdfCategory}
                                  onChange={(e) => setPdfCategory(e.target.value)}
                                  className="form-select form-select-sm"
                                >
                                  <option value="Lecture Note">Lecture Note</option>
                                  <option value="Course Handout">Course Handout</option>
                                  <option value="Revision Summary">Revision Summary</option>
                                  <option value="Study Guide">Study Guide</option>
                                  <option value="Past Question Guide">Past Question Guide</option>
                                </select>
                              </div>
                              <div className="col-12 col-sm-6">
                                <select
                                  value={pdfLectureId}
                                  onChange={(e) => setPdfLectureId(e.target.value)}
                                  className="form-select form-select-sm"
                                >
                                  <option value="">General Level / Course Note</option>
                                  {lectures.map((l) => (
                                    <option key={l.id} value={l.id}>
                                      Topic {l.topicOrder}: {l.topicTitle}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="col-12 col-sm-6">
                                <input
                                  ref={pdfFileInputRef}
                                  type="file"
                                  accept="application/pdf,.pdf"
                                  onChange={(e) =>
                                    setPdfFile(e.target.files?.[0] || null)
                                  }
                                  className="form-control form-control-sm"
                                />
                              </div>
                              <div className="col-12">
                                <button
                                  type="submit"
                                  disabled={uploadingPdf}
                                  className="btn btn-primary btn-sm w-100 py-2 text-xs fw-semibold"
                                >
                                  {uploadingPdf
                                    ? `Uploading Lecture Note (${pdfUploadPct}%)...`
                                    : 'Upload Lecture Note PDF'}
                                </button>
                              </div>
                            </form>

                            {pdfs.length === 0 ? (
                              <p className="text-center text-xs text-[#6F4E37] dark:text-[#C9B29F] py-2">
                                No lecture notes uploaded for {activeCourse.courseCode} yet.
                              </p>
                            ) : (
                              <div className="list-group list-group-flush">
                                {pdfs.map((pdf) => (
                                  <div
                                    key={pdf.id}
                                    className="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2 px-0 py-2.5 text-xs"
                                  >
                                    <div className="min-w-0 flex-grow-1">
                                      <p className="fw-bold truncate text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                        {pdf.title}
                                      </p>
                                      <p className="text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                                        {pdf.category} ·{' '}
                                        <span className="font-mono-tabular">
                                          {formatBytes(pdf.fileSizeBytes)}
                                        </span>
                                      </p>
                                    </div>
                                    <div className="d-flex align-items-center gap-2 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => setPreviewPdf(pdf)}
                                        className="btn btn-outline-secondary btn-sm px-3 py-1 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
                                      >
                                        Preview
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          await deleteAdminPdfInFirestore(pdf.id);
                                          await loadPdfsForCourse(activeCourse.id);
                                          await loadCourses(selectedSessionId, selectedLevel);
                                          await loadOverview();
                                        }}
                                        className="btn btn-link p-1 text-[#8C6B53] hover:text-red-600 dark:hover:text-red-400"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                    </div>
                </div>
              )}

              {/* ==================== AI STUDY TEXTBOOK IMAGES ==================== */}
              {section === 'textbooks' && (
                <AdminTextbooksPanel
                  selectedSessionId={selectedSessionId}
                  selectedLevel={selectedLevel}
                  onNotify={setBannerMsg}
                  onError={setErrorMsg}
                />
              )}

              {/* ==================== STUDENTS & BROADCAST ALERTS ==================== */}
              {section === 'students' && (
                <div className="row g-4">
                  <div className="col-12 col-lg-8">
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] overflow-hidden">
                      <div className="card-header bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D] p-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
                        <div className="input-group w-full sm:w-auto flex-grow-1 sm:min-w-[200px]">
                          <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                            <Search className="h-4 w-4" />
                          </span>
                          <input
                            type="text"
                            value={studentSearch}
                            onChange={(e) => setStudentSearch(e.target.value)}
                            placeholder="Search student by name or Gmail..."
                            className="form-control form-control-sm border-start-0"
                          />
                        </div>
                        <select
                          value={studentLevelFilter}
                          onChange={(e) => setStudentLevelFilter(e.target.value)}
                          className="form-select form-select-sm w-full sm:w-auto fw-bold"
                        >
                          <option value="ALL">All Levels</option>
                          <option value="100 Level">100 Level</option>
                          <option value="200 Level">200 Level</option>
                          <option value="300 Level">300 Level</option>
                          <option value="400 Level">400 Level</option>
                          <option value="Graduated">Graduated</option>
                        </select>
                      </div>

                      {students.length === 0 ? (
                        <div className="p-5 text-center text-sm text-[#6F4E37] dark:text-[#C9B29F]">
                          No registered students match your filter.
                        </div>
                      ) : (
                        <div className="list-group list-group-flush">
                          {students.map((st) => (
                            <div
                              key={st.id}
                              className="list-group-item p-3 p-sm-4 space-y-2.5"
                            >
                              <div className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-between gap-2.5">
                                <div className="min-w-0 flex-grow-1">
                                  <h4 className="text-sm fw-bold truncate text-[#2B1810] dark:text-[#FFFFFF] mb-0.5">
                                    {st.fullName}
                                  </h4>
                                  <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] text-break mb-0">
                                    {st.email} ·{' '}
                                    <strong className="text-[#5C3A21] dark:text-[#D4A373]">
                                      {st.academicLevel}
                                    </strong>{' '}
                                    ·{' '}
                                    <span className="font-mono-tabular">
                                      {st.purchasedCoursesCount} course{st.purchasedCoursesCount === 1 ? '' : 's'} paid
                                    </span>{' '}
                                    ·{' '}
                                    <span className="font-mono-tabular">
                                      {st.completedLecturesCount} completed
                                    </span>
                                  </p>
                                </div>
                                <div className="d-flex flex-wrap align-items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleInspectStudent(st.uid)}
                                    className="btn btn-primary btn-sm flex-grow-1 flex-sm-grow-0 px-3 py-1.5 text-xs min-h-[38px]"
                                  >
                                    Manage Student
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDeleteStudentId((prev) =>
                                        prev === st.id ? null : st.id
                                      )
                                    }
                                    className="btn btn-outline-danger btn-sm px-2.5 py-1.5 text-xs d-inline-flex align-items-center justify-content-center gap-1 min-h-[38px]"
                                    title={`Delete ${st.fullName}`}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              </div>

                              {confirmDeleteStudentId === st.id && (
                                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 rounded-2 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs">
                                  <span className="text-red-700 dark:text-red-300 fw-semibold">
                                    Permanently delete {st.fullName} ({st.email}) and their account data?
                                  </span>
                                  <div className="d-flex gap-1.5">
                                    <button
                                      type="button"
                                      disabled={deletingStudentId === st.id}
                                      onClick={() =>
                                        handleDeleteStudent(st.uid, st.id, st.fullName)
                                      }
                                      className="btn btn-danger btn-sm px-2.5 py-1 text-xs"
                                    >
                                      {deletingStudentId === st.id
                                        ? 'Deleting...'
                                        : 'Confirm Delete'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={deletingStudentId === st.id}
                                      onClick={() => setConfirmDeleteStudentId(null)}
                                      className="btn btn-outline-secondary btn-sm px-2 py-1 text-xs"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="col-12 col-lg-4">
                    <form
                      onSubmit={handleBroadcastNotification}
                      className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3"
                    >
                      <div className="d-flex align-items-center gap-2">
                        <Bell className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                        <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                          Send Notification
                        </h3>
                      </div>
                      <div>
                        <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                          Target Audience
                        </label>
                        <select
                          value={notifTargetLevel}
                          onChange={(e) => setNotifTargetLevel(e.target.value)}
                          className="form-select form-select-sm"
                        >
                          <option value="ALL">All Students</option>
                          <option value="100 Level">100 Level Only</option>
                          <option value="200 Level">200 Level Only</option>
                          <option value="300 Level">300 Level Only</option>
                          <option value="400 Level">400 Level Only</option>
                          <option value="Graduated">Graduated Alumni</option>
                        </select>
                      </div>
                      <div>
                        <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                          Title
                        </label>
                        <input
                          type="text"
                          required
                          value={notifTitle}
                          onChange={(e) => setNotifTitle(e.target.value)}
                          placeholder="e.g. New Courses Open"
                          className="form-control form-control-sm"
                        />
                      </div>
                      <div>
                        <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                          Message
                        </label>
                        <textarea
                          rows={4}
                          required
                          value={notifMessage}
                          onChange={(e) => setNotifMessage(e.target.value)}
                          placeholder="Announcement details..."
                          className="form-control form-control-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        className="btn btn-primary w-100 py-2 text-sm"
                      >
                        Send Notification
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {/* ==================== PAYMENTS MONITORING LEDGER ==================== */}
              {section === 'payments' && (
                <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] overflow-hidden">
                  <div className="card-header bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D] p-3 p-sm-4 d-flex flex-wrap align-items-center justify-content-between gap-3">
                    <div>
                      <h2 className="h5 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                        Payment History &amp; Monitoring
                      </h2>
                      <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mt-0.5 mb-0">
                        Total Verified Revenue:{' '}
                        <strong className="font-mono-tabular text-[#5C3A21] dark:text-[#D4A373]">
                          ₦
                          {(
                            paymentsTotalRevenueNgn ??
                            overview?.stats.totalRevenueNgn ??
                            payments
                              .filter((p) => p.status === 'verified')
                              .reduce((s, p) => s + p.amountNgn, 0)
                          ).toLocaleString()}
                        </strong>
                        {(revenueResetAt || overview?.stats.revenueResetAt) && (
                          <span className="ms-1.5 text-[11px] text-[#8C6B53] dark:text-[#C9B29F]">
                            (Reset{' '}
                            {new Date(
                              (revenueResetAt || overview?.stats.revenueResetAt)!
                            ).toLocaleDateString()}
                            )
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="d-flex flex-wrap align-items-center gap-2 w-full sm:w-auto">
                      <div className="input-group w-full sm:w-auto sm:min-w-[220px] flex-grow-1">
                        <span className="input-group-text bg-[#FAF7F3] dark:bg-[#261912] border-end-0 text-[#8C6B53] dark:text-[#C9B29F]">
                          <Search className="h-4 w-4" />
                        </span>
                        <input
                          type="text"
                          value={paymentSearch}
                          onChange={(e) => setPaymentSearch(e.target.value)}
                          placeholder="Filter by reference, name, course..."
                          className="form-control form-control-sm border-start-0"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmResetRevenueModal(true)}
                        className="btn btn-outline-danger btn-sm w-full sm:w-auto px-3 py-1.5 text-xs fw-semibold d-inline-flex align-items-center justify-content-center gap-1.5 min-h-[38px]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Reset Total Revenue</span>
                      </button>
                    </div>
                  </div>

                  <div className="table-responsive">
                    <table className="table table-hover align-middle mb-0 text-xs">
                      <thead className="bg-[#FAF7F3] dark:bg-[#261912] text-[#6F4E37] dark:text-[#C9B29F] text-uppercase">
                        <tr>
                          <th>Date</th>
                          <th>Student</th>
                          <th>Level &amp; Course</th>
                          <th>Reference</th>
                          <th className="text-end">Amount</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPayments.map((p) => (
                          <tr key={p.id}>
                            <td className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                              {new Date(
                                p.paidAt || p.createdAt
                              ).toLocaleDateString()}
                            </td>
                            <td>
                              <p className="fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                                {p.studentName}
                              </p>
                              <p className="text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                                {p.studentEmail}
                              </p>
                            </td>
                            <td>
                              <span className="fw-semibold text-[#2B1810] dark:text-[#FFFFFF]">
                                {p.courseCode
                                  ? `${p.courseCode}${p.courseTitle ? ` — ${p.courseTitle}` : ''}`
                                  : p.semesterNumber === 2
                                    ? 'Second Semester'
                                    : 'First Semester'}
                              </span>
                              <span className="d-block text-[11px] text-[#6F4E37] dark:text-[#C9B29F]">
                                {p.academicLevel}
                              </span>
                            </td>
                            <td className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                              {p.reference}
                            </td>
                            <td className="text-end font-mono-tabular fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                              ₦{p.amountNgn.toLocaleString()}
                            </td>
                            <td className="fw-bold">
                              {p.status === 'verified' ? (
                                <span className="text-[#5C3A21] dark:text-[#D4A373]">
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
                </div>
              )}

              {/* ==================== ACADEMIC PROMOTION ==================== */}
              {section === 'promotion' && overview && (
                <div className="row g-4">
                  <div className="col-12 col-lg-7">
                    <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 text-center space-y-4">
                      <div className="mx-auto d-flex h-14 w-14 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
                        <GraduationCap className="h-8 w-8" />
                      </div>

                      <div>
                        <h2 className="h4 fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                          Academic Promotion
                        </h2>
                        <p className="mt-1 text-xs font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                          Current Session:{' '}
                          {overview.currentSession?.name || '2026/2027'}
                        </p>
                        <p className="mt-2 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                          This will promote all students to the next academic level:
                        </p>
                      </div>

                      <div className="mx-auto w-100 max-w-sm list-group rounded-3 text-start text-xs fw-bold">
                        <div className="list-group-item d-flex justify-content-between">
                          <span className="d-inline-flex align-items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                            100 Level → 200 Level
                          </span>
                          <span className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                            {overview.stats.levelCounts['100 Level'] || 0}
                          </span>
                        </div>
                        <div className="list-group-item d-flex justify-content-between">
                          <span className="d-inline-flex align-items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                            200 Level → 300 Level
                          </span>
                          <span className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                            {overview.stats.levelCounts['200 Level'] || 0}
                          </span>
                        </div>
                        <div className="list-group-item d-flex justify-content-between">
                          <span className="d-inline-flex align-items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                            300 Level → 400 Level
                          </span>
                          <span className="font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                            {overview.stats.levelCounts['300 Level'] || 0}
                          </span>
                        </div>
                        <div className="list-group-item d-flex justify-content-between text-[#5C3A21] dark:text-[#D4A373]">
                          <span className="d-inline-flex align-items-center gap-2">
                            <CheckCircle2 className="h-4 w-4" />
                            400 Level → Graduated
                          </span>
                          <span className="font-mono-tabular">
                            {overview.stats.levelCounts['400 Level'] || 0}
                          </span>
                        </div>
                      </div>

                      <div className="mx-auto w-100 max-w-sm text-start">
                        <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                          New Academic Session Name (optional)
                        </label>
                        <input
                          type="text"
                          value={gradTargetSession}
                          onChange={(e) => setGradTargetSession(e.target.value)}
                          placeholder="Auto-advance (e.g. 2027/2028)"
                          className="form-control form-control-sm font-mono-tabular"
                        />
                      </div>

                      <div className="mx-auto w-100 max-w-sm d-grid gap-2">
                        <button
                          type="button"
                          disabled={graduating}
                          onClick={handleGraduateEveryone}
                          className="btn btn-primary py-2.5 text-sm"
                        >
                          {graduating
                            ? 'Promoting Students...'
                            : 'Confirm Promotion'}
                        </button>
                        <button
                          type="button"
                          onClick={goBackSection}
                          className="btn btn-outline-secondary py-2 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="col-12 col-lg-5">
                    <form
                      onSubmit={handleCreateSession}
                      className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3"
                    >
                      <div className="d-flex align-items-center gap-2">
                        <Calendar className="h-4 w-4 text-[#5C3A21] dark:text-[#D4A373]" />
                        <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                          Academic Sessions
                        </h3>
                      </div>

                      <div className="input-group input-group-sm">
                        <input
                          type="text"
                          required
                          value={newSessionName}
                          onChange={(e) => setNewSessionName(e.target.value)}
                          placeholder="e.g. 2027/2028"
                          className="form-control font-mono-tabular"
                        />
                        <button type="submit" className="btn btn-primary px-3">
                          Create
                        </button>
                      </div>

                      <div className="list-group list-group-flush">
                        {sessions.map((s) => (
                          <div
                            key={s.id}
                            className="list-group-item d-flex align-items-center justify-content-between px-0 py-2.5 text-xs"
                          >
                            <span className="font-mono-tabular fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                              {s.name}
                            </span>
                            {s.isCurrent ? (
                              <span className="fw-bold text-[#5C3A21] dark:text-[#D4A373]">
                                Active Session
                              </span>
                            ) : (
                              <span className="text-[#8C6B53] dark:text-[#9E816C]">
                                Archived
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          {/* Mobile/Tablet Admin Session & Interface Card */}
          <div className="d-lg-none card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3">
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-3">
              <div className="min-w-0">
                <p className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] truncate mb-0">
                  {user.fullName || 'Super Admin'}
                </p>
                <p className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate mb-0">
                  Administrator Session ·{' '}
                  {platform === 'ios'
                    ? 'iOS UI'
                    : platform === 'android'
                      ? 'Android UI'
                      : 'Desktop UI'}
                </p>
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="btn btn-outline-danger btn-sm d-inline-flex align-items-center gap-1.5 px-3 py-2 text-xs shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Log Out</span>
              </button>
            </div>

            <div className="pt-2.5 border-top border-[#E6D9CC] dark:border-[#3D281D] d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-between gap-2">
              <span className="d-inline-flex align-items-center gap-1.5 text-xs text-[#6F4E37] dark:text-[#C9B29F]">
                <Smartphone className="h-3.5 w-3.5 text-[#5C3A21] dark:text-[#D4A373]" />
                Interface ({preference === 'auto' ? `Auto: ${detectedPlatform}` : 'Preview'})
              </span>
              <div className="grid grid-cols-3 sm:inline-flex gap-1.5 w-full sm:w-auto" role="group">
                {(
                  [
                    ['auto', 'Auto'],
                    ['android', 'Android'],
                    ['ios', 'iOS'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setPreference(mode)}
                    className={`btn btn-sm px-2.5 py-1.5 text-xs fw-semibold min-h-[40px] whitespace-nowrap ${
                      preference === mode
                        ? 'btn-primary'
                        : 'btn-outline-secondary border-[#D6C3B0] dark:border-[#4A3123]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* ==================== EDIT COURSE MODAL ==================== */}
      <AnimatePresence>
        {editingCourse && (
          <motion.div
            key="edit-course-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setEditingCourse(null)}
            className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#2B1810]/65 dark:bg-black/80 backdrop-blur-xs ${
              isIOS || isAndroid
                ? 'align-items-end align-items-sm-center p-0 p-sm-3'
                : 'align-items-center p-3'
            }`}
          >
            <motion.form
              initial={
                isIOS || isAndroid
                  ? { opacity: 0, y: 36 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                isIOS || isAndroid
                  ? { opacity: 0, y: 32 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              transition={
                isIOS
                  ? { type: 'spring', stiffness: 390, damping: 32 }
                  : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
              }
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleSaveCourseEdit}
              className={`card w-100 max-w-md max-h-[90dvh] overflow-y-auto bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-lg space-y-3 ${
                isIOS || isAndroid ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]' : ''
              }`}
            >
              <div className="d-flex align-items-center justify-content-between">
                <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                  Edit Course ({editingCourse.academicLevel})
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingCourse(null)}
                  className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="row g-2">
                <div className="col-6">
                  <label className="form-label text-xs fw-semibold mb-1">
                    Course Code
                  </label>
                  <input
                    type="text"
                    required
                    value={editingCourse.courseCode}
                    onChange={(e) =>
                      setEditingCourse({
                        ...editingCourse,
                        courseCode: e.target.value,
                      })
                    }
                    className="form-control form-control-sm"
                  />
                </div>
                <div className="col-6">
                  <label className="form-label text-xs fw-semibold mb-1">
                    Price (NGN)
                  </label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editingCourse.priceNgn}
                    onChange={(e) =>
                      setEditingCourse({
                        ...editingCourse,
                        priceNgn: Number(e.target.value),
                      })
                    }
                    className="form-control form-control-sm font-mono-tabular"
                  />
                </div>
              </div>
              <div className="row g-2">
                <div className="col-7">
                  <label className="form-label text-xs fw-semibold mb-1">
                    Course Title
                  </label>
                  <input
                    type="text"
                    required
                    value={editingCourse.title}
                    onChange={(e) =>
                      setEditingCourse({
                        ...editingCourse,
                        title: e.target.value,
                      })
                    }
                    className="form-control form-control-sm"
                  />
                </div>
                <div className="col-5">
                  <label className="form-label text-xs fw-semibold mb-1">
                    Semester
                  </label>
                  <select
                    value={editingCourse.semesterNumber === 2 ? 2 : 1}
                    onChange={(e) =>
                      setEditingCourse({
                        ...editingCourse,
                        semesterNumber: Number(e.target.value) === 2 ? 2 : 1,
                      })
                    }
                    className="form-select form-select-sm fw-semibold"
                  >
                    <option value={1}>First Semester</option>
                    <option value={2}>Second Semester</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editingCourse.description}
                  onChange={(e) =>
                    setEditingCourse({
                      ...editingCourse,
                      description: e.target.value,
                    })
                  }
                  className="form-control form-control-sm"
                />
              </div>
              <label className="form-check-label d-flex align-items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editingCourse.isActive}
                  onChange={(e) =>
                    setEditingCourse({
                      ...editingCourse,
                      isActive: e.target.checked,
                    })
                  }
                  className="form-check-input mt-0"
                />
                Activate for student payment
              </label>
              <button
                type="submit"
                disabled={savingCourseEdit}
                className="btn btn-primary w-100 py-2 text-sm"
              >
                {savingCourseEdit ? 'Saving...' : 'Save Course Changes'}
              </button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== EDIT LECTURE MODAL ==================== */}
      <AnimatePresence>
        {editingLecture && (
          <motion.div
            key="edit-lecture-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setEditingLecture(null)}
            className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#2B1810]/65 dark:bg-black/80 backdrop-blur-xs ${
              isIOS || isAndroid
                ? 'align-items-end align-items-sm-center p-0 p-sm-3'
                : 'align-items-center p-3'
            }`}
          >
            <motion.form
              initial={
                isIOS || isAndroid
                  ? { opacity: 0, y: 36 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                isIOS || isAndroid
                  ? { opacity: 0, y: 32 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              transition={
                isIOS
                  ? { type: 'spring', stiffness: 390, damping: 32 }
                  : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
              }
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleSaveLectureEdit}
              className={`card w-100 max-w-md max-h-[90dvh] overflow-y-auto bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-lg space-y-3 ${
                isIOS || isAndroid ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]' : ''
              }`}
            >
              {(isIOS || isAndroid) && (
                <div className="d-sm-none mx-auto mb-1 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123]" aria-hidden="true" />
              )}
              <div className="d-flex align-items-center justify-content-between">
                <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF]">
                  Edit Lecture Topic
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setEditingLecture(null);
                    setEditLecFile(null);
                    setEditLecVideoFile(null);
                    setEditLecClearAudio(false);
                    setEditLecClearVideo(false);
                    if (editLecFileInputRef.current) editLecFileInputRef.current.value = '';
                    if (editLecVideoInputRef.current) editLecVideoInputRef.current.value = '';
                  }}
                  className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Course Code
                </label>
                <input
                  type="text"
                  required
                  value={editingLecture.courseCode}
                  onChange={(e) =>
                    setEditingLecture({
                      ...editingLecture,
                      courseCode: e.target.value,
                    })
                  }
                  className="form-control form-control-sm"
                />
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Topic Title
                </label>
                <input
                  type="text"
                  required
                  value={editingLecture.topicTitle}
                  onChange={(e) =>
                    setEditingLecture({
                      ...editingLecture,
                      topicTitle: e.target.value,
                    })
                  }
                  className="form-control form-control-sm"
                />
              </div>
              <div>
                <label className="form-label text-xs fw-semibold mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editingLecture.description}
                  onChange={(e) =>
                    setEditingLecture({
                      ...editingLecture,
                      description: e.target.value,
                    })
                  }
                  className="form-control form-control-sm"
                />
              </div>
              <div className="p-2.5 rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] space-y-2">
                <div>
                  <label className="form-label text-xs fw-semibold mb-1">
                    {editingLecture.hasAudio === false
                      ? 'Add Audio File (Optional)'
                      : editingLecture.audioMissing
                        ? 'Upload Replacement Audio File'
                        : 'Replace Audio File (Optional)'}
                  </label>
                  <input
                    ref={editLecFileInputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.ogg,.aac,.webm,.flac"
                    onChange={(e) => {
                      setEditLecFile(e.target.files?.[0] || null);
                      if (e.target.files?.[0]) setEditLecClearAudio(false);
                    }}
                    className="form-control form-control-sm"
                  />
                  {editingLecture.hasAudio !== false &&
                    !editLecFile &&
                    Boolean(editingLecture.hasVideo || editLecVideoFile) && (
                      <label className="form-check-label d-flex align-items-center gap-2 text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mt-1.5">
                        <input
                          type="checkbox"
                          checked={editLecClearAudio}
                          onChange={(e) => setEditLecClearAudio(e.target.checked)}
                          className="form-check-input mt-0"
                        />
                        Remove audio track (keep video only)
                      </label>
                    )}
                </div>

                <div>
                  <label className="form-label text-xs fw-semibold mb-1">
                    {!editingLecture.hasVideo
                      ? 'Add Video File (Optional · .mp4, .webm, .mov)'
                      : editingLecture.videoMissing
                        ? 'Upload Replacement Video File'
                        : 'Replace Video File (Optional)'}
                  </label>
                  <input
                    ref={editLecVideoInputRef}
                    type="file"
                    accept="video/*,.mp4,.webm,.mov,.m4v,.mkv,.avi,.ogv"
                    onChange={(e) => {
                      setEditLecVideoFile(e.target.files?.[0] || null);
                      if (e.target.files?.[0]) setEditLecClearVideo(false);
                    }}
                    className="form-control form-control-sm"
                  />
                  {editingLecture.hasVideo &&
                    !editLecVideoFile &&
                    Boolean(editingLecture.hasAudio !== false || editLecFile) && (
                      <label className="form-check-label d-flex align-items-center gap-2 text-[11px] text-[#6F4E37] dark:text-[#C9B29F] mt-1.5">
                        <input
                          type="checkbox"
                          checked={editLecClearVideo}
                          onChange={(e) => setEditLecClearVideo(e.target.checked)}
                          className="form-check-input mt-0"
                        />
                        Remove video track (keep audio only)
                      </label>
                    )}
                </div>
              </div>
              <label className="form-check-label d-flex align-items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editingLecture.allowOfflineDownload}
                  onChange={(e) =>
                    setEditingLecture({
                      ...editingLecture,
                      allowOfflineDownload: e.target.checked,
                    })
                  }
                  className="form-check-input mt-0"
                />
                Allow offline app audio vault download
              </label>
              <button
                type="submit"
                disabled={savingLectureEdit}
                className="btn btn-primary w-100 py-2 text-sm fw-bold"
              >
                {savingLectureEdit
                  ? editLectureUploadPct > 0
                    ? `Uploading Media (${editLectureUploadPct}%)...`
                    : 'Saving...'
                  : 'Save Changes'}
              </button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== INSPECT STUDENT MODAL ==================== */}
      <AnimatePresence>
        {inspectedStudent && (
          <motion.div
            key="inspect-student-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setInspectedStudent(null)}
            className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#2B1810]/65 dark:bg-black/80 backdrop-blur-xs ${
              isIOS || isAndroid
                ? 'align-items-end align-items-sm-center p-0 p-sm-3'
                : 'align-items-center p-3'
            }`}
          >
            <motion.div
              initial={
                isIOS || isAndroid
                  ? { opacity: 0, y: 36 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                isIOS || isAndroid
                  ? { opacity: 0, y: 32 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              transition={
                isIOS
                  ? { type: 'spring', stiffness: 390, damping: 32 }
                  : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
              }
              onClick={(e) => e.stopPropagation()}
              className={`card max-h-[92dvh] w-100 max-w-2xl overflow-y-auto bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-lg space-y-4 ${
                isIOS || isAndroid ? 'rounded-t-[26px] rounded-b-none sm:rounded-[20px]' : ''
              }`}
            >
              {(isIOS || isAndroid) && (
                <div className="d-sm-none mx-auto mb-1 h-1 w-10 rounded-full bg-[#D6C3B0] dark:bg-[#4A3123]" aria-hidden="true" />
              )}
              <div className="d-flex align-items-start justify-content-between gap-2">
                <div className="min-w-0">
                  <h3 className="h5 fw-bold truncate text-[#2B1810] dark:text-[#FFFFFF]">
                    {inspectedStudent.student.fullName}
                  </h3>
                  <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] text-break mb-0">
                    {inspectedStudent.student.email} ·{' '}
                    <strong className="text-[#5C3A21] dark:text-[#D4A373]">
                      {inspectedStudent.student.academicLevel}
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedStudent(null)}
                  className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F] shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="row g-3 rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] p-3">
                <div className="col-12 col-sm-6 space-y-2">
                  <p className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                    Grant Course Access
                  </p>
                  <select
                    value={grantCourseId}
                    onChange={(e) => setGrantCourseId(e.target.value)}
                    className="form-select form-select-sm"
                  >
                    {allSessionCourses.length === 0 ? (
                      <option value="">No courses available in session</option>
                    ) : (
                      allSessionCourses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.academicLevel} · {c.courseCode} — {c.title} (₦
                          {c.priceNgn.toLocaleString()})
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={!grantCourseId}
                    onClick={async () => {
                      if (!grantCourseId) return;
                      await grantStudentCourseAccessInFirestore(
                        inspectedStudent.student,
                        Number(grantCourseId)
                      );
                      await handleInspectStudent(inspectedStudent.student.uid);
                      await loadStudents();
                    }}
                    className="btn btn-primary btn-sm px-3 py-1.5 text-xs"
                  >
                    Unlock Course
                  </button>
                </div>

                <div className="col-12 col-sm-6 space-y-2">
                  <p className="text-xs fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                    Password Reset Assistance
                  </p>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await sendPasswordResetEmail(
                          auth,
                          inspectedStudent.student.email
                        );
                        setIssuedResetCode(
                          `Reset email sent to ${inspectedStudent.student.email}`
                        );
                      } catch (err) {
                        setErrorMsg(
                          err instanceof Error
                            ? err.message
                            : 'Unable to send password reset email.'
                        );
                      }
                    }}
                    className="btn btn-outline-secondary btn-sm px-3 py-1.5 text-xs border-[#D6C3B0] dark:border-[#4A3123]"
                  >
                    Send Password Reset Email
                  </button>
                  {issuedResetCode && (
                    <p className="text-xs font-mono-tabular text-[#5C3A21] dark:text-[#D4A373]">
                      <strong>{issuedResetCode}</strong>
                    </p>
                  )}
                </div>
              </div>

              <div>
                <h4 className="text-xs fw-bold text-uppercase text-[#6F4E37] dark:text-[#C9B29F] mb-2">
                  Course Payment History ({inspectedStudent.payments.length})
                </h4>
                {inspectedStudent.payments.length === 0 ? (
                  <p className="text-xs text-[#8C6B53] dark:text-[#9E816C]">
                    No payments yet.
                  </p>
                ) : (
                  <div className="list-group rounded-3 text-xs">
                    {inspectedStudent.payments.map((p) => (
                      <div
                        key={p.id}
                        className="list-group-item d-flex justify-content-between gap-2"
                      >
                        <span className="truncate">
                          {p.courseCode
                            ? `${p.courseCode}${p.courseTitle ? ` — ${p.courseTitle}` : ''}`
                            : `${p.sessionName} · ${
                                p.semesterNumber === 2
                                  ? 'Second Semester'
                                  : 'First Semester'
                              }`}{' '}
                          ({p.academicLevel})
                        </span>
                        <span className="font-mono-tabular fw-bold text-[#5C3A21] dark:text-[#D4A373] shrink-0">
                          ₦{p.amountNgn.toLocaleString()} ({p.status})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="text-xs fw-bold text-uppercase text-[#6F4E37] dark:text-[#C9B29F] mb-2">
                  Learning Progress ({inspectedStudent.progress.length})
                </h4>
                {inspectedStudent.progress.length === 0 ? (
                  <p className="text-xs text-[#8C6B53] dark:text-[#9E816C]">
                    No listening activity yet.
                  </p>
                ) : (
                  <div className="list-group rounded-3 text-xs">
                    {inspectedStudent.progress.map((pr) => (
                      <div
                        key={pr.lectureId}
                        className="list-group-item d-flex justify-content-between"
                      >
                        <span className="truncate pe-3">{pr.topicTitle}</span>
                        <span className="font-mono-tabular shrink-0 text-[#6F4E37] dark:text-[#C9B29F]">
                          {pr.status} ({formatDuration(pr.positionSeconds)})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="pt-2 border-top border-[#E6D9CC] dark:border-[#3D281D]">
                {!confirmDeleteModalStudent ? (
                  <div className="d-flex justify-content-end">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteModalStudent(true)}
                      className="btn btn-outline-danger btn-sm px-3 py-1.5 text-xs d-inline-flex align-items-center gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete Student Account</span>
                    </button>
                  </div>
                ) : (
                  <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 rounded-2 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs">
                    <span className="text-red-700 dark:text-red-300 fw-semibold">
                      Permanently delete {inspectedStudent.student.fullName}&apos;s account and history?
                    </span>
                    <div className="d-flex gap-1.5">
                      <button
                        type="button"
                        disabled={deletingStudentId === inspectedStudent.student.id}
                        onClick={() =>
                          handleDeleteStudent(
                            inspectedStudent.student.uid,
                            inspectedStudent.student.id,
                            inspectedStudent.student.fullName
                          )
                        }
                        className="btn btn-danger btn-sm px-2.5 py-1 text-xs"
                      >
                        {deletingStudentId === inspectedStudent.student.id
                          ? 'Deleting...'
                          : 'Confirm Delete'}
                      </button>
                      <button
                        type="button"
                        disabled={deletingStudentId === inspectedStudent.student.id}
                        onClick={() => setConfirmDeleteModalStudent(false)}
                        className="btn btn-outline-secondary btn-sm px-2 py-1 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reset Total Revenue Confirmation Modal */}
      <AnimatePresence>
        {confirmResetRevenueModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 d-flex align-items-center justify-content-center bg-black/60 p-3 backdrop-blur-sm"
            onClick={() => !resettingRevenue && setConfirmResetRevenueModal(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18 }}
              onClick={(e) => e.stopPropagation()}
              className="card w-100 max-w-md bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 p-sm-5 shadow-lg space-y-4"
            >
              <div className="d-flex align-items-start justify-content-between gap-2">
                <div className="d-flex align-items-center gap-2.5">
                  <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-3 bg-red-100 dark:bg-red-950/50 text-red-600 dark:text-red-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                      Reset Total Revenue to ₦0?
                    </h3>
                    <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                      New counter starts from now
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={resettingRevenue}
                  onClick={() => setConfirmResetRevenueModal(false)}
                  className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="text-xs leading-relaxed text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                This resets the dashboard and payment summary <strong>Total Revenue</strong> back to{' '}
                <strong className="font-mono-tabular text-[#5C3A21] dark:text-[#D4A373]">₦0</strong>.
                Only new course payments verified after this reset will add to Total Revenue. Existing students will keep access to courses they already paid for.
              </p>

              <div className="d-flex flex-column flex-sm-row justify-content-end gap-2">
                <button
                  type="button"
                  disabled={resettingRevenue}
                  onClick={() => setConfirmResetRevenueModal(false)}
                  className="btn btn-outline-secondary btn-sm px-3 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={resettingRevenue}
                  onClick={handleResetTotalRevenue}
                  className="btn btn-danger btn-sm px-3.5 py-2 text-xs fw-semibold d-inline-flex align-items-center justify-content-center gap-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{resettingRevenue ? 'Resetting...' : 'Yes, Reset Revenue to ₦0'}</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {previewLecture && (
          <AudioPlayerBar
            key="admin-preview-player"
            user={user}
            lecture={previewLecture}
            playlist={lectures.filter((l) => l.hasAudio !== false && !l.audioMissing)}
            sidebarBreakpoint="lg"
            onSelectLecture={setPreviewLecture}
            onProgressUpdated={() => {}}
            onClose={() => setPreviewLecture(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {previewVideoLecture && (
          <VideoPlayerModal
            key="admin-preview-video"
            user={user}
            lecture={previewVideoLecture}
            onProgressUpdated={() => {}}
            onClose={() => setPreviewVideoLecture(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {previewPdf && (
          <PdfReaderModal
            key="admin-preview-pdf"
            pdf={previewPdf}
            onClose={() => setPreviewPdf(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

const CourseRowCard: React.FC<{
  course: CourseRow;
  index: number;
  total: number;
  isSelected: boolean;
  confirmDelete: boolean;
  onSelect: () => void;
  onToggleActive: () => Promise<void>;
  onMove: (direction: -1 | 1) => Promise<void>;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => Promise<void>;
}> = ({
  course,
  index,
  total,
  isSelected,
  confirmDelete,
  onSelect,
  onToggleActive,
  onMove,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) => {
  const semLabel =
    course.semesterNumber === 2 ? 'Second Semester' : 'First Semester';

  return (
    <div
      className={`list-group-item p-3 p-sm-4 space-y-2.5 ${
        isSelected ? 'bg-[#F3ECE4]/70 dark:bg-[#261912]' : ''
      }`}
    >
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-2">
        <div className="min-w-0 flex-grow-1">
          <div className="d-flex flex-wrap align-items-center gap-2">
            <span className="font-mono-tabular text-xs fw-bold text-[#5C3A21] dark:text-[#D4A373]">
              {course.courseCode}
            </span>
            <span aria-hidden="true" className="text-[#D6C3B0] dark:text-[#4A3123]">
              ·
            </span>
            <span className="text-[11px] fw-semibold text-[#6F4E37] dark:text-[#C9B29F]">
              {semLabel}
            </span>
            <span aria-hidden="true" className="text-[#D6C3B0] dark:text-[#4A3123]">
              ·
            </span>
            <span
              className={`text-[11px] fw-bold ${
                course.isActive
                  ? 'text-[#5C3A21] dark:text-[#D4A373]'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {course.isActive ? 'Open for Payment' : 'Inactive'}
            </span>
          </div>

          <h4 className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0.5 mt-0.5">
            {course.title}
          </h4>

          <p className="text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F] mb-0">
            {course.audioCount ?? course.lectureCount ?? 0} Audio · {course.videoCount ?? 0} Video · {course.pdfCount ?? 0} Notes
          </p>
        </div>

        <div className="d-flex align-items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => onMove(-1)}
            className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F] disabled:opacity-30"
            title="Move course up"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={index === total - 1}
            onClick={() => onMove(1)}
            className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F] disabled:opacity-30"
            title="Move course down"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onEdit}
            className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373]"
            title="Edit course"
          >
            <Edit3 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRequestDelete}
            className="btn btn-link p-1 text-[#8C6B53] hover:text-red-600 dark:hover:text-red-400"
            title="Delete course"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {confirmDelete && (
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 rounded-2 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs">
          <span className="text-red-700 dark:text-red-300 fw-semibold">
            Delete {course.courseCode} and all its lectures &amp; notes?
          </span>
          <div className="d-flex gap-1.5">
            <button
              type="button"
              onClick={onConfirmDelete}
              className="btn btn-danger btn-sm px-2.5 py-1 text-xs"
            >
              Confirm Delete
            </button>
            <button
              type="button"
              onClick={onCancelDelete}
              className="btn btn-outline-secondary btn-sm px-2 py-1 text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-between gap-2 pt-1">
        <span className="text-xs font-mono-tabular fw-bold text-[#5C3A21] dark:text-[#D4A373]">
          Course Fee: ₦{course.priceNgn.toLocaleString()}
        </span>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <button
            type="button"
            onClick={onToggleActive}
            className={`btn btn-sm flex-grow-1 flex-sm-grow-0 px-2.5 py-1.5 text-xs min-h-[40px] ${
              course.isActive
                ? 'btn-outline-danger'
                : 'btn-outline-secondary border-[#D6C3B0] dark:border-[#4A3123]'
            }`}
          >
            {course.isActive ? 'Deactivate' : 'Activate'}
          </button>

          <button
            type="button"
            onClick={onSelect}
            className="btn btn-sm btn-primary flex-grow-1 flex-sm-grow-0 d-inline-flex align-items-center justify-content-center gap-1.5 px-3 py-1.5 text-xs fw-semibold min-h-[40px]"
          >
            <span>Manage Course</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
