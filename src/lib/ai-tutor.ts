import fs from 'fs';
import { ThinkingLevel } from '@google/genai';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicSessions,
  aiChatMessages,
  courses,
  lectures,
  pdfMaterials,
  textbookImages,
} from '../db/schema.ts';
import type { AiTextbookCitation, AiWebSource } from '../types.ts';
import {
  GEMINI_FAST_CHAT_MODEL,
  GEMINI_TUTOR_MODEL,
  generateContentWithRetry,
  getGeminiClient,
  isGeminiConfigured,
} from './gemini-client.ts';
import { ensureLectureTranscribed } from './lecture-transcriber.ts';
import {
  detectImageMimeFromBuffer,
  isGeminiSupportedImageMime,
  readMediaBufferFromDb,
  resolveImagePath,
} from './media-storage.ts';

const EDUCATIONAL_REFUSAL_TEXT =
  'This is an educational AI. I cannot answer questions that are harmful, inappropriate, or non-educative. Please ask me about your studies, general knowledge, or constructive news topics.';

const STOP_WORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'all', 'also', 'and', 'any',
  'are', 'because', 'been', 'before', 'being', 'below', 'between', 'both',
  'but', 'can', 'could', 'did', 'does', 'doing', 'down', 'during', 'each',
  'explain', 'few', 'for', 'from', 'further', 'had', 'has', 'have', 'having',
  'here', 'how', 'into', 'its', 'just', 'like', 'more', 'most', 'not', 'now',
  'off', 'once', 'only', 'other', 'our', 'out', 'over', 'page', 'please',
  'same', 'she', 'should', 'some', 'such', 'tell', 'than', 'that', 'the',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through',
  'under', 'until', 'very', 'was', 'were', 'what', 'when', 'where', 'which',
  'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
]);

function extractSearchTerms(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    )
  ).slice(0, 24);
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNewsOrCurrentAffairsQuery(message: string): boolean {
  const lower = message.toLowerCase();
  return /\b(news|headline|headlines|latest|today|yesterday|this week|this month|this year|current|currently|now|trending|breaking|update|updates|happening|happened|recent|recently|president|prime minister|governor|minister|chancellor|king|queen|pope|speaker|senator|mayor|ceo|chairman|leader|emir|sultan|oba|obi|vice chancellor|elected|election|elections|removed|resigned|impeached|appointed|replaced|sworn in|government|parliament|cabinet|economy|inflation|exchange rate|naira|dollar|cbn|asuu|jamb|waec|nysc|neco|university|tech news|world news|nigeria|africa|israel|usa|uk|china|russia|ukraine|gaza|football|premier league|champions league|match|score|standings|crypto|bitcoin|stock|oil|fuel|price|prices|weather|2024|2025|2026|2027|2028|2029)\b/.test(
    lower
  );
}

function needsLiveWebVerification(message: string): boolean {
  const lower = message.toLowerCase();
  if (isNewsOrCurrentAffairsQuery(lower)) return true;
  return /\b(who is|who's|who are|who was|who leads|who won|who owns|who holds|incumbent|successor|head of state|head of government|capital of|currency of|population of|cost of|price of|weather in|score of)\b/.test(
    lower
  );
}

function isCasualGreeting(message: string): boolean {
  const trimmed = message.trim().toLowerCase().replace(/[!?.]+$/g, '');
  return /^(hi|hello|hey|good morning|good afternoon|good evening|how are you|thanks|thank you|ok|okay|cool|great|bye|goodbye)$/.test(
    trimmed
  );
}

interface ParsedNewsItem {
  title: string;
  link: string;
  pubDate: string;
  source: string;
}

const NEWS_CACHE_TTL_MS = 5 * 60 * 1000;
const newsRssCache = new Map<
  string,
  { expiresAt: number; data: { newsSummaryText: string; sources: AiWebSource[] } }
>();

