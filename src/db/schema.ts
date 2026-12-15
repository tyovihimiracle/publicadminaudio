import { relations } from 'drizzle-orm';
import {
  boolean,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const academicSessions = pgTable('academic_sessions', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  isCurrent: boolean('is_current').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  role: text('role').notNull().default('student'),
  academicLevel: text('academic_level').notNull().default('100 Level'),
  currentSessionId: integer('current_session_id').references(
    () => academicSessions.id,
    { onDelete: 'set null' }
  ),
  needsOnboarding: boolean('needs_onboarding').notNull().default(false),
  resetTokenHash: text('reset_token_hash'),
  resetExpiresAt: timestamp('reset_expires_at'),
  tokenEpoch: integer('token_epoch').notNull().default(1),
  termsAcceptedVersion: text('terms_accepted_version'),
  termsAcceptedAt: timestamp('terms_accepted_at'),
  termsAcceptedIp: text('terms_accepted_ip'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const semesterConfigs = pgTable(
  'semester_configs',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => academicSessions.id, { onDelete: 'cascade' })
      .notNull(),
    academicLevel: text('academic_level').notNull(),
    semesterNumber: integer('semester_number').notNull(),
    isActive: boolean('is_active').notNull().default(false),
    priceNgn: integer('price_ngn').notNull().default(2500),
    description: text('description').notNull().default(''),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('semester_configs_session_level_sem_idx').on(
      table.sessionId,
      table.academicLevel,
      table.semesterNumber
    ),
  ]
);

export const courses = pgTable('courses', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id')
    .references(() => academicSessions.id, { onDelete: 'cascade' })
    .notNull(),
  academicLevel: text('academic_level').notNull(),
  semesterNumber: integer('semester_number').notNull().default(1),
  courseCode: text('course_code').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  priceNgn: integer('price_ngn').notNull().default(1500),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const lectures = pgTable('lectures', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id')
    .references(() => academicSessions.id, { onDelete: 'cascade' })
    .notNull(),
  courseId: integer('course_id').references(() => courses.id, {
    onDelete: 'cascade',
  }),
  academicLevel: text('academic_level').notNull(),
  semesterNumber: integer('semester_number').notNull(),
  topicOrder: integer('topic_order').notNull().default(1),
  courseCode: text('course_code').notNull().default('PAD 101'),
  topicTitle: text('topic_title').notNull(),
  description: text('description').notNull().default(''),
  durationSeconds: integer('duration_seconds').notNull().default(180),
  audioFileName: text('audio_file_name'),
  audioMimeType: text('audio_mime_type').notNull().default('audio/wav'),
  audioSizeBytes: integer('audio_size_bytes').notNull().default(0),
  videoFileName: text('video_file_name'),
  videoMimeType: text('video_mime_type').notNull().default('video/mp4'),
  videoSizeBytes: integer('video_size_bytes').notNull().default(0),
  allowOfflineDownload: boolean('allow_offline_download').notNull().default(true),
  transcriptText: text('transcript_text').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const pdfMaterials = pgTable('pdf_materials', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id')
    .references(() => academicSessions.id, { onDelete: 'cascade' })
    .notNull(),
  courseId: integer('course_id').references(() => courses.id, {
    onDelete: 'cascade',
  }),
  academicLevel: text('academic_level').notNull(),
  semesterNumber: integer('semester_number').notNull(),
  lectureId: integer('lecture_id').references(() => lectures.id, {
    onDelete: 'set null',
  }),
  title: text('title').notNull(),
  category: text('category').notNull().default('Lecture Note'),
  fileName: text('file_name').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  sessionId: integer('session_id')
    .references(() => academicSessions.id, { onDelete: 'cascade' })
    .notNull(),
  courseId: integer('course_id').references(() => courses.id, {
    onDelete: 'set null',
  }),
  academicLevel: text('academic_level').notNull(),
  semesterNumber: integer('semester_number').notNull(),
  amountNgn: integer('amount_ngn').notNull(),
  reference: text('reference').notNull().unique(),
  provider: text('provider').notNull().default('Paystack'),
  status: text('status').notNull().default('pending'),
  noRefundAcceptedAt: timestamp('no_refund_accepted_at'),
  paidAt: timestamp('paid_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const lectureProgress = pgTable(
  'lecture_progress',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lectureId: integer('lecture_id')
      .references(() => lectures.id, { onDelete: 'cascade' })
      .notNull(),
    positionSeconds: integer('position_seconds').notNull().default(0),
    status: text('status').notNull().default('not_started'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('lecture_progress_user_lecture_idx').on(
      table.userId,
      table.lectureId
    ),
  ]
);

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  type: text('type').notNull().default('info'),
  ctaLabel: text('cta_label'),
  targetLevel: text('target_level'),
  isRead: boolean('is_read').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const appSettings = pgTable('app_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const cbtExams = pgTable(
  'cbt_exams',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => academicSessions.id, { onDelete: 'cascade' })
      .notNull(),
    courseId: integer('course_id').references(() => courses.id, {
      onDelete: 'cascade',
    }),
    academicLevel: text('academic_level').notNull(),
    semesterNumber: integer('semester_number').notNull().default(1),
    title: text('title').notNull(),
    instructions: text('instructions')
      .notNull()
      .default(
        'Read each question carefully. Select the best option (A–D). You may navigate between previous and next questions, flag questions for review, and submit before the timer expires.'
      ),
    durationMinutes: integer('duration_minutes').notNull().default(30),
    passMarkPercent: integer('pass_mark_percent').notNull().default(50),
    questionsFileName: text('questions_file_name'),
    answersFileName: text('answers_file_name'),
    sourceSummary: text('source_summary').notNull().default(''),
    isPublished: boolean('is_published').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('cbt_exams_course_idx').on(table.courseId)]
);

export const cbtQuestions = pgTable('cbt_questions', {
  id: serial('id').primaryKey(),
  examId: integer('exam_id')
    .references(() => cbtExams.id, { onDelete: 'cascade' })
    .notNull(),
  questionNumber: integer('question_number').notNull(),
  questionText: text('question_text').notNull(),
  optionA: text('option_a').notNull(),
  optionB: text('option_b').notNull(),
  optionC: text('option_c').notNull(),
  optionD: text('option_d').notNull(),
  optionE: text('option_e'),
  correctOption: text('correct_option').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const cbtAttempts = pgTable('cbt_attempts', {
  id: serial('id').primaryKey(),
  examId: integer('exam_id')
    .references(() => cbtExams.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  questionOrderJson: text('question_order_json').notNull(),
  answersJson: text('answers_json').notNull().default('{}'),
  flaggedJson: text('flagged_json').notNull().default('[]'),
  status: text('status').notNull().default('in_progress'),
  score: integer('score'),
  totalQuestions: integer('total_questions').notNull().default(0),
  percentage: integer('percentage'),
  passed: boolean('passed'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  submittedAt: timestamp('submitted_at'),
});

export const mediaChunks = pgTable(
  'media_chunks',
  {
    id: serial('id').primaryKey(),
    fileName: text('file_name').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    totalChunks: integer('total_chunks').notNull().default(1),
    mimeType: text('mime_type').notNull(),
    totalSizeBytes: integer('total_size_bytes').notNull(),
    dataBase64: text('data_base64').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('media_chunks_file_chunk_idx').on(
      table.fileName,
      table.chunkIndex
    ),
  ]
);

export const textbookImages = pgTable('textbook_images', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id').references(() => academicSessions.id, {
    onDelete: 'set null',
  }),
  courseId: integer('course_id').references(() => courses.id, {
    onDelete: 'set null',
  }),
  academicLevel: text('academic_level').notNull().default('All Levels'),
  semesterNumber: integer('semester_number').notNull().default(0),
  bookTitle: text('book_title').notNull(),
  courseCode: text('course_code').notNull().default('PAD'),
  pageOrder: integer('page_order').notNull().default(1),
  pageLabel: text('page_label').notNull().default('Page 1'),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull().default('image/jpeg'),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  extractedText: text('extracted_text').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const aiChatMessages = pgTable('ai_chat_messages', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  scopeLevel: text('scope_level'),
  scopeSemester: integer('scope_semester'),
  citationsJson: text('citations_json').notNull().default('[]'),
  webSourcesJson: text('web_sources_json').notNull().default('[]'),
  refused: boolean('refused').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ one, many }) => ({
  currentSession: one(academicSessions, {
    fields: [users.currentSessionId],
    references: [academicSessions.id],
  }),
  payments: many(payments),
  progress: many(lectureProgress),
  notifications: many(notifications),
  cbtAttempts: many(cbtAttempts),
  aiChatMessages: many(aiChatMessages),
}));

export const academicSessionsRelations = relations(
  academicSessions,
  ({ many }) => ({
    semesterConfigs: many(semesterConfigs),
    courses: many(courses),
    lectures: many(lectures),
    pdfMaterials: many(pdfMaterials),
    payments: many(payments),
    cbtExams: many(cbtExams),
  })
);

export const coursesRelations = relations(courses, ({ one, many }) => ({
  session: one(academicSessions, {
    fields: [courses.sessionId],
    references: [academicSessions.id],
  }),
  lectures: many(lectures),
  pdfMaterials: many(pdfMaterials),
  payments: many(payments),
  cbtExams: many(cbtExams),
}));

export const lecturesRelations = relations(lectures, ({ one, many }) => ({
  session: one(academicSessions, {
    fields: [lectures.sessionId],
    references: [academicSessions.id],
  }),
  course: one(courses, {
    fields: [lectures.courseId],
    references: [courses.id],
  }),
  pdfMaterials: many(pdfMaterials),
  progressRecords: many(lectureProgress),
}));

export const cbtExamsRelations = relations(cbtExams, ({ one, many }) => ({
  session: one(academicSessions, {
    fields: [cbtExams.sessionId],
    references: [academicSessions.id],
  }),
  course: one(courses, {
    fields: [cbtExams.courseId],
    references: [courses.id],
  }),
  questions: many(cbtQuestions),
  attempts: many(cbtAttempts),
}));

export const cbtQuestionsRelations = relations(cbtQuestions, ({ one }) => ({
  exam: one(cbtExams, {
    fields: [cbtQuestions.examId],
    references: [cbtExams.id],
  }),
}));

export const cbtAttemptsRelations = relations(cbtAttempts, ({ one }) => ({
  exam: one(cbtExams, {
    fields: [cbtAttempts.examId],
    references: [cbtExams.id],
  }),
  user: one(users, {
    fields: [cbtAttempts.userId],
    references: [users.id],
  }),
}));
