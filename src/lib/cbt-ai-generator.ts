import crypto from 'crypto';
import { ThinkingLevel, Type } from '@google/genai';
import { and, asc, desc, eq, isNull, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  cbtAttempts,
  cbtExams,
  cbtQuestions,
  courses,
  lectures,
  pdfMaterials,
  textbookImages,
} from '../db/schema.ts';
import {
  extractTextbookImageContent,
  loadTextbookImageBytes,
} from './ai-tutor.ts';
import {
  GEMINI_TUTOR_MODEL,
  generateContentWithRetry,
  getGeminiClient,
  isGeminiConfigured,
} from './gemini-client.ts';
import { ensureLectureTranscribed } from './lecture-transcriber.ts';
import {
  detectImageMimeFromBuffer,
  isGeminiSupportedImageMime,
} from './media-storage.ts';

export const DEFAULT_CBT_QUESTIONS_PER_ATTEMPT = 50;
const MAX_CBT_BANK_QUESTIONS_PER_EXAM = 300;

export interface GenerateCbtExamInput {
  sessionId: number;
  courseId?: number;
  courseCode?: string;
  courseTitle?: string;
  academicLevel: string;
  semesterNumber: 1 | 2;
  title?: string;
  durationMinutes?: number;
  passMarkPercent?: number;
  isPublished?: boolean;
  questionCount?: number;
  skipInlineSlowExtraction?: boolean;
}

export interface GeneratedCbtQuestionItem {
  questionNumber: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
}

export interface PrepareCbtStepResult {
  done: boolean;
  processedLabel: string;
  remainingAudioCount: number;
  remainingTextbookCount: number;
  attemptedAudioIds: number[];
  attemptedTextbookIds: number[];
}

function shuffleCrypto<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function normalizeQuestionKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shuffleQuestionOptions(
  q: Omit<GeneratedCbtQuestionItem, 'questionNumber'>
): Omit<GeneratedCbtQuestionItem, 'questionNumber'> {
  const letters: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  const entries: Array<{ letter: 'A' | 'B' | 'C' | 'D'; text: string }> = [
    { letter: 'A', text: q.optionA },
    { letter: 'B', text: q.optionB },
    { letter: 'C', text: q.optionC },
    { letter: 'D', text: q.optionD },
  ];
  const shuffled = shuffleCrypto(entries);
  const newCorrectIdx = Math.max(
    0,
    shuffled.findIndex((e) => e.letter === q.correctOption)
  );
  return {
    questionText: q.questionText,
    optionA: shuffled[0].text,
    optionB: shuffled[1].text,
    optionC: shuffled[2].text,
    optionD: shuffled[3].text,
    correctOption: letters[newCorrectIdx] || 'A',
  };
}