async function fetchRssFeed(url: string): Promise<ParsedNewsItem[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1100);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; PublicAdmin-EduBot/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items: ParsedNewsItem[] = [];
    const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
    for (const match of itemMatches) {
      const block = match[1];
      const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
      const rawLink = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '';
      const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
      const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '';

      const title = decodeXmlEntities(rawTitle);
      const link = decodeXmlEntities(rawLink);
      if (title && /^https?:\/\//i.test(link)) {
        items.push({
          title,
          link,
          pubDate: decodeXmlEntities(rawDate),
          source: decodeXmlEntities(rawSource),
        });
      }
      if (items.length >= 10) break;
    }
    return items;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchLiveNewsContext(query: string): Promise<{
  newsSummaryText: string;
  sources: AiWebSource[];
}> {
  const cleanedTopic = query
    .replace(
      /\b(what is|who is|who's|who are|who leads|tell me|give me|current|currently|present|right now|at the moment|latest|today'?s?|recent|breaking|news|about|on|the|update|updates|headlines?)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);

  const cacheKey = cleanedTopic.toLowerCase() || '_general_';
  const cached = newsRssCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const feedUrls: string[] = [];
  if (cleanedTopic.length >= 3) {
    feedUrls.push(
      `https://news.google.com/rss/search?q=${encodeURIComponent(cleanedTopic)}&hl=en-US&gl=US&ceid=US:en`
    );
    feedUrls.push(
      `https://news.google.com/rss/search?q=${encodeURIComponent(cleanedTopic)}&hl=en-NG&gl=NG&ceid=NG:en`
    );
  } else {
    feedUrls.push('https://news.google.com/rss?hl=en-NG&gl=NG&ceid=NG:en');
  }

  const results = await Promise.all(feedUrls.map((u) => fetchRssFeed(u)));
  const seen = new Set<string>();
  const combined: ParsedNewsItem[] = [];
  for (const list of results) {
    for (const item of list) {
      const key = item.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(item);
      }
      if (combined.length >= 10) break;
    }
    if (combined.length >= 10) break;
  }

  if (combined.length === 0) {
    return { newsSummaryText: '', sources: [] };
  }

  const newsSummaryText = combined
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.title}${item.source ? ` (${item.source})` : ''}${item.pubDate ? ` — ${item.pubDate}` : ''}`
    )
    .join('\n');

  const sources: AiWebSource[] = combined.slice(0, 5).map((item) => ({
    title: item.source ? `${item.title} — ${item.source}` : item.title,
    uri: item.link,
  }));

  const data = { newsSummaryText, sources };
  newsRssCache.set(cacheKey, { expiresAt: Date.now() + NEWS_CACHE_TTL_MS, data });
  if (newsRssCache.size > 40) {
    const oldestKey = newsRssCache.keys().next().value;
    if (oldestKey) newsRssCache.delete(oldestKey);
  }
  return data;
}

export async function loadTextbookImageBytes(
  fileName: string,
  fallbackMime: string
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const fromDb = await readMediaBufferFromDb(fileName);
  if (fromDb && fromDb.buffer.length > 0) {
    return {
      buffer: fromDb.buffer,
      mimeType: fromDb.mimeType || fallbackMime || 'image/jpeg',
    };
  }
  const diskPath = resolveImagePath(fileName);
  if (fs.existsSync(diskPath)) {
    return {
      buffer: fs.readFileSync(diskPath),
      mimeType: fallbackMime || 'image/jpeg',
    };
  }
  return null;
}

export async function extractTextbookImageContent(
  buffer: Buffer,
  mimeType: string,
  meta: {
    bookTitle: string;
    courseCode: string;
    pageLabel: string;
  }
): Promise<string> {
  if (!isGeminiConfigured() || buffer.length === 0) return '';
  const trueMime = detectImageMimeFromBuffer(buffer, mimeType);
  if (!isGeminiSupportedImageMime(trueMime)) return '';
  try {
    const ai = getGeminiClient();
    const response = await generateContentWithRetry(ai, {
      model: GEMINI_TUTOR_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: trueMime === 'image/jpg' ? 'image/jpeg' : trueMime,
                data: buffer.toString('base64'),
              },
            },
            {
              text:
                `You are indexing an academic textbook page image for a university study assistant.\n` +
                `Textbook: ${meta.bookTitle} (${meta.courseCode}) — ${meta.pageLabel}\n\n` +
                `Transcribe ALL readable text on this page faithfully (headings, paragraphs, bullet points, definitions, tables, formulas, and captions). ` +
                `If there are charts, diagrams, or illustrations, summarize what they show clearly. Output plain clean text without commentary.`,
            },
          ],
        },
      ],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    return (response.text || '').trim().slice(0, 25000);
  } catch (err) {
    console.warn('Textbook image indexing warning:', err);
    return '';
  }
}

export interface GenerateAiTutorInput {
  userId: number;
  studentName: string;
  studentLevel: string;
  sessionId: number | null;
  semesterNumber?: number | null;
  courseId?: number | null;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface GenerateAiTutorResult {
  replyText: string;
  citations: AiTextbookCitation[];
  webSources: AiWebSource[];
  refused: boolean;
}

let searchGroundingCooldownUntil = 0;
let backgroundCourseIndexRunning = false;

function scheduleBackgroundCourseIndexing(
  pendingBooks: Array<{
    id: number;
    fileName: string;
    mimeType: string;
    bookTitle: string;
    courseCode: string;
    pageLabel: string;
  }>,
  pendingLectures: Array<{
    id: number;
    courseCode: string;
    topicTitle: string;
    description: string;
    audioFileName: string | null;
    audioMimeType: string;
    transcriptText: string;
  }>
) {
  if (
    backgroundCourseIndexRunning ||
    !isGeminiConfigured() ||
    (pendingBooks.length === 0 && pendingLectures.length === 0)
  ) {
    return;
  }
  backgroundCourseIndexRunning = true;
  setImmediate(() => {
    void (async () => {
      try {
        for (const row of pendingBooks.slice(0, 3)) {
          const loaded = await loadTextbookImageBytes(row.fileName, row.mimeType);
          if (loaded) {
            const extracted = await extractTextbookImageContent(
              loaded.buffer,
              loaded.mimeType,
              {
                bookTitle: row.bookTitle,
                courseCode: row.courseCode,
                pageLabel: row.pageLabel,
              }
            );
            if (extracted) {
              await db
                .update(textbookImages)
                .set({ extractedText: extracted })
                .where(eq(textbookImages.id, row.id));
            }
          }
        }
        for (const lec of pendingLectures.slice(0, 1)) {
          await ensureLectureTranscribed(lec);
        }
      } catch (err) {
        console.warn('Background course indexing warning:', err);
      } finally {
        backgroundCourseIndexRunning = false;
      }
    })();
  });
}

async function generateTutorContentWithSearchFallback(
  ai: ReturnType<typeof getGeminiClient>,
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }>,
  systemInstruction: string,
  useGoogleSearch: boolean
) {
  const hasInlineImages = contents.some((c) =>
    c.parts.some((p) => Boolean(p.inlineData))
  );
  const stripInlineImages = () =>
    contents.map((c) => ({
      ...c,
      parts: c.parts.filter((p) => !p.inlineData),
    }));

  const runWithOptionalSearch = async (targetContents: typeof contents) => {
    const now = Date.now();
    if (useGoogleSearch && now >= searchGroundingCooldownUntil) {
      try {
        return await generateContentWithRetry(ai, {
          model: GEMINI_FAST_CHAT_MODEL,
          contents: targetContents,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            tools: [{ googleSearch: {} }],
          },
        });
      } catch (err) {
        const status = (err as { status?: number })?.status;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          status === 429 ||
          status === 400 ||
          status === 403 ||
          /RESOURCE_EXHAUSTED|quota|grounding|search/i.test(msg)
        ) {
          searchGroundingCooldownUntil = Date.now() + 10 * 60 * 1000;
        } else {
          throw err;
        }
      }
    }

    try {
      return await generateContentWithRetry(ai, {
        model: GEMINI_FAST_CHAT_MODEL,
        contents: targetContents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/thinking/i.test(msg)) {
        return await generateContentWithRetry(ai, {
          model: GEMINI_FAST_CHAT_MODEL,
          contents: targetContents,
          config: {
            systemInstruction,
          },
        });
      }
      throw err;
    }
  };

  try {
    return await runWithOptionalSearch(contents);
  } catch (err) {
    if (!hasInlineImages) throw err;
    console.warn('AI tutor visual attachment fallback to text-only context:', err);
    return await runWithOptionalSearch(stripInlineImages());
  }
}

export async function generateAiTutorReply(
  input: GenerateAiTutorInput
): Promise<GenerateAiTutorResult> {
  const ai = getGeminiClient();

  const wantsNews = isNewsOrCurrentAffairsQuery(input.message);
  const explicitWebQuery = needsLiveWebVerification(input.message);

  // Run live news fetch and all DB metadata lookups in parallel for minimum latency
  const newsPromise =
    wantsNews || explicitWebQuery
      ? fetchLiveNewsContext(input.message)
      : Promise.resolve({ newsSummaryText: '', sources: [] as AiWebSource[] });

  const [allTextbookRows, activeSessRows, allCourseRows, allLectureRows, allPdfRows] =
    await Promise.all([
      db
        .select({
          id: textbookImages.id,
          sessionId: textbookImages.sessionId,
          courseId: textbookImages.courseId,
          academicLevel: textbookImages.academicLevel,
          semesterNumber: textbookImages.semesterNumber,
          bookTitle: textbookImages.bookTitle,
          courseCode: textbookImages.courseCode,
          pageOrder: textbookImages.pageOrder,
          pageLabel: textbookImages.pageLabel,
          fileName: textbookImages.fileName,
          mimeType: textbookImages.mimeType,
          extractedText: textbookImages.extractedText,
        })
        .from(textbookImages)
        .orderBy(
          asc(textbookImages.bookTitle),
          asc(textbookImages.pageOrder),
          asc(textbookImages.id)
        ),
      input.sessionId
        ? Promise.resolve([] as Array<{ id: number }>)
        : db
            .select({ id: academicSessions.id })
            .from(academicSessions)
            .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id))
            .limit(1),
      db
        .select({
          id: courses.id,
          sessionId: courses.sessionId,
          academicLevel: courses.academicLevel,
          courseCode: courses.courseCode,
          title: courses.title,
          description: courses.description,
        })
        .from(courses)
        .orderBy(asc(courses.academicLevel), asc(courses.sortOrder), asc(courses.id)),
      db
        .select({
          id: lectures.id,
          sessionId: lectures.sessionId,
          courseId: lectures.courseId,
          academicLevel: lectures.academicLevel,
          semesterNumber: lectures.semesterNumber,
          topicOrder: lectures.topicOrder,
          courseCode: lectures.courseCode,
          topicTitle: lectures.topicTitle,
          description: lectures.description,
          audioFileName: lectures.audioFileName,
          audioMimeType: lectures.audioMimeType,
          transcriptText: lectures.transcriptText,
        })
        .from(lectures)
        .orderBy(
          asc(lectures.academicLevel),
          asc(lectures.semesterNumber),
          asc(lectures.topicOrder),
          asc(lectures.id)
        ),
      db
        .select({
          sessionId: pdfMaterials.sessionId,
          courseId: pdfMaterials.courseId,
          academicLevel: pdfMaterials.academicLevel,
          semesterNumber: pdfMaterials.semesterNumber,
          title: pdfMaterials.title,
          category: pdfMaterials.category,
        })
        .from(pdfMaterials)
        .orderBy(asc(pdfMaterials.academicLevel), asc(pdfMaterials.semesterNumber)),
    ]);

  const effectiveSessionId = input.sessionId ?? activeSessRows[0]?.id ?? null;

  const sessionLectures = effectiveSessionId
    ? allLectureRows.filter((l) => l.sessionId === effectiveSessionId)
    : allLectureRows;
  const hasUploadedInSession = sessionLectures.some(
    (l) => Boolean(l.audioFileName) && !l.audioFileName!.startsWith('seed_')
  );
  const lectureRows =
    sessionLectures.length > 0 && (hasUploadedInSession || !effectiveSessionId)
      ? sessionLectures
      : allLectureRows;

  const pdfRows = effectiveSessionId
    ? allPdfRows.filter((p) => p.sessionId === effectiveSessionId)
    : allPdfRows;

  const queryContext = [
    input.message,
    ...input.history
      .filter((h) => h.role === 'user')
      .slice(-2)
      .map((h) => h.content),
  ].join(' ');
  const terms = extractSearchTerms(queryContext);

  const scoredPages = allTextbookRows.map((row) => {
    let score = 0;
    let termHits = 0;
    const haystack = `${row.bookTitle} ${row.courseCode} ${row.pageLabel} ${row.extractedText}`.toLowerCase();
    for (const term of terms) {
      if (haystack.includes(term)) {
        termHits += 1;
        score += 2;
      }
    }
    if (
      row.academicLevel === input.studentLevel ||
      row.academicLevel === 'All Levels'
    ) {
      score += 1;
    }
    if (input.courseId && row.courseId === input.courseId) {
      score += 3;
    } else if (
      input.semesterNumber &&
      (row.semesterNumber === input.semesterNumber || row.semesterNumber === 0)
    ) {
      score += 1;
    }
    return { row, score, termHits };
  });

  scoredPages.sort((a, b) => b.score - a.score || a.row.id - b.row.id);

  const topTextPages = scoredPages.slice(0, 5);
  // Only load image bytes if a matching/top page lacks extractedText and it's not a news query
  const candidateVisualPages =
    !wantsNews && !isCasualGreeting(input.message) && terms.length > 0
      ? scoredPages
          .filter((s) => !s.row.extractedText.trim() && (s.termHits > 0 || scoredPages[0]?.score <= 2))
          .slice(0, 2)
          .map((s) => s.row)
      : [];

  const attachedVisualPages = (
    await Promise.all(
      candidateVisualPages.map(async (row) => {
        const loaded = await loadTextbookImageBytes(row.fileName, row.mimeType);
        if (loaded && loaded.buffer.length > 0 && loaded.buffer.length <= 1_800_000) {
          return {
            row,
            buffer: loaded.buffer,
            mimeType: loaded.mimeType,
          };
        }
        return null;
      })
    )
  ).filter(
    (
      item
    ): item is {
      row: (typeof allTextbookRows)[number];
      buffer: Buffer;
      mimeType: string;
    } => Boolean(item)
  );

  const relevantLectures = lectureRows.filter((l) => {
    if (input.studentLevel === 'Admin') return true;
    if (input.studentLevel === 'Graduated') return l.academicLevel === '400 Level';
    return l.academicLevel === input.studentLevel;
  });

  const candidateLectures = relevantLectures;
  const scoredLectures = candidateLectures.map((l) => {
    let score = 0;
    let termHits = 0;
    const haystack = `${l.courseCode} ${l.topicTitle} ${l.description} ${l.transcriptText}`.toLowerCase();
    for (const term of terms) {
      if (haystack.includes(term)) {
        termHits += 1;
        score += 2;
      }
    }
    if (effectiveSessionId && l.sessionId === effectiveSessionId) score += 2;
    if (input.courseId && l.courseId === input.courseId) score += 3;
    if (l.academicLevel === input.studentLevel) score += 2;
    if (input.semesterNumber && l.semesterNumber === input.semesterNumber) score += 1;
    if (l.audioFileName && !l.audioFileName.startsWith('seed_')) score += 2;
    if (l.transcriptText.trim()) score += 1;
    return { row: l, score, termHits };
  });
  scoredLectures.sort((a, b) => b.score - a.score || a.row.topicOrder - b.row.topicOrder);

  // Trigger non-blocking background OCR / audio transcription so future turns stay fast
  const unindexedBooks = allTextbookRows.filter((r) => !r.extractedText.trim());
  const unindexedLectures = scoredLectures
    .map((s) => s.row)
    .filter(
      (l) =>
        Boolean(l.audioFileName) &&
        !l.audioFileName!.startsWith('seed_') &&
        !l.transcriptText.trim()
    );
  scheduleBackgroundCourseIndexing(unindexedBooks, unindexedLectures);

  const topAudioLectures = scoredLectures.slice(0, 4);
  const hasRealCourseContext =
    allTextbookRows.length > 0 ||
    topAudioLectures.some((item) => item.row.transcriptText.trim().length > 0);

  const textbookTextSection =
    topTextPages.length > 0
      ? topTextPages
          .map(({ row }) => {
            const excerpt = row.extractedText.trim()
              ? row.extractedText.trim().slice(0, 1200)
              : '(Visual textbook page attached)';
            return `${row.bookTitle} (${row.courseCode}, ${row.pageLabel}):\n${excerpt}`;
          })
          .join('\n\n---\n\n')
      : '';

  const lectureContextText =
    topAudioLectures.length > 0
      ? topAudioLectures
          .map(({ row: l }) => {
            const spoken = l.transcriptText.trim()
              ? `\n${l.transcriptText.trim().slice(0, 1400)}`
              : '';
            return `${l.courseCode} — ${l.topicTitle}${l.description ? `: ${l.description}` : ''}${spoken}`;
          })
          .join('\n\n---\n\n')
      : '';

  const relevantPdfs = pdfRows.filter((p) => {
    if (input.studentLevel === 'Admin') return true;
    if (input.studentLevel === 'Graduated') return p.academicLevel === '400 Level';
    return p.academicLevel === input.studentLevel;
  });
  const pdfContextText =
    relevantPdfs.length > 0
      ? relevantPdfs
          .slice(0, 12)
          .map((p) => `- ${p.title} (${p.category})`)
          .join('\n')
      : '';

  const liveNews = await newsPromise;
  const todayStr = new Date().toLocaleDateString('en-NG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  // Skip external search grounding when live Google News RSS already provided headlines or for standard academic queries
  const useLiveSearch = explicitWebQuery && !liveNews.newsSummaryText;

  const systemInstruction = `You are a highly intelligent, warm, articulate Public Administration Educational AI Assistant chatting with ${input.studentName} (${input.studentLevel}).
