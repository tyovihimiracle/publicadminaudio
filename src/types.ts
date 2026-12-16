export type AcademicLevel =
  | '100 Level'
  | '200 Level'
  | '300 Level'
  | '400 Level'
  | 'Graduated';

export interface UserProfile {
  id: number;
  uid: string;
  fullName: string;
  email: string;
  role: 'student' | 'admin';
  academicLevel: AcademicLevel;
  currentSessionId: number | null;
  needsOnboarding: boolean;
  termsAcceptedVersion?: string | null;
  termsAcceptedAt?: string | null;
  createdAt: string;
}

export interface AcademicSession {
  id: number;
  name: string;
  isCurrent: boolean;
  createdAt: string;
}

export interface LectureProgressInfo {
  positionSeconds: number;
  status: 'not_started' | 'in_progress' | 'completed';
  updatedAt: string | null;
}

export interface LectureItem {
  id: number;
  sessionId: number;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
  topicOrder: number;
  courseCode: string;
  courseTitle?: string;
  topicTitle: string;
  description: string;
  durationSeconds: number;
  audioMimeType: string;
  audioSizeBytes: number;
  videoMimeType?: string;
  videoSizeBytes?: number;
  hasAudio?: boolean;
  hasVideo?: boolean;
  audioFileName?: string | null;
  videoFileName?: string | null;
  allowOfflineDownload: boolean;
  locked: boolean;
  audioMissing?: boolean;
  videoMissing?: boolean;
  transcriptAvailable?: boolean;
  transcriptText?: string;
  progress: LectureProgressInfo | null;
}

export interface PdfMaterialItem {
  id: number;
  sessionId: number;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
  lectureId: number | null;
  courseCode?: string;
  courseTitle?: string;
  title: string;
  category: string;
  fileName?: string | null;
  fileSizeBytes: number;
  locked: boolean;
}

export type CbtOptionLetter = 'A' | 'B' | 'C' | 'D' | 'E';

export interface StudentCbtAttemptSummary {
  id: number;
  status: 'in_progress' | 'submitted';
  score: number | null;
  totalQuestions: number;
  percentage: number | null;
  passed: boolean | null;
  startedAt: string;
  expiresAt: string;
  submittedAt: string | null;
}

export interface CourseCbtSummary {
  examId: number;
  courseId?: number | null;
  title: string;
  instructions: string;
  durationMinutes: number;
  passMarkPercent: number;
  questionCount: number;
  isPublished: boolean;
  attempt: StudentCbtAttemptSummary | null;
}

export type SemesterCbtSummary = CourseCbtSummary;