async function gatherSemesterSourceContext(input: {
  sessionId: number;
  courseId?: number;
  courseCode?: string;
  academicLevel: string;
  semesterNumber: number;
  skipInlineSlowExtraction?: boolean;
}) {
  const startedAt = Date.now();
  const inlineBudgetMs = 12_000;

  let resolvedCourseCode = (input.courseCode || '').trim();
  if (input.courseId && !resolvedCourseCode) {
    const [courseRow] = await db
      .select({ courseCode: courses.courseCode })
      .from(courses)
      .where(eq(courses.id, input.courseId))
      .limit(1);
    if (courseRow) resolvedCourseCode = courseRow.courseCode;
  }

  const lectureRows = await db
    .select()
    .from(lectures)
    .where(
      input.courseId
        ? eq(lectures.courseId, input.courseId)
        : and(
            eq(lectures.sessionId, input.sessionId),
            eq(lectures.academicLevel, input.academicLevel),
            eq(lectures.semesterNumber, input.semesterNumber)
          )
    )
    .orderBy(asc(lectures.topicOrder), asc(lectures.id));

  const realAudioLectures = lectureRows.filter(
    (l) => Boolean(l.audioFileName) && !l.audioFileName!.startsWith('seed_')
  );

  const audioSections: string[] = [];
  let listenedAudioCount = 0;

  for (const lec of lectureRows) {
    const isRealAudio =
      Boolean(lec.audioFileName) && !lec.audioFileName!.startsWith('seed_');
    let transcript = lec.transcriptText.trim();

    if (
      !input.skipInlineSlowExtraction &&
      isRealAudio &&
      !transcript &&
      Date.now() - startedAt < inlineBudgetMs
    ) {
      try {
        transcript = await ensureLectureTranscribed(lec);
      } catch (err) {
        console.warn(`Inline lecture transcription skipped for ${lec.id}:`, err);
      }
    }

    if (isRealAudio) {
      listenedAudioCount++;
    }

    if (isRealAudio || lec.description.trim() || lec.topicTitle.trim()) {
      audioSections.push(
        `[AUDIO LECTURE #${lec.topicOrder}] Course: ${lec.courseCode} | Topic: ${lec.topicTitle}\n` +
          (lec.description.trim()
            ? `Outline: ${lec.description.trim()}\n`
            : '') +
          (transcript
            ? `Spoken Lecture Content:\n${transcript.slice(0, 5000)}`
            : isRealAudio
              ? 'Spoken Lecture Content: (Use course code, topic title, outline, and textbook context.)'
              : '')
      );
    }
  }

  const allCandidateTextbooks = await db
    .select()
    .from(textbookImages)
    .where(
      and(
        or(
          eq(textbookImages.sessionId, input.sessionId),
          isNull(textbookImages.sessionId)
        ),
        or(
          eq(textbookImages.academicLevel, input.academicLevel),
          eq(textbookImages.academicLevel, 'All Levels')
        )
      )
    )
    .orderBy(
      asc(textbookImages.bookTitle),
      asc(textbookImages.pageOrder),
      asc(textbookImages.id)
    );

  const normCode = resolvedCourseCode.toLowerCase();
  const textbookRows = input.courseId
    ? allCandidateTextbooks.filter(
        (tb) =>
          tb.courseId === input.courseId ||
          (normCode && tb.courseCode.trim().toLowerCase() === normCode) ||
          (tb.courseId === null && tb.courseCode.trim().toUpperCase() === 'GES')
      )
    : allCandidateTextbooks.filter(
        (tb) => tb.semesterNumber === input.semesterNumber || tb.semesterNumber === 0
      );

  const visualTextbookParts: Array<{
    text?: string;
    inlineData?: { mimeType: string; data: string };
  }> = [];
  const textbookSections: string[] = [];
  let attachedImageCount = 0;

  for (const tb of textbookRows.slice(0, 24)) {
    let extracted = tb.extractedText.trim();
    const shouldLoadBytes =
      (!extracted &&
        !input.skipInlineSlowExtraction &&
        Date.now() - startedAt < inlineBudgetMs) ||
      (!extracted && attachedImageCount < 4);

    const loaded = shouldLoadBytes
      ? await loadTextbookImageBytes(tb.fileName, tb.mimeType)
      : null;

    if (
      !extracted &&
      loaded &&
      !input.skipInlineSlowExtraction &&
      Date.now() - startedAt < inlineBudgetMs
    ) {
      try {
        extracted = await extractTextbookImageContent(
          loaded.buffer,
          loaded.mimeType,
          {
            bookTitle: tb.bookTitle,
            courseCode: tb.courseCode,
            pageLabel: tb.pageLabel,
          }
        );
        if (extracted) {
          await db
            .update(textbookImages)
            .set({ extractedText: extracted })
            .where(eq(textbookImages.id, tb.id));
        }
      } catch (err) {
        console.warn(`Inline textbook OCR skipped for ${tb.id}:`, err);
      }
    }

    if (loaded && loaded.buffer.length <= 1_800_000 && attachedImageCount < 4) {
      const trueMime = detectImageMimeFromBuffer(loaded.buffer, loaded.mimeType);
      if (isGeminiSupportedImageMime(trueMime)) {
        visualTextbookParts.push({
          text: `[TEXTBOOK IMAGE] ${tb.bookTitle} (${tb.courseCode}) — ${tb.pageLabel}`,
        });
        visualTextbookParts.push({
          inlineData: {
            mimeType: trueMime === 'image/jpg' ? 'image/jpeg' : trueMime,
            data: loaded.buffer.toString('base64'),
          },
        });
        attachedImageCount++;
      }
    }

    textbookSections.push(
      `[TEXTBOOK PAGE] Book: ${tb.bookTitle} | Course: ${tb.courseCode} | ${tb.pageLabel}\n` +
        (extracted
          ? extracted.slice(0, 2600)
          : '(Inspect attached page image or course topic)')
    );
  }

  const pdfRows = await db
    .select({
      title: pdfMaterials.title,
      category: pdfMaterials.category,
    })
    .from(pdfMaterials)
    .where(
      input.courseId
        ? eq(pdfMaterials.courseId, input.courseId)
        : and(
            eq(pdfMaterials.sessionId, input.sessionId),
            eq(pdfMaterials.academicLevel, input.academicLevel),
            eq(pdfMaterials.semesterNumber, input.semesterNumber)
          )
    );

  return {
    realAudioLectures,
    listenedAudioCount,
    audioSections,
    textbookRows,
    textbookSections,
    visualTextbookParts,
    pdfRows,
  };
}