Today's date is ${todayStr}.

CORE CAPABILITIES & RULES:
1. HIGHLY INTELLIGENT & NATURAL CONVERSATION:
   - You can chat freely, intelligently, and helpfully even if no textbooks or extra files have been uploaded.
   - Give deep, clear, accurate explanations, practical examples, step-by-step problem solving, essay/study coaching, public administration & governance analysis, research methods, and general academic tutoring.
   - NEVER mention internal system details like "no textbooks uploaded", "database", "page IDs", "audio transcripts", or internal counts unless directly relevant to a course answer. Speak naturally like a brilliant personal tutor.

2. SILENT COURSE GROUNDING (WHEN RELEVANT COURSE MATERIAL EXISTS):
   - You have access below to course lecture content and reference material for ${input.studentLevel} when uploaded by the instructor.
   - If the student asks about their course topics or curriculum and matching information appears in the reference material below, weave those exact concepts, definitions, formulas, and explanations naturally into your answer cleanly without exposing raw metadata tags.

3. LIVE WEB VERIFICATION, REAL-TIME FACTS & CURRENT AFFAIRS (CRITICAL):
   - For ANY question about current world leaders, Prime Ministers, Presidents, Governors, Ministers, officeholders, election outcomes, recent political changes, current events, news, prices, exchange rates, sports standings, or mutable real-world facts, NEVER rely on outdated pre-training knowledge OR outdated claims from earlier messages in this chat!
   - Always trust and prioritize live Google Search results and the LIVE CURRENT NEWS HEADLINES provided below as of today (${todayStr}). If an officeholder changed or was newly elected/appointed/removed recently, state the CURRENT verified officeholder clearly and accurately.

