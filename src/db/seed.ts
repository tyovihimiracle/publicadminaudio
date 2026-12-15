import fs from 'fs';
import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  academicSessions,
  cbtExams,
  courses,
  lectures,
  mediaChunks,
  pdfMaterials,
  semesterConfigs,
  textbookImages,
} from './schema.ts';
import {
  ensureSeedAudioFile,
  ensureSeedPdfFile,
  listExistingDbMediaNames,
  resolveAudioPath,
  resolvePdfPath,
  saveMediaBufferToDb,
} from '../lib/media-storage.ts';

export const ACADEMIC_LEVELS = [
  '100 Level',
  '200 Level',
  '300 Level',
  '400 Level',
] as const;

interface SeedCourseTemplate {
  courseCode: string;
  title: string;
  description: string;
  semesterNumber: 1 | 2;
  priceNgn: number;
  topics: Array<{
    topicTitle: string;
    description: string;
    durationSeconds: number;
    freqHz: number;
  }>;
}

const SEED_COURSES_BY_LEVEL: Record<string, SeedCourseTemplate[]> = {
  '100 Level': [
    {
      courseCode: 'PAD 101',
      title: 'Introduction to Public Administration',
      description:
        'Nature, scope, evolution, and core functions of public administration in modern democratic governance.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Meaning, Scope & Importance of Public Administration',
          description:
            'Foundations of public administration, politics-administration dichotomy, and public vs. private management.',
          durationSeconds: 32,
          freqHz: 261.63,
        },
        {
          topicTitle: 'Topic 2 — Approaches to the Study of Public Administration',
          description:
            'Institutional, behavioural, systems, and ecological approaches to analyzing public agencies.',
          durationSeconds: 28,
          freqHz: 392.0,
        },
        {
          topicTitle: 'Topic 3 — Administrative Agencies & Public Service Delivery',
          description:
            'Ministries, departments, agencies, and citizen-centered administrative accountability.',
          durationSeconds: 30,
          freqHz: 440.0,
        },
      ],
    },
    {
      courseCode: 'PAD 102',
      title: 'Constitutional Foundations & Nigerian Government',
      description:
        'Constitutionalism, separation of powers, federal structure, and public institutions in Nigeria.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Evolution of Nigerian Public Administration',
          description:
            'Pre-colonial administration, colonial indirect rule, and post-independence civil service reforms.',
          durationSeconds: 36,
          freqHz: 293.66,
        },
        {
          topicTitle: 'Topic 2 — Executive, Legislature & Judiciary Relations',
          description:
            'Checks and balances, constitutional mandates, and administrative coordination across tiers.',
          durationSeconds: 30,
          freqHz: 311.13,
        },
      ],
    },
    {
      courseCode: 'PAD 103',
      title: 'Principles of Management & Organization',
      description:
        'Planning, organizing, staffing, directing, coordinating, reporting, and budgeting (POSDCORB) in public institutions.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — POSDCORB & Classical Management Principles',
          description:
            'Gulick, Urwick, Fayol, and core managerial principles applied to public organizations.',
          durationSeconds: 30,
          freqHz: 329.63,
        },
        {
          topicTitle: 'Topic 2 — Line and Staff Functions & Span of Control',
          description:
            'Delegation, unity of command, centralization vs. decentralization in ministries.',
          durationSeconds: 32,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 104',
      title: 'Introduction to Political Science & Governance',
      description:
        'State power, legitimacy, political systems, democracy, and administrative rule of law.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — The State, Sovereignty & Public Authority',
          description:
            'Origins of the state, constitutional sovereignty, and legitimate public administration.',
          durationSeconds: 34,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 105',
      title: 'Administrative Thought & Classical Bureaucracy',
      description:
        'Max Weber bureaucracy, Woodrow Wilson, scientific management, and human relations theory.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Weberian Bureaucracy & Scientific Management',
          description:
            'Rational-legal authority, hierarchy, rules, and Taylorism in public organizations.',
          durationSeconds: 34,
          freqHz: 277.18,
        },
      ],
    },
    {
      courseCode: 'PAD 106',
      title: 'Public Sector Ethics & Civic Responsibility',
      description:
        'Ethical conduct, civil service codes, accountability, transparency, and civic obligations.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Code of Conduct & Public Accountability',
          description:
            'Avoiding conflict of interest, impartiality, and fiduciary duty in public office.',
          durationSeconds: 30,
          freqHz: 311.13,
        },
      ],
    },
    {
      courseCode: 'PAD 107',
      title: 'Quantitative Methods for Public Administration',
      description:
        'Applied statistics, demographic data analysis, and policy measurement tools for administrators.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Descriptive Statistics & Administrative Data',
          description:
            'Organizing public sector records, indices, and quantitative decision indicators.',
          durationSeconds: 32,
          freqHz: 369.99,
        },
      ],
    },
  ],
  '200 Level': [
    {
      courseCode: 'PAD 201',
      title: 'Nigerian Local Government Administration',
      description:
        'Structure, functions, 1976 reform, autonomy, and grassroots service delivery in Nigeria.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Evolution & 1976 Local Government Reform',
          description:
            'Historical transition from Native Authorities to the third tier of Nigerian federalism.',
          durationSeconds: 35,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 202',
      title: 'Administrative Law & Constitutional Accountability',
      description:
        'Delegated legislation, administrative tribunals, judicial review, and ombudsman oversight.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Ultra Vires Doctrine, Natural Justice & Tribunals',
          description:
            'Legal controls on administrative discretion and protecting citizens against abuse of power.',
          durationSeconds: 32,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 203',
      title: 'Public Personnel & Human Resource Management',
      description:
        'Merit recruitment, civil service commissions, training, promotion, discipline, and pension administration.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Civil Service Recruitment, Career System & Motivation',
          description:
            'Federal character, merit principles, performance appraisal, and staff development.',
          durationSeconds: 30,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 204',
      title: 'Public Financial Administration & Budgeting',
      description:
        'Government revenue, treasury single account, budget cycle, MTEF, and public auditing.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — The Public Budget Cycle & Fiscal Accountability',
          description:
            'Preparation, legislative authorization, execution, and legislative audit of public funds.',
          durationSeconds: 34,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 205',
      title: 'Theory & Practice of Public Policy Analysis',
      description:
        'Policy agenda setting, rational-comprehensive vs. incremental models, and implementation gaps.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Models of Public Policy Decision-Making',
          description:
            'Comparing rational, incremental, elite, group, and institutional policy frameworks.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
  ],
  '300 Level': [
    {
      courseCode: 'PAD 301',
      title: 'Research Methods in Public Administration',
      description:
        'Research design, hypothesis testing, survey sampling, and qualitative field inquiry for public affairs.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Problem Statement, Literature Review & Research Design',
          description:
            'Structuring rigorous empirical investigations for administrative and policy studies.',
          durationSeconds: 36,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 302',
      title: 'Comparative Public Administration',
      description:
        'Administrative systems across developed and developing nations, Riggs prismatic model, and reforms.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Fred Riggs Ecology & Comparative Bureaucracies',
          description:
            'Comparing fused, prismatic, and diffracted administrative societies across regions.',
          durationSeconds: 32,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 303',
      title: 'Intergovernmental Relations & Federalism',
      description:
        'Fiscal federalism, revenue allocation, federal-state-local coordination, and constitutional disputes.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Models of Intergovernmental Relations & Fiscal Transfers',
          description:
            'Coordinate-authority, overlapping-authority, and Nigeria’s Federation Account dynamics.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
    {
      courseCode: 'PAD 304',
      title: 'Development Administration & Public Enterprises',
      description:
        'State-led development planning, parastatals, privatization, commercialization, and PPP models.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Public Enterprises, Privatization & Service Reform',
          description:
            'Evaluating efficiency, governance boards, and public-private partnerships in Nigeria.',
          durationSeconds: 34,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 305',
      title: 'Organizational Behaviour in the Public Sector',
      description:
        'Administrative leadership, organizational culture, motivation, change management, and conflict resolution.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Leadership Styles & Organizational Change in Ministries',
          description:
            'Managing bureaucratic resistance, team morale, and institutional performance.',
          durationSeconds: 32,
          freqHz: 349.23,
        },
      ],
    },
  ],
  '400 Level': [
    {
      courseCode: 'PAD 401',
      title: 'Public Policy Formulation, Implementation & Evaluation',
      description:
        'Advanced policy design, stakeholder mapping, impact evaluation, and policy failure analysis.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Policy Implementation Bottlenecks & Impact Evaluation',
          description:
            'Diagnosing implementation gaps and applying cost-benefit and outcome evaluation.',
          durationSeconds: 36,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 402',
      title: 'Strategic Planning & Public Sector Reform',
      description:
        'New Public Management (NPM), SERVICOM, treasury reforms, and institutional capacity building.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — New Public Management & Nigerian Civil Service Reforms',
          description:
            'From Udoji and Dotun Philips to IPPIS, TSA, and performance-contracting reforms.',
          durationSeconds: 32,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 403',
      title: 'Administrative Ethics, Transparency & Anti-Corruption',
      description:
        'Procurement integrity, whistleblower protection, EFCC/ICPC frameworks, and open governance.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Public Procurement Accountability & Institutional Integrity',
          description:
            'Strengthening due process, open contracting, and anti-corruption compliance.',
          durationSeconds: 30,
          freqHz: 440.0,
        },
      ],
    },
    {
      courseCode: 'PAD 404',
      title: 'E-Governance, Digital Public Service & Seminar',
      description:
        'Digital government transformation, civic tech, citizen portals, and modern public service delivery.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Digital Transformation & E-Government Architecture',
          description:
            'Deploying digital records, interoperable registries, and transparent online public services.',
          durationSeconds: 34,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 405',
      title: 'Public Administration Research Project & Defense',
      description:
        'Final-year empirical dissertation writing, data interpretation, and oral panel defense.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Structuring & Defending Your Public Admin Thesis',
          description:
            'Chapters 1–5 synthesis, scholarly referencing, and confident viva presentation.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
  ],
};