export interface CourseRow {
  id: number;
  sessionId: number;
  academicLevel: string;
  semesterNumber: number;
  courseCode: string;
  title: string;
  description: string;
  priceNgn: number;
  isActive: boolean;
  sortOrder: number;
  lectureCount?: number;
  audioCount?: number;
  videoCount?: number;
  pdfCount?: number;
  totalDurationSeconds?: number;
  hasCbt?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CourseBlock {
  id: number;
  sessionId: number;
  academicLevel: string;
  semesterNumber: number;
  courseCode: string;
  title: string;
  description: string;
  priceNgn: number;
  isActive: boolean;
  sortOrder: number;
  isPaid: boolean;
  accessStatus: 'paid' | 'available' | 'not_activated' | 'locked';
  lectureCount: number;
  audioCount?: number;
  videoCount?: number;
  pdfCount: number;
  totalDurationSeconds: number;
  lectures: LectureItem[];
  pdfs: PdfMaterialItem[];
  cbtExam?: CourseCbtSummary | null;
}

export interface SemesterBlock {
  semesterNumber: 1 | 2;
  label: string;
  priceNgn: number;
  isActive: boolean;
  isPaid: boolean;
  accessStatus: 'paid' | 'available' | 'not_activated' | 'locked';
  description: string;
  lectureCount: number;
  pdfCount: number;
  totalDurationSeconds: number;
  lectures: LectureItem[];
  pdfs: PdfMaterialItem[];
  cbtExam: CourseCbtSummary | null;
}

export interface PaymentRecord {
  id: number;
  userUid?: string;
  userId: number;
  sessionId: number;
  courseId?: number | null;
  courseCode?: string | null;
  courseTitle?: string | null;
  sessionName?: string;
  studentName?: string;
  studentEmail?: string;
  academicLevel: string;
  semesterNumber: number;
  amountNgn: number;
  reference: string;
  provider: string;
  status: 'pending' | 'verified' | 'failed';
  paidAt: string | null;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  userId: number;
  title: string;
  message: string;
  type:
    | 'promotion'
    | 'graduation'
    | 'semester_active'
    | 'course_active'
    | 'payment'
    | 'info';
  ctaLabel: string | null;
  targetLevel: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface StudentDashboardPayload {
  user: UserProfile;
  currentSession: AcademicSession;
  selectedSession: AcademicSession;
  selectedLevel: string;
  accessibleLevels: string[];
  sessions: AcademicSession[];
  courses: CourseBlock[];
  payments: PaymentRecord[];
  notifications: NotificationItem[];
}

export interface SemesterConfigRow {
  id: number;
  sessionId: number;
  academicLevel: string;
  semesterNumber: number;
  isActive: boolean;
  priceNgn: number;
  description: string;
}

export interface AdminOverviewPayload {
  stats: {
    totalStudents: number;
    levelCounts: Record<string, number>;
    totalVerifiedPayments: number;
    totalRevenueNgn: number;
    totalLectures: number;
    totalPdfs: number;
    activeSemestersCount: number;
    activeCoursesCount?: number;
    totalCoursesCount?: number;
    totalTextbookPages?: number;
    totalCbtExams?: number;
    transcribedLecturesCount?: number;
    revenueResetAt?: string | null;
  };
  currentSession: AcademicSession;
  sessions: AcademicSession[];
  activeSemesters: SemesterConfigRow[];
  activeCourses?: CourseRow[];
  recentPayments: PaymentRecord[];
}

export interface StudentCbtQuestionItem {
  id: number;
  displayOrder: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
}

export interface StudentCbtSessionPayload {
  attempt: {
    id: number;
    examId: number;
    status: 'in_progress' | 'submitted';
    startedAt: string;
    expiresAt: string;
    submittedAt: string | null;
    totalQuestions: number;
    answers: Record<string, CbtOptionLetter>;
    flagged: number[];
    score: number | null;
    percentage: number | null;
    passed: boolean | null;
  };
  exam: {
    id: number;
    sessionId: number;
    courseId?: number | null;
    courseCode?: string | null;
    courseTitle?: string | null;
    academicLevel: string;
    semesterNumber: number;
    title: string;
    instructions: string;
    durationMinutes: number;
    passMarkPercent: number;
  };
  questions: StudentCbtQuestionItem[];
  serverTime: string;
}

export interface StudentCbtReviewItem {
  id: number;
  displayOrder: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
  selectedOption: CbtOptionLetter | null;
  correctOption: CbtOptionLetter;
  isCorrect: boolean;
}

export interface StudentCbtResultPayload {
  attempt: StudentCbtAttemptSummary & { examId: number };
  exam: {
    id: number;
    courseId?: number | null;
    courseCode?: string | null;
    courseTitle?: string | null;
    academicLevel: string;
    semesterNumber: number;
    title: string;
    durationMinutes: number;
    passMarkPercent: number;
  };
  review: StudentCbtReviewItem[];
}

export interface AdminCbtQuestionRow {
  id: number;
  examId: number;
  questionNumber: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
  correctOption: CbtOptionLetter;
}

export interface AdminCbtAttemptRow {
  id: number;
  userId: number;
  studentName: string;
  studentEmail: string;
  status: 'in_progress' | 'submitted';
  score: number | null;
  totalQuestions: number;
  percentage: number | null;
  passed: boolean | null;
  startedAt: string;
  submittedAt: string | null;
}

export interface AdminCbtOverviewSlot {
  courseId: number;
  courseCode: string;
  courseTitle: string;
  academicLevel: string;
  semesterNumber: number;
  examId: number | null;
  title: string | null;
  questionCount: number;
  isPublished: boolean;
  attemptCount: number;
}

export interface AdminCbtExamPayload {
  exam: {
    id: number;
    sessionId: number;
    courseId?: number | null;
    courseCode?: string | null;
    courseTitle?: string | null;
    academicLevel: string;
    semesterNumber: number;
    title: string;
    instructions: string;
    durationMinutes: number;
    passMarkPercent: number;
    questionsFileName: string | null;
    answersFileName: string | null;
    sourceSummary?: string;
    isPublished: boolean;
    updatedAt: string;
  } | null;
  questions: AdminCbtQuestionRow[];
  attempts: AdminCbtAttemptRow[];
  slots: AdminCbtOverviewSlot[];
  courses?: CourseRow[];
  sourceReadiness?: {
    uploadedAudioCount: number;
    transcribedAudioCount: number;
    totalLectureCount: number;
    matchingTextbookCount: number;
    matchingBookTitles: string[];
    lectures: Array<{
      id: number;
      courseCode: string;
      topicTitle: string;
      hasRealAudio: boolean;
      transcribed: boolean;
    }>;
  };
}

export interface TextbookImageItem {
  id: number;
  sessionId: number | null;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
  bookTitle: string;
  courseCode: string;
  pageOrder: number;
  pageLabel: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  indexed: boolean;
  extractedPreview: string;
  imageMissing?: boolean;
  createdAt: string;
}

export interface AiTextbookCitation {
  id: number;
  sourceType?: 'textbook' | 'lecture';
  bookTitle: string;
  courseCode: string;
  pageLabel: string;
  academicLevel: string;
}

export interface AiWebSource {
  title: string;
  uri: string;
}

export interface AiChatMessageItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: AiTextbookCitation[];
  webSources: AiWebSource[];
  refused: boolean;
  createdAt: string;
}

export interface AiTutorContextPayload {
  textbooks: Array<{
    bookTitle: string;
    courseCode: string;
    academicLevel: string;
    semesterNumber: number;
    pageCount: number;
  }>;
  totalPages: number;
  uploadedAudioCount?: number;
  messages: AiChatMessageItem[];
}