async function generateQuestionBatchWithGemini(params: {
  ai: ReturnType<typeof getGeminiClient>;
  academicLevel: string;
  semesterNumber: number;
  examTitle: string;
  batchCount: number;
  angleNote: string;
  audioSections: string[];
  textbookSections: string[];
  pdfRows: Array<{ title: string; category: string }>;
  visualTextbookParts: Array<{
    text?: string;
    inlineData?: { mimeType: string; data: string };
  }>;
  topicAnchorText?: string;
  avoidQuestions?: string[];
}): Promise<Array<Omit<GeneratedCbtQuestionItem, 'questionNumber'>>> {
  const avoidBlock =
    params.avoidQuestions && params.avoidQuestions.length > 0
      ? `\n\n=== PREVIOUSLY ASKED QUESTIONS (DO NOT REPEAT OR CLOSELY REWORD THESE) ===\n` +
        params.avoidQuestions
          .slice(0, 80)
          .map((q, idx) => `${idx + 1}. ${q.slice(0, 180)}`)
          .join('\n')
      : '';

  const topicAnchorBlock = params.topicAnchorText
    ? `\n\n=== SUBJECTS & TOPICS COVERED BY THIS EXAM ===\n${params.topicAnchorText}`
    : '';

  const promptText =
    `You are an expert university examiner creating a Computer-Based Test (CBT) for:\n` +
    `- Academic Level: ${params.academicLevel}\n` +
    `- Semester: ${params.semesterNumber === 1 ? 'First Semester' : 'Second Semester'}\n` +
    `- Exam Title: ${params.examTitle}\n` +
    `- Exact Number of Questions Required: ${params.batchCount}\n` +
    `- Focus Angle: ${params.angleNote}\n\n` +
    `INSTRUCTIONS:\n` +
    `1. Create EXACTLY ${params.batchCount} distinct, rigorous, university-level multiple-choice questions.\n` +
    `2. Stay strictly on the SAME subjects, courses, and topics covered in the Audio Lectures, Textbooks, and Subject Topics below.\n` +
    `3. Every question MUST be completely fresh and different from any question in the AVOID LIST below (test different concepts, subtopics, scenarios, definitions, and applications).\n` +
    `4. Every question MUST have exactly 4 plausible, distinct options (optionA, optionB, optionC, optionD) and one unambiguous correctOption ("A", "B", "C", or "D").\n` +
    `5. Do NOT include "All of the above" or "None of the above", and never repeat a question.\n\n` +
    `=== AUDIO LECTURES FOR ${params.academicLevel.toUpperCase()} SEMESTER ${params.semesterNumber} ===\n` +
    (params.audioSections.length > 0
      ? params.audioSections.join('\n\n---\n\n')
      : 'No uploaded audio lectures in this semester slot.') +
    `\n\n=== UPLOADED TEXTBOOK CONTENT ===\n` +
    (params.textbookSections.length > 0
      ? params.textbookSections.join('\n\n---\n\n')
      : 'No textbook pages uploaded for this semester slot.') +
    (params.pdfRows.length > 0
      ? `\n\n=== COURSE STUDY GUIDES ===\n${params.pdfRows
          .map((p) => `- [${p.category}] ${p.title}`)
          .join('\n')}`
      : '') +
    topicAnchorBlock +
    avoidBlock;

  const schemaConfig = {
    systemInstruction:
      'You are an academic CBT assessment generator. Return ONLY valid JSON matching the schema.',
    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          questionText: { type: Type.STRING },
          optionA: { type: Type.STRING },
          optionB: { type: Type.STRING },
          optionC: { type: Type.STRING },
          optionD: { type: Type.STRING },
          correctOption: {
            type: Type.STRING,
            enum: ['A', 'B', 'C', 'D'],
          },
        },
        required: [
          'questionText',
          'optionA',
          'optionB',
          'optionC',
          'optionD',
          'correctOption',
        ],
      },
    },
  };

  let response;
  try {
    response = await generateContentWithRetry(params.ai, {
      model: GEMINI_TUTOR_MODEL,
      contents: [
        {
          role: 'user',
          parts: [{ text: promptText }, ...params.visualTextbookParts],
        },
      ],
      config: schemaConfig,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fallbackConfig = /thinking/i.test(msg)
      ? {
          systemInstruction: schemaConfig.systemInstruction,
          responseMimeType: schemaConfig.responseMimeType,
          responseSchema: schemaConfig.responseSchema,
        }
      : schemaConfig;

    if (params.visualTextbookParts.length > 0 || /thinking/i.test(msg)) {
      console.warn('CBT batch fallback to text-only/standard config:', msg.slice(0, 140));
      response = await generateContentWithRetry(params.ai, {
        model: GEMINI_TUTOR_MODEL,
        contents: [
          {
            role: 'user',
            parts: [{ text: promptText }],
          },
        ],
        config: fallbackConfig,
      });
    } else {
      throw err;
    }
  }

  let rawJson = '[]';
  try {
    rawJson = (response.text || '[]').trim();
  } catch {
    rawJson = '[]';
  }
  const parsed = JSON.parse(rawJson) as Array<Record<string, unknown>>;
  if (!Array.isArray(parsed)) return [];

  const out: Array<Omit<GeneratedCbtQuestionItem, 'questionNumber'>> = [];
  for (const item of parsed) {
    const qText = String(item.questionText || '').trim();
    const optA = String(item.optionA || '').trim();
    const optB = String(item.optionB || '').trim();
    const optC = String(item.optionC || '').trim();
    const optD = String(item.optionD || '').trim();
    const ansRaw = String(item.correctOption || '')
      .trim()
      .toUpperCase();
    const correctOption: 'A' | 'B' | 'C' | 'D' =
      ansRaw === 'A' || ansRaw === 'B' || ansRaw === 'C' || ansRaw === 'D'
        ? ansRaw
        : 'A';

    if (qText && optA && optB && optC && optD) {
      out.push(
        shuffleQuestionOptions({
          questionText: qText,
          optionA: optA,
          optionB: optB,
          optionC: optC,
          optionD: optD,
          correctOption,
        })
      );
    }
  }
  return out;
}

async function generateDistinctQuestionSet(params: {
  academicLevel: string;
  semesterNumber: number;
  examTitle: string;
  targetCount: number;
  audioSections: string[];
  textbookSections: string[];
  pdfRows: Array<{ title: string; category: string }>;
  visualTextbookParts: Array<{
    text?: string;
    inlineData?: { mimeType: string; data: string };
  }>;
  topicAnchorText?: string;
  avoidQuestions?: string[];
}): Promise<GeneratedCbtQuestionItem[]> {
  const ai = getGeminiClient();
  const seenKeys = new Set<string>(
    (params.avoidQuestions || []).map((q) => normalizeQuestionKey(q))
  );
  const collected: GeneratedCbtQuestionItem[] = [];

  const pushUnique = (items: Array<Omit<GeneratedCbtQuestionItem, 'questionNumber'>>) => {
    for (const item of items) {
      const key = normalizeQuestionKey(item.questionText);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      collected.push({
        ...item,
        questionNumber: collected.length + 1,
      });
      if (collected.length >= params.targetCount) break;
    }
  };

  if (params.targetCount >= 30) {
    const firstHalf = Math.ceil(params.targetCount / 2);
    const secondHalf = params.targetCount - firstHalf;

    const [batchA, batchB] = await Promise.all([
      generateQuestionBatchWithGemini({
        ai,
        academicLevel: params.academicLevel,
        semesterNumber: params.semesterNumber,
        examTitle: params.examTitle,
        batchCount: firstHalf,
        angleNote:
          'Foundational concepts, key definitions, historical/conceptual facts, and core lecture principles.',
        audioSections: params.audioSections,
        textbookSections: params.textbookSections,
        pdfRows: params.pdfRows,
        visualTextbookParts: params.visualTextbookParts,
        topicAnchorText: params.topicAnchorText,
        avoidQuestions: params.avoidQuestions,
      }),
      generateQuestionBatchWithGemini({
        ai,
        academicLevel: params.academicLevel,
        semesterNumber: params.semesterNumber,
        examTitle: params.examTitle,
        batchCount: secondHalf,
        angleNote:
          'Applied scenarios, analytical comparisons, mechanisms, real-world examples, and deeper textbook details (do NOT overlap with basic definition questions).',
        audioSections: params.audioSections,
        textbookSections: params.textbookSections,
        pdfRows: params.pdfRows,
        visualTextbookParts: [],
        topicAnchorText: params.topicAnchorText,
        avoidQuestions: params.avoidQuestions,
      }),
    ]);

    pushUnique(batchA);
    pushUnique(batchB);
  } else {
    const singleBatch = await generateQuestionBatchWithGemini({
      ai,
      academicLevel: params.academicLevel,
      semesterNumber: params.semesterNumber,
      examTitle: params.examTitle,
      batchCount: params.targetCount,
      angleNote: 'Balanced coverage across all lecture topics and textbook pages.',
      audioSections: params.audioSections,
      textbookSections: params.textbookSections,
      pdfRows: params.pdfRows,
      visualTextbookParts: params.visualTextbookParts,
      topicAnchorText: params.topicAnchorText,
      avoidQuestions: params.avoidQuestions,
    });
    pushUnique(singleBatch);
  }

  // One fast top-up call if deduplication trimmed a couple questions below targetCount
  if (collected.length < params.targetCount) {
    const remaining = params.targetCount - collected.length;
    try {
      const topUp = await generateQuestionBatchWithGemini({
        ai,
        academicLevel: params.academicLevel,
        semesterNumber: params.semesterNumber,
        examTitle: params.examTitle,
        batchCount: remaining,
        angleNote:
          'Additional distinct subtopics and edge-case questions not already covered.',
        audioSections: params.audioSections,
        textbookSections: params.textbookSections,
        pdfRows: params.pdfRows,
        visualTextbookParts: [],
        topicAnchorText: params.topicAnchorText,
        avoidQuestions: [
          ...(params.avoidQuestions || []).slice(0, 40),
          ...collected.map((c) => c.questionText),
        ],
      });
      pushUnique(topUp);
    } catch (topUpErr) {
      console.warn('CBT top-up generation warning:', topUpErr);
    }
  }

  return shuffleCrypto(collected).map((q, idx) => ({
    ...q,
    questionNumber: idx + 1,
  }));
}

export async function prepareNextCbtSourcesStep(input: {
  sessionId: number;
  courseId?: number;
  academicLevel: string;
  semesterNumber: 1 | 2;
  attemptedAudioIds?: number[];
  attemptedTextbookIds?: number[];
}): Promise<PrepareCbtStepResult> {
  const attemptedAudioSet = new Set(input.attemptedAudioIds || []);
  const attemptedBookSet = new Set(input.attemptedTextbookIds || []);

  let courseCodeNorm = '';
  if (input.courseId) {
    const [courseRow] = await db
      .select({ courseCode: courses.courseCode })
      .from(courses)
      .where(eq(courses.id, input.courseId))
      .limit(1);
    if (courseRow) courseCodeNorm = courseRow.courseCode.trim().toLowerCase();
  }

  const lectureRows = await db
    .select()
    .from(lectures)
    .where(
      input.courseId
        ? eq(lectures.courseId, input.courseId)
        : and(
            eq(lectures.sessionId, input.sessionId),
            eq(lectures.academicLevel, input.academicLevel),
            eq(lectures.semesterNumber, input.semesterNumber)
          )
    )
    .orderBy(asc(lectures.topicOrder), asc(lectures.id));

  const pendingLectures = lectureRows.filter(
    (l) =>
      Boolean(l.audioFileName) &&
      !l.audioFileName!.startsWith('seed_') &&
      !l.transcriptText.trim() &&
      !attemptedAudioSet.has(l.id)
  );

  if (pendingLectures.length > 0 && isGeminiConfigured()) {
    const target = pendingLectures[0];
    attemptedAudioSet.add(target.id);
    try {
      await ensureLectureTranscribed(target);
    } catch (err) {
      console.warn(`CBT audio preparation skipped for lecture ${target.id}:`, err);
    }
    const remainingAudioCount = Math.max(0, pendingLectures.length - 1);
    return {
      done: false,
      processedLabel: `Listened to ${target.courseCode}: ${target.topicTitle}`,
      remainingAudioCount,
      remainingTextbookCount: 0,
      attemptedAudioIds: Array.from(attemptedAudioSet),
      attemptedTextbookIds: Array.from(attemptedBookSet),
    };
  }

  const allBookRows = await db
    .select()
    .from(textbookImages)
    .where(
      and(
        or(
          eq(textbookImages.sessionId, input.sessionId),
          isNull(textbookImages.sessionId)
        ),
        or(
          eq(textbookImages.academicLevel, input.academicLevel),
          eq(textbookImages.academicLevel, 'All Levels')
        )
      )
    )
    .orderBy(
      asc(textbookImages.bookTitle),
      asc(textbookImages.pageOrder),
      asc(textbookImages.id)
    );

  const textbookRows = input.courseId
    ? allBookRows.filter(
        (tb) =>
          tb.courseId === input.courseId ||
          (courseCodeNorm && tb.courseCode.trim().toLowerCase() === courseCodeNorm) ||
          (tb.courseId === null && tb.courseCode.trim().toUpperCase() === 'GES')
      )
    : allBookRows.filter(
        (tb) => tb.semesterNumber === input.semesterNumber || tb.semesterNumber === 0
      );

  const pendingTextbooks = textbookRows
    .slice(0, 24)
    .filter((tb) => !tb.extractedText.trim() && !attemptedBookSet.has(tb.id));

  if (pendingTextbooks.length > 0 && isGeminiConfigured()) {
    const batch = pendingTextbooks.slice(0, 3);
    for (const tb of batch) {
      attemptedBookSet.add(tb.id);
      try {
        const loaded = await loadTextbookImageBytes(tb.fileName, tb.mimeType);
        if (loaded) {
          const extracted = await extractTextbookImageContent(
            loaded.buffer,
            loaded.mimeType,
            {
              bookTitle: tb.bookTitle,
              courseCode: tb.courseCode,
              pageLabel: tb.pageLabel,
            }
          );
          if (extracted.trim()) {
            await db
              .update(textbookImages)
              .set({ extractedText: extracted })
              .where(eq(textbookImages.id, tb.id));
          }
        }
      } catch (err) {
        console.warn(`CBT textbook prep skipped for page ${tb.id}:`, err);
      }
    }

    const remainingTextbookCount = Math.max(
      0,
      pendingTextbooks.length - batch.length
    );
    return {
      done: remainingTextbookCount === 0,
      processedLabel: `Read ${batch[0].bookTitle} (${batch
        .map((b) => b.pageLabel)
        .join(', ')})`,
      remainingAudioCount: 0,
      remainingTextbookCount,
      attemptedAudioIds: Array.from(attemptedAudioSet),
      attemptedTextbookIds: Array.from(attemptedBookSet),
    };
  }

  return {
    done: true,
    processedLabel: 'Source materials ready.',
    remainingAudioCount: 0,
    remainingTextbookCount: 0,
    attemptedAudioIds: Array.from(attemptedAudioSet),
    attemptedTextbookIds: Array.from(attemptedBookSet),
  };
}

export async function generateCbtExamFromAudioAndTextbooks(
  input: GenerateCbtExamInput
) {
  if (!isGeminiConfigured()) {
    throw new Error('AI service is not configured yet.');
  }

  const targetCount = Math.min(
    100,
    Math.max(5, Math.floor(input.questionCount || DEFAULT_CBT_QUESTIONS_PER_ATTEMPT))
  );
  const durationMinutes = Math.min(
    240,
    Math.max(5, Math.floor(input.durationMinutes || 45))
  );
  const passMarkPercent = Math.min(
    100,
    Math.max(1, Math.floor(input.passMarkPercent || 50))
  );
  let courseMeta: typeof courses.$inferSelect | undefined;
  if (input.courseId) {
    const [foundCourse] = await db
      .select()
      .from(courses)
      .where(eq(courses.id, input.courseId))
      .limit(1);
    courseMeta = foundCourse;
  }

  const targetLevel = courseMeta?.academicLevel || input.academicLevel;
  const targetSemester = courseMeta?.semesterNumber || input.semesterNumber;
  const targetCourseCode = courseMeta?.courseCode || input.courseCode || '';

  const cleanTitle =
    (input.title || '').trim() ||
    (courseMeta
      ? `${courseMeta.courseCode} — ${courseMeta.title} CBT Examination`
      : `${targetLevel} ${
          targetSemester === 1 ? 'First' : 'Second'
        } Semester CBT Examination`);

  const ctx = await gatherSemesterSourceContext({
    sessionId: input.sessionId,
    courseId: input.courseId,
    courseCode: targetCourseCode,
    academicLevel: targetLevel,
    semesterNumber: targetSemester,
    skipInlineSlowExtraction: input.skipInlineSlowExtraction,
  });

  if (ctx.realAudioLectures.length === 0 && ctx.textbookRows.length === 0) {
    throw new Error(
      courseMeta
        ? `No uploaded audio lectures or textbook images were found for ${courseMeta.courseCode} (${targetLevel}). Please upload course audio lectures or textbook pages first.`
        : `No uploaded audio lectures or textbook images were found for ${targetLevel}. Please upload audio lectures or textbook pages first.`
    );
  }

  const normalizedQuestions = await generateDistinctQuestionSet({
    academicLevel: targetLevel,
    semesterNumber: targetSemester,
    examTitle: cleanTitle,
    targetCount,
    audioSections: ctx.audioSections,
    textbookSections: ctx.textbookSections,
    pdfRows: ctx.pdfRows,
    visualTextbookParts: ctx.visualTextbookParts,
  });

  if (normalizedQuestions.length === 0) {
    throw new Error('Generated CBT questions were incomplete. Please retry.');
  }

  const sourceSummary = `AI Generated (${normalizedQuestions.length} Qs) from ${
    ctx.listenedAudioCount
  } audio lecture${ctx.listenedAudioCount === 1 ? '' : 's'} & ${
    ctx.textbookRows.length
  } textbook page${ctx.textbookRows.length === 1 ? '' : 's'}`;

  const [existingExam] = await db
    .select()
    .from(cbtExams)
    .where(
      input.courseId
        ? eq(cbtExams.courseId, input.courseId)
        : and(
            eq(cbtExams.sessionId, input.sessionId),
            eq(cbtExams.academicLevel, targetLevel),
            eq(cbtExams.semesterNumber, targetSemester)
          )
    )
    .limit(1);

  let examId: number;
  if (existingExam) {
    const [updated] = await db
      .update(cbtExams)
      .set({
        courseId: input.courseId ?? existingExam.courseId,
        academicLevel: targetLevel,
        semesterNumber: targetSemester,
        title: cleanTitle,
        durationMinutes,
        passMarkPercent,
        isPublished: input.isPublished !== false,
        questionsFileName: 'ai-audio-textbook-generated',
        answersFileName: null,
        sourceSummary,
        updatedAt: new Date(),
      })
      .where(eq(cbtExams.id, existingExam.id))
      .returning();
    examId = updated.id;

    await db.delete(cbtAttempts).where(eq(cbtAttempts.examId, examId));
    await db.delete(cbtQuestions).where(eq(cbtQuestions.examId, examId));
  } else {
    const [created] = await db
      .insert(cbtExams)
      .values({
        sessionId: input.sessionId,
        courseId: input.courseId ?? null,
        academicLevel: targetLevel,
        semesterNumber: targetSemester,
        title: cleanTitle,
        durationMinutes,
        passMarkPercent,
        isPublished: input.isPublished !== false,
        questionsFileName: 'ai-audio-textbook-generated',
        answersFileName: null,
        sourceSummary,
      })
      .returning();
    examId = created.id;
  }

  await db.insert(cbtQuestions).values(
    normalizedQuestions.map((q) => ({
      examId,
      questionNumber: q.questionNumber,
      questionText: q.questionText,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      optionE: null,
      correctOption: q.correctOption,
    }))
  );

  return {
    examId,
    generatedCount: normalizedQuestions.length,
    audioCount: ctx.listenedAudioCount,
    textbookPageCount: ctx.textbookRows.length,
    sourceSummary,
  };
}

export async function prepareCbtAttemptQuestionIds(input: {
  exam: typeof cbtExams.$inferSelect;
  userId: number;
  allQuestions: Array<typeof cbtQuestions.$inferSelect>;
  priorAttempts: Array<typeof cbtAttempts.$inferSelect>;
  targetCount?: number;
  isRetake?: boolean;
}): Promise<number[]> {
  const desiredCount = Math.min(
    100,
    Math.max(5, input.targetCount || DEFAULT_CBT_QUESTIONS_PER_ATTEMPT)
  );

  const seenQuestionIds = new Set<number>();
  for (const att of input.priorAttempts) {
    try {
      const parsed = JSON.parse(att.questionOrderJson);
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          const n = Number(id);
          if (Number.isInteger(n) && n > 0) seenQuestionIds.add(n);
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const unseenQuestions = input.allQuestions.filter(
    (q) => !seenQuestionIds.has(q.id)
  );

  // If this is a first attempt and we already have >= 50 questions, or if there are already >= 50 unseen questions in the bank:
  if (!input.isRetake && input.allQuestions.length >= desiredCount) {
    const pool =
      unseenQuestions.length >= desiredCount
        ? unseenQuestions
        : [
            ...shuffleCrypto(unseenQuestions),
            ...shuffleCrypto(
              input.allQuestions.filter((q) => seenQuestionIds.has(q.id))
            ),
          ];
    return shuffleCrypto(pool.slice(0, desiredCount).map((q) => q.id));
  }

  if (input.isRetake && unseenQuestions.length >= desiredCount) {
    return shuffleCrypto(unseenQuestions)
      .slice(0, desiredCount)
      .map((q) => q.id);
  }

  // Need more unseen questions (to reach 50 different scattered questions on the same subjects/topics)
  const missingForStudent = Math.max(0, desiredCount - unseenQuestions.length);
  const canGenerateMore =
    missingForStudent > 0 &&
    isGeminiConfigured() &&
    input.allQuestions.length < MAX_CBT_BANK_QUESTIONS_PER_EXAM;

  let newlyInsertedIds: number[] = [];

  if (canGenerateMore) {
    try {
      const ctx = await gatherSemesterSourceContext({
        sessionId: input.exam.sessionId,
        courseId: input.exam.courseId ?? undefined,
        academicLevel: input.exam.academicLevel,
        semesterNumber: input.exam.semesterNumber,
        skipInlineSlowExtraction: true,
      });

      const seenOrExistingTexts = input.allQuestions
        .filter((q) => seenQuestionIds.has(q.id) || input.allQuestions.length <= 80)
        .map((q) => q.questionText);

      const topicAnchorText = input.allQuestions
        .slice(0, 30)
        .map((q, idx) => `${idx + 1}. ${q.questionText.slice(0, 140)}`)
        .join('\n');

      const generated = await generateDistinctQuestionSet({
        academicLevel: input.exam.academicLevel,
        semesterNumber: input.exam.semesterNumber,
        examTitle: input.exam.title,
        targetCount: missingForStudent,
        audioSections: ctx.audioSections,
        textbookSections: ctx.textbookSections,
        pdfRows: ctx.pdfRows,
        visualTextbookParts: [],
        topicAnchorText,
        avoidQuestions: seenOrExistingTexts,
      });

      if (generated.length > 0) {
        const baseNumber =
          input.allQuestions.reduce(
            (max, q) => Math.max(max, q.questionNumber || 0),
            0
          ) + 1;
        const inserted = await db
          .insert(cbtQuestions)
          .values(
            generated.map((q, idx) => ({
              examId: input.exam.id,
              questionNumber: baseNumber + idx,
              questionText: q.questionText,
              optionA: q.optionA,
              optionB: q.optionB,
              optionC: q.optionC,
              optionD: q.optionD,
              optionE: null,
              correctOption: q.correctOption,
            }))
          )
          .returning({ id: cbtQuestions.id });
        newlyInsertedIds = inserted.map((r) => r.id);
      }
    } catch (err) {
      console.warn('CBT retake fresh-question generation fallback:', err);
    }
  }

  const combinedUnseenIds = [
    ...unseenQuestions.map((q) => q.id),
    ...newlyInsertedIds,
  ];
  const finalPool: number[] = [...shuffleCrypto(combinedUnseenIds)];

  if (finalPool.length < desiredCount) {
    const usedSet = new Set(finalPool);
    // Prioritize questions not in the very latest attempt first so consecutive retakes stay different
    const latestAttemptIds = new Set<number>();
    if (input.priorAttempts.length > 0) {
      try {
        const latestParsed = JSON.parse(input.priorAttempts[0].questionOrderJson);
        if (Array.isArray(latestParsed)) {
          for (const id of latestParsed) latestAttemptIds.add(Number(id));
        }
      } catch {
        // Ignore
      }
    }
    const olderSeen = shuffleCrypto(
      input.allQuestions.filter(
        (q) => !usedSet.has(q.id) && !latestAttemptIds.has(q.id)
      )
    );
    const latestSeen = shuffleCrypto(
      input.allQuestions.filter(
        (q) => !usedSet.has(q.id) && latestAttemptIds.has(q.id)
      )
    );
    for (const q of [...olderSeen, ...latestSeen]) {
      finalPool.push(q.id);
      if (finalPool.length >= desiredCount) break;
    }
  }

  return shuffleCrypto(finalPool.slice(0, desiredCount));
}