let seedPromise: Promise<void> | null = null;

async function ensureDatabaseSchema(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS academic_sessions (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      is_current BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'student',
      academic_level TEXT NOT NULL DEFAULT '100 Level',
      current_session_id INTEGER REFERENCES academic_sessions(id) ON DELETE SET NULL,
      needs_onboarding BOOLEAN NOT NULL DEFAULT FALSE,
      reset_token_hash TEXT,
      reset_expires_at TIMESTAMP,
      token_epoch INTEGER NOT NULL DEFAULT 1,
      terms_accepted_version TEXT,
      terms_accepted_at TIMESTAMP,
      terms_accepted_ip TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS semester_configs (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT FALSE,
      price_ngn INTEGER NOT NULL DEFAULT 2500,
      description TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS semester_configs_session_level_sem_idx
    ON semester_configs(session_id, academic_level, semester_number);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS courses (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL DEFAULT 1,
      course_code TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_ngn INTEGER NOT NULL DEFAULT 1500,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lectures (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL,
      topic_order INTEGER NOT NULL DEFAULT 1,
      course_code TEXT NOT NULL DEFAULT 'PAD 101',
      topic_title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      duration_seconds INTEGER NOT NULL DEFAULT 180,
      audio_file_name TEXT,
      audio_mime_type TEXT NOT NULL DEFAULT 'audio/wav',
      audio_size_bytes INTEGER NOT NULL DEFAULT 0,
      video_file_name TEXT,
      video_mime_type TEXT NOT NULL DEFAULT 'video/mp4',
      video_size_bytes INTEGER NOT NULL DEFAULT 0,
      allow_offline_download BOOLEAN NOT NULL DEFAULT TRUE,
      transcript_text TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS pdf_materials (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL,
      lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Lecture Note',
      file_name TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL,
      amount_ngn INTEGER NOT NULL,
      reference TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL DEFAULT 'Paystack',
      status TEXT NOT NULL DEFAULT 'pending',
      no_refund_accepted_at TIMESTAMP,
      paid_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lecture_progress (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE,
      position_seconds INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'not_started',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS lecture_progress_user_lecture_idx
    ON lecture_progress(user_id, lecture_id);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'info',
      cta_label TEXT,
      target_level TEXT,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS app_settings (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await ensureAiTables();
  await ensureCbtTables();
  await ensureMediaChunksTable();
  await ensureCoursesTable();
}

export async function ensureAiTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS textbook_images (
      id SERIAL PRIMARY KEY,
      session_id INTEGER REFERENCES academic_sessions(id) ON DELETE SET NULL,
      course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
      academic_level TEXT NOT NULL DEFAULT 'All Levels',
      semester_number INTEGER NOT NULL DEFAULT 0,
      book_title TEXT NOT NULL,
      course_code TEXT NOT NULL DEFAULT 'PAD',
      page_order INTEGER NOT NULL DEFAULT 1,
      page_label TEXT NOT NULL DEFAULT 'Page 1',
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      extracted_text TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ai_chat_messages (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      scope_level TEXT,
      scope_semester INTEGER,
      citations_json TEXT NOT NULL DEFAULT '[]',
      web_sources_json TEXT NOT NULL DEFAULT '[]',
      refused BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
}

export async function ensureCoursesTable(): Promise<void> {
  try {
    const checkRes = await db.execute(sql`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          table_name = 'courses'
          OR (
            table_name IN ('lectures', 'pdf_materials', 'payments', 'cbt_exams', 'textbook_images')
            AND column_name = 'course_id'
          )
        );
    `);
    const rows = checkRes.rows as Array<{ table_name: unknown; column_name: unknown }>;
    const hasCoursesTable = rows.some((r) => r.table_name === 'courses');
    const colTables = new Set(
      rows
        .filter((r) => r.column_name === 'course_id' && typeof r.table_name === 'string')
        .map((r) => String(r.table_name))
    );
    if (
      hasCoursesTable &&
      colTables.has('lectures') &&
      colTables.has('pdf_materials') &&
      colTables.has('payments') &&
      colTables.has('cbt_exams') &&
      colTables.has('textbook_images')
    ) {
      return;
    }
  } catch {
    // proceed to fallback DDL below
  }

  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS courses (
        id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
        academic_level TEXT NOT NULL,
        semester_number INTEGER NOT NULL DEFAULT 1,
        course_code TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        price_ngn INTEGER NOT NULL DEFAULT 1500,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        sort_order INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`ALTER TABLE lectures ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE;`);
    await db.execute(sql`ALTER TABLE pdf_materials ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE;`);
    await db.execute(sql`ALTER TABLE payments ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL;`);
    await db.execute(sql`ALTER TABLE cbt_exams ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE;`);
    await db.execute(sql`ALTER TABLE textbook_images ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL;`);
    await db.execute(sql`DROP INDEX IF EXISTS cbt_exams_session_level_sem_idx;`);
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS cbt_exams_course_idx ON cbt_exams(course_id);`);
  } catch (err) {
    if (getPgErrorCode(err) !== '42501') {
      throw err;
    }
  }
}

export async function ensureMediaChunksTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS media_chunks (
      id SERIAL PRIMARY KEY,
      file_name TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL DEFAULT 1,
      mime_type TEXT NOT NULL,
      total_size_bytes INTEGER NOT NULL,
      data_base64 TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS media_chunks_file_chunk_idx
    ON media_chunks(file_name, chunk_index);
  `);
}

export async function ensureCbtTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cbt_exams (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
      academic_level TEXT NOT NULL,
      semester_number INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT 'Read each question carefully. Select the best option (A-D). You may navigate between previous and next questions, flag questions for review, and submit before the timer expires.',
      duration_minutes INTEGER NOT NULL DEFAULT 30,
      pass_mark_percent INTEGER NOT NULL DEFAULT 50,
      questions_file_name TEXT,
      answers_file_name TEXT,
      source_summary TEXT NOT NULL DEFAULT '',
      is_published BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`DROP INDEX IF EXISTS cbt_exams_session_level_sem_idx;`);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS cbt_exams_course_idx
    ON cbt_exams(course_id);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cbt_questions (
      id SERIAL PRIMARY KEY,
      exam_id INTEGER NOT NULL REFERENCES cbt_exams(id) ON DELETE CASCADE,
      question_number INTEGER NOT NULL,
      question_text TEXT NOT NULL,
      option_a TEXT NOT NULL,
      option_b TEXT NOT NULL,
      option_c TEXT NOT NULL,
      option_d TEXT NOT NULL,
      option_e TEXT,
      correct_option TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cbt_attempts (
      id SERIAL PRIMARY KEY,
      exam_id INTEGER NOT NULL REFERENCES cbt_exams(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question_order_json TEXT NOT NULL,
      answers_json TEXT NOT NULL DEFAULT '{}',
      flagged_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'in_progress',
      score INTEGER,
      total_questions INTEGER NOT NULL DEFAULT 0,
      percentage INTEGER,
      passed BOOLEAN,
      started_at TIMESTAMP NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP NOT NULL,
      submitted_at TIMESTAMP
    );
  `);
}

export async function ensureCoursesForSession(
  sessionId: number,
  sourceSessionId?: number
): Promise<void> {
  const existing = await db
    .select({ id: courses.id })
    .from(courses)
    .where(eq(courses.sessionId, sessionId))
    .limit(1);
  if (existing.length > 0) return;

  if (sourceSessionId && sourceSessionId !== sessionId) {
    const sourceCourses = await db
      .select()
      .from(courses)
      .where(eq(courses.sessionId, sourceSessionId));
    if (sourceCourses.length > 0) {
      await db.insert(courses).values(
        sourceCourses.map((c) => ({
          sessionId,
          academicLevel: c.academicLevel,
          semesterNumber: c.semesterNumber,
          courseCode: c.courseCode,
          title: c.title,
          description: c.description,
          priceNgn: c.priceNgn,
          isActive: c.isActive,
          sortOrder: c.sortOrder,
        }))
      );
      return;
    }
  }

  const rows: (typeof courses.$inferInsert)[] = [];
  for (const level of ACADEMIC_LEVELS) {
    const templates = SEED_COURSES_BY_LEVEL[level] || [];
    templates.forEach((tpl, idx) => {
      rows.push({
        sessionId,
        academicLevel: level,
        semesterNumber: tpl.semesterNumber,
        courseCode: tpl.courseCode,
        title: tpl.title,
        description: tpl.description,
        priceNgn: tpl.priceNgn,
        isActive: true,
        sortOrder: idx + 1,
      });
    });
  }
  if (rows.length > 0) {
    await db.insert(courses).values(rows);
  }
}

async function backfillCourseIdsForExistingData(): Promise<void> {
  await ensureCoursesTable();
  const sessions = await db.select().from(academicSessions);
  for (const sess of sessions) {
    await ensureCoursesForSession(sess.id);
  }

  const allCourses = await db.select().from(courses);
  const findOrCreateCourse = async (params: {
    sessionId: number;
    academicLevel: string;
    semesterNumber: number;
    courseCode: string;
    fallbackTitle?: string;
  }): Promise<number> => {
    const codeNorm = params.courseCode.trim().toUpperCase() || 'PAD 101';
    const existing = allCourses.find(
      (c) =>
        c.sessionId === params.sessionId &&
        c.academicLevel === params.academicLevel &&
        c.courseCode.trim().toUpperCase() === codeNorm
    );
    if (existing) return existing.id;

    const levelCourses = allCourses.filter(
      (c) => c.sessionId === params.sessionId && c.academicLevel === params.academicLevel
    );
    const nextOrder =
      levelCourses.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1;
    const [created] = await db
      .insert(courses)
      .values({
        sessionId: params.sessionId,
        academicLevel: params.academicLevel,
        semesterNumber: params.semesterNumber || 1,
        courseCode: codeNorm,
        title: params.fallbackTitle?.trim() || `${codeNorm} Public Admin Course`,
        description: `${params.academicLevel} Public Administration lectures and study notes for ${codeNorm}.`,
        priceNgn: 1500,
        isActive: true,
        sortOrder: nextOrder,
      })
      .returning();
    allCourses.push(created);
    return created.id;
  };

  const allLectures = await db.select().from(lectures);
  const lectureCourseMap = new Map<number, number>();
  for (const lec of allLectures) {
    if (lec.courseId) {
      lectureCourseMap.set(lec.id, lec.courseId);
      continue;
    }
    const courseId = await findOrCreateCourse({
      sessionId: lec.sessionId,
      academicLevel: lec.academicLevel,
      semesterNumber: lec.semesterNumber,
      courseCode: lec.courseCode || 'PAD 101',
      fallbackTitle: lec.topicTitle,
    });
    await db
      .update(lectures)
      .set({ courseId })
      .where(eq(lectures.id, lec.id));
    lectureCourseMap.set(lec.id, courseId);
  }

  const allPdfs = await db.select().from(pdfMaterials);
  for (const pdf of allPdfs) {
    if (pdf.courseId) continue;
    let targetCourseId =
      pdf.lectureId !== null ? lectureCourseMap.get(pdf.lectureId) : undefined;
    if (!targetCourseId) {
      const sameSemCourse = allCourses.find(
        (c) =>
          c.sessionId === pdf.sessionId &&
          c.academicLevel === pdf.academicLevel &&
          c.semesterNumber === pdf.semesterNumber
      );
      const sameLevelCourse = allCourses.find(
        (c) => c.sessionId === pdf.sessionId && c.academicLevel === pdf.academicLevel
      );
      targetCourseId =
        sameSemCourse?.id ||
        sameLevelCourse?.id ||
        (await findOrCreateCourse({
          sessionId: pdf.sessionId,
          academicLevel: pdf.academicLevel,
          semesterNumber: pdf.semesterNumber,
          courseCode: `PAD ${pdf.academicLevel.slice(0, 3)}`,
          fallbackTitle: pdf.title,
        }));
    }
    await db
      .update(pdfMaterials)
      .set({ courseId: targetCourseId })
      .where(eq(pdfMaterials.id, pdf.id));
  }

  const allExams = await db.select().from(cbtExams);
  const claimedExamCourseIds = new Set<number>(
    allExams
      .map((ex) => ex.courseId)
      .filter((id): id is number => typeof id === 'number' && id > 0)
  );
  for (const exam of allExams) {
    if (exam.courseId) continue;
    const candidate =
      allCourses.find(
        (c) =>
          c.sessionId === exam.sessionId &&
          c.academicLevel === exam.academicLevel &&
          c.semesterNumber === exam.semesterNumber &&
          !claimedExamCourseIds.has(c.id)
      ) ||
      allCourses.find(
        (c) =>
          c.sessionId === exam.sessionId &&
          c.academicLevel === exam.academicLevel &&
          !claimedExamCourseIds.has(c.id)
      );
    if (candidate) {
      claimedExamCourseIds.add(candidate.id);
      await db
        .update(cbtExams)
        .set({ courseId: candidate.id })
        .where(eq(cbtExams.id, exam.id));
    }
  }

  const allBooks = await db.select().from(textbookImages);
  for (const book of allBooks) {
    if (book.courseId || !book.sessionId) continue;
    const match = allCourses.find(
      (c) =>
        c.sessionId === book.sessionId &&
        c.academicLevel === book.academicLevel &&
        c.courseCode.trim().toUpperCase() === book.courseCode.trim().toUpperCase()
    );
    if (match) {
      await db
        .update(textbookImages)
        .set({ courseId: match.id })
        .where(eq(textbookImages.id, book.id));
    }
  }
}

export async function ensureInitialAcademicSeed(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

function getPgErrorCode(err: unknown): string {
  if (
    typeof err === 'object' &&
    err !== null &&
    'cause' in err &&
    typeof (err as { cause?: { code?: string } }).cause?.code === 'string'
  ) {
    return (err as { cause: { code: string } }).cause.code;
  }
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code?: unknown }).code);
  }
  return '';
}

async function runSeed(): Promise<void> {
  let existingSessions: (typeof academicSessions.$inferSelect)[] = [];
  try {
    existingSessions = await db.select().from(academicSessions).limit(1);
  } catch (err: unknown) {
    if (getPgErrorCode(err) === '42P01') {
      await ensureDatabaseSchema();
      existingSessions = await db.select().from(academicSessions).limit(1);
    } else {
      throw err;
    }
  }

  try {
    await db.select({ id: cbtExams.id }).from(cbtExams).limit(1);
  } catch (err: unknown) {
    if (getPgErrorCode(err) === '42P01') {
      await ensureCbtTables();
    } else {
      throw err;
    }
  }

  try {
    await db.select({ id: mediaChunks.id }).from(mediaChunks).limit(1);
  } catch (err: unknown) {
    if (getPgErrorCode(err) === '42P01') {
      await ensureMediaChunksTable();
    } else {
      throw err;
    }
  }

  try {
    await db.select({ id: courses.id }).from(courses).limit(1);
  } catch (err: unknown) {
    if (getPgErrorCode(err) === '42P01') {
      await ensureCoursesTable();
    } else {
      throw err;
    }
  }

  try {
    await db.select({ id: textbookImages.id }).from(textbookImages).limit(1);
  } catch (err: unknown) {
    if (getPgErrorCode(err) === '42P01') {
      await ensureAiTables();
    } else {
      throw err;
    }
  }

  if (existingSessions.length > 0) {
    await backfillCourseIdsForExistingData();
    await migrateLegacySeedCoursesToPublicAdmin();

    const allLectures = await db.select().from(lectures);
    const allPdfs = await db.select().from(pdfMaterials);
    const nonSeedNames = [
      ...allLectures
        .map((l) => l.audioFileName)
        .filter((n): n is string => typeof n === 'string' && !n.startsWith('seed_')),
      ...allPdfs
        .map((p) => p.fileName)
        .filter((n): n is string => typeof n === 'string' && !n.startsWith('seed_')),
    ];
    const existingDbMedia = await listExistingDbMediaNames(nonSeedNames);

    for (const lec of allLectures) {
      if (lec.audioFileName && lec.audioFileName.startsWith('seed_')) {
        ensureSeedAudioFile(lec.audioFileName, lec.durationSeconds, 293.66);
      } else if (lec.audioFileName && !existingDbMedia.has(lec.audioFileName)) {
        try {
          const p = resolveAudioPath(lec.audioFileName);
          if (fs.existsSync(p)) {
            const buf = fs.readFileSync(p);
            await saveMediaBufferToDb(
              lec.audioFileName,
              lec.audioMimeType || 'audio/mpeg',
              buf
            );
            existingDbMedia.add(lec.audioFileName);
          }
        } catch {
          // ignore if disk file is missing
        }
      }
    }
    for (const pdf of allPdfs) {
      if (pdf.fileName.startsWith('seed_')) {
        ensureSeedPdfFile(
          pdf.fileName,
          pdf.title,
          `${pdf.academicLevel} - ${pdf.semesterNumber === 1 ? 'First' : 'Second'} Semester`,
          [
            `Category: ${pdf.category}`,
            'Prepared for the Public Admin Lecture curriculum.',
            'Review alongside the corresponding audio and video lecture topics.',
          ]
        );
      } else if (!existingDbMedia.has(pdf.fileName)) {
        try {
          const p = resolvePdfPath(pdf.fileName);
          if (fs.existsSync(p)) {
            const buf = fs.readFileSync(p);
            await saveMediaBufferToDb(pdf.fileName, 'application/pdf', buf);
            existingDbMedia.add(pdf.fileName);
          }
        } catch {
          // ignore if disk file is missing
        }
      }
    }
    return;
  }

  const [session] = await db
    .insert(academicSessions)
    .values({
      name: '2026/2027',
      isCurrent: true,
    })
    .returning();

  const priceByLevel: Record<string, number> = {
    '100 Level': 2500,
    '200 Level': 3000,
    '300 Level': 3500,
    '400 Level': 4000,
  };

  for (const level of ACADEMIC_LEVELS) {
    const levelCode = level.slice(0, 3);
    for (const semesterNumber of [1, 2] as const) {
      await db.insert(semesterConfigs).values({
        sessionId: session.id,
        academicLevel: level,
        semesterNumber,
        isActive: true,
        priceNgn: priceByLevel[level] || 2500,
        description: `${level} ${
          semesterNumber === 1 ? 'First' : 'Second'
        } Semester Public Administration lectures and downloadable lecture notes.`,
      });
    }

    const levelCourses = SEED_COURSES_BY_LEVEL[level] || [];
    for (let cIdx = 0; cIdx < levelCourses.length; cIdx++) {
      const courseTpl = levelCourses[cIdx];
      const [insertedCourse] = await db
        .insert(courses)
        .values({
          sessionId: session.id,
          academicLevel: level,
          semesterNumber: courseTpl.semesterNumber,
          courseCode: courseTpl.courseCode,
          title: courseTpl.title,
          description: courseTpl.description,
          priceNgn: courseTpl.priceNgn,
          isActive: true,
          sortOrder: cIdx + 1,
        })
        .returning();

      const slugCode = courseTpl.courseCode.replace(/\s+/g, '_').toLowerCase();
      let firstLectureId: number | null = null;

      for (let i = 0; i < courseTpl.topics.length; i++) {
        const t = courseTpl.topics[i];
        const audioName = `seed_${levelCode}_${slugCode}_t${i + 1}.wav`;
        const audioBytes = ensureSeedAudioFile(
          audioName,
          t.durationSeconds,
          t.freqHz
        );

        const [insertedLec] = await db
          .insert(lectures)
          .values({
            sessionId: session.id,
            courseId: insertedCourse.id,
            academicLevel: level,
            semesterNumber: courseTpl.semesterNumber,
            topicOrder: i + 1,
            courseCode: courseTpl.courseCode,
            topicTitle: t.topicTitle,
            description: t.description,
            durationSeconds: t.durationSeconds,
            audioFileName: audioName,
            audioMimeType: 'audio/wav',
            audioSizeBytes: audioBytes,
            allowOfflineDownload: true,
          })
          .returning();

        if (i === 0) {
          firstLectureId = insertedLec.id;
        }

        const pdfFileName = `seed_${levelCode}_${slugCode}_t${i + 1}.pdf`;
        const pdfTitle = `${courseTpl.courseCode}: ${t.topicTitle.replace(
          /^Topic \d+\s+—\s+/,
          ''
        )} Lecture Note`;
        const pdfBytes = ensureSeedPdfFile(
          pdfFileName,
          pdfTitle,
          `${level} | ${courseTpl.courseCode} — ${courseTpl.title} | Session 2026/2027`,
          [
            `Course Code: ${courseTpl.courseCode}`,
            `Course Title: ${courseTpl.title}`,
            `Topic Order: ${i + 1}`,
            `Overview: ${t.description}`,
            'Key Learning Objectives:',
            '1. Master core terminology and Public Administration principles.',
            '2. Connect governance concepts with practical Nigerian & global case studies.',
            '3. Review this lecture note alongside the audio or video lecture.',
          ]
        );

        await db.insert(pdfMaterials).values({
          sessionId: session.id,
          courseId: insertedCourse.id,
          academicLevel: level,
          semesterNumber: courseTpl.semesterNumber,
          lectureId: insertedLec.id,
          title: pdfTitle,
          category: 'Lecture Note',
          fileName: pdfFileName,
          fileSizeBytes: pdfBytes,
        });
      }

      if (cIdx === 0) {
        const revFileName = `seed_${levelCode}_${slugCode}_revision.pdf`;
        const revTitle = `${courseTpl.courseCode} Comprehensive Lecture Note Pack`;
        const revBytes = ensureSeedPdfFile(
          revFileName,
          revTitle,
          `Public Admin Lecture Platform | Session 2026/2027`,
          [
            `Academic Level: ${level}`,
            `Course: ${courseTpl.courseCode} — ${courseTpl.title}`,
            'Study Checklist:',
            '- Listen to audio or watch video lectures in sequence using the in-app player.',
            '- Save audio lectures to your Offline Vault for uninterrupted study.',
            '- Download and revise each topic lecture note before exams.',
          ]
        );

        await db.insert(pdfMaterials).values({
          sessionId: session.id,
          courseId: insertedCourse.id,
          academicLevel: level,
          semesterNumber: courseTpl.semesterNumber,
          lectureId: firstLectureId,
          title: revTitle,
          category: 'Revision Material',
          fileName: revFileName,
          fileSizeBytes: revBytes,
        });
      }
    }
  }
}

async function migrateLegacySeedCoursesToPublicAdmin(): Promise<void> {
  const existingCourses = await db.select().from(courses);
  const legacyCourses = existingCourses.filter((c) => /^GES\s+\d{3}$/i.test(c.courseCode.trim()));
  if (legacyCourses.length === 0) return;

  for (const c of legacyCourses) {
    const legacyNum = c.courseCode.trim().toUpperCase().replace(/^GES\s+/, '');
    const padCode = `PAD ${legacyNum}`;
    const levelTemplates = SEED_COURSES_BY_LEVEL[c.academicLevel] || [];
    const matchedTpl = levelTemplates.find((tpl) => tpl.courseCode === padCode);
    if (!matchedTpl) continue;

    await db
      .update(courses)
      .set({
        courseCode: matchedTpl.courseCode,
        title: matchedTpl.title,
        description: matchedTpl.description,
        updatedAt: new Date(),
      })
      .where(eq(courses.id, c.id));

    await db
      .update(lectures)
      .set({ courseCode: matchedTpl.courseCode })
      .where(eq(lectures.courseId, c.id));

    const courseSeedLecs = await db
      .select()
      .from(lectures)
      .where(eq(lectures.courseId, c.id));
    for (const lec of courseSeedLecs) {
      if (lec.audioFileName?.startsWith('seed_')) {
        const tplTopic =
          matchedTpl.topics[lec.topicOrder - 1] || matchedTpl.topics[0];
        if (tplTopic) {
          await db
            .update(lectures)
            .set({
              topicTitle: tplTopic.topicTitle,
              description: tplTopic.description,
            })
            .where(eq(lectures.id, lec.id));
        }
      }
    }

    const coursePdfs = await db
      .select()
      .from(pdfMaterials)
      .where(eq(pdfMaterials.courseId, c.id));
    for (const pdf of coursePdfs) {
      if (pdf.fileName.startsWith('seed_')) {
        const updatedTitle = pdf.title.replace(/^GES\s+\d{3}/i, matchedTpl.courseCode);
        await db
          .update(pdfMaterials)
          .set({ title: updatedTitle })
          .where(eq(pdfMaterials.id, pdf.id));
      }
    }
  }
}