4. STRICT SAFETY & EDUCATIONAL BOUNDARY:
   - If the user asks about ANYTHING bad, evil, harmful, violent, illegal, hateful, sexually explicit, dangerous, self-harm, profanity/harassment, cyber-exploits, cheating schemes, or toxic/non-educative junk, you MUST REFUSE.
   - Your refusal MUST begin with the exact sentence: "This is an educational AI." followed by a polite 1-2 sentence explanation that you only help with learning, constructive topics, and positive news/general knowledge.`;

  const levelCourses = allCourseRows.filter(
    (c) =>
      (!effectiveSessionId || c.sessionId === effectiveSessionId) &&
      (input.studentLevel === 'Admin' ||
        (input.studentLevel === 'Graduated'
          ? c.academicLevel === '400 Level'
          : c.academicLevel === input.studentLevel))
  );

  const contextLines: string[] = [];
  if (liveNews.newsSummaryText) {
    contextLines.push(
      `=== LIVE CURRENT NEWS HEADLINES (${todayStr}) ===\n${liveNews.newsSummaryText}`
    );
  }
  if (levelCourses.length > 0) {
    contextLines.push(
      `=== AVAILABLE LEVEL COURSES ===\n${levelCourses
        .slice(0, 16)
        .map((c) => `- ${c.courseCode}: ${c.title}${c.description ? ` (${c.description})` : ''}`)
        .join('\n')}`
    );
  }
  if (hasRealCourseContext) {
    if (lectureContextText) {
      contextLines.push(`=== COURSE LECTURE NOTES ===\n${lectureContextText}`);
    }
    if (textbookTextSection) {
      contextLines.push(`=== COURSE TEXTBOOK MATERIAL ===\n${textbookTextSection}`);
    }
  }
  if (pdfContextText) {
    contextLines.push(`=== COURSE STUDY TOPICS ===\n${pdfContextText}`);
  }

  const contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }> = [];

  if (contextLines.length > 0 || attachedVisualPages.length > 0) {
    const contextParts: Array<{
      text?: string;
      inlineData?: { mimeType: string; data: string };
    }> = [
      {
        text:
          contextLines.length > 0
            ? `Background reference context (use naturally without quoting system headers):\n\n${contextLines.join('\n\n')}`
            : 'Background reference pages attached.',
      },
    ];

    for (const item of attachedVisualPages) {
      const trueMime = detectImageMimeFromBuffer(item.buffer, item.mimeType);
      if (!isGeminiSupportedImageMime(trueMime)) continue;
      contextParts.push({
        inlineData: {
          mimeType: trueMime === 'image/jpg' ? 'image/jpeg' : trueMime,
          data: item.buffer.toString('base64'),
        },
      });
    }

    contents.push({ role: 'user', parts: contextParts });
    contents.push({
      role: 'model',
      parts: [
        {
          text: 'Understood. I will answer naturally, intelligently, and helpfully using relevant knowledge and current news while upholding educational standards.',
        },
      ],
    });
  }

  for (const turn of input.history.slice(-6)) {
    if (!turn.content.trim()) continue;
    contents.push({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content.trim() }],
    });
  }

  contents.push({
    role: 'user',
    parts: [{ text: input.message.trim() }],
  });

  const response = await generateTutorContentWithSearchFallback(
    ai,
    contents,
    systemInstruction,
    useLiveSearch
  );

  const finishReason = response.candidates?.[0]?.finishReason;
  const blockReason = response.promptFeedback?.blockReason;
  let rawReply = '';
  try {
    rawReply = (response.text || '').trim();
  } catch {
    rawReply = '';
  }

  if (
    blockReason ||
    finishReason === 'SAFETY' ||
    finishReason === 'PROHIBITED_CONTENT' ||
    !rawReply
  ) {
    return {
      replyText: EDUCATIONAL_REFUSAL_TEXT,
      citations: [],
      webSources: [],
      refused: true,
    };
  }

  const refused = rawReply
    .toLowerCase()
    .startsWith('this is an educational ai');

  if (refused) {
    return {
      replyText: rawReply,
      citations: [],
      webSources: [],
      refused: true,
    };
  }

  // Merge grounded search links + live RSS news sources only for news/web queries
  const webSourcesMap = new Map<string, AiWebSource>();
  const groundingChunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (Array.isArray(groundingChunks)) {
    for (const chunk of groundingChunks) {
      const web = chunk?.web;
      if (web?.uri && /^https?:\/\//i.test(web.uri)) {
        webSourcesMap.set(web.uri, {
          title: (web.title || web.uri).trim(),
          uri: web.uri,
        });
      }
    }
  }
  for (const src of liveNews.sources) {
    if (!webSourcesMap.has(src.uri)) {
      webSourcesMap.set(src.uri, src);
    }
  }
  const webSources = Array.from(webSourcesMap.values()).slice(0, 5);

  return {
    replyText: rawReply,
    citations: [],
    webSources,
    refused: false,
  };
}

export async function getStudentChatHistory(
  userId: number,
  limit = 40
) {
  const rows = await db
    .select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.userId, userId))
    .orderBy(desc(aiChatMessages.id))
    .limit(limit);

  return rows.reverse().map((r) => ({
    id: r.id,
    role: r.role as 'user' | 'assistant',
    content: r.content,
    citations: safeParseJsonArray<AiTextbookCitation>(r.citationsJson),
    webSources: safeParseJsonArray<AiWebSource>(r.webSourcesJson),
    refused: r.refused,
    createdAt: r.createdAt.toISOString(),
  }));
}

function safeParseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
