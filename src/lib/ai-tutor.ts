import { ThinkingLevel } from '@google/genai';
import type { AiTextbookCitation, AiWebSource } from '../types.ts';
import {
  GEMINI_FAST_CHAT_MODEL,
  GEMINI_TUTOR_MODEL,
  generateContentWithRetry,
  getGeminiClient,
  isGeminiConfigured,
} from './gemini-client.ts';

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

function detectImageMimeFromBuffer(buffer: Buffer, fallbackMime?: string): string {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return 'image/gif';
  }
  const normalized = (fallbackMime || 'image/jpeg').trim().toLowerCase();
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(normalized)) {
    return normalized;
  }
  return 'image/jpeg';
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
  const timeout = setTimeout(() => controller.abort(), 1400);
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
                mimeType: trueMime,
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

export interface StatelessAiTutorInput {
  message: string;
  studentName: string;
  studentLevel: string;
  scopeSemester?: number;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  coursesSummary: string;
  lectureExcerpts: Array<{
    id: number;
    courseCode: string;
    topicTitle: string;
    academicLevel: string;
    text: string;
  }>;
  textbookExcerpts: Array<{
    id: number;
    bookTitle: string;
    courseCode: string;
    pageLabel: string;
    academicLevel: string;
    text: string;
  }>;
}

export interface StatelessAiTutorResult {
  content: string;
  citations: AiTextbookCitation[];
  webSources: AiWebSource[];
  refused: boolean;
}

let searchGroundingCooldownUntil = 0;

async function generateTutorContentWithSearchFallback(
  ai: ReturnType<typeof getGeminiClient>,
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string }>;
  }>,
  systemInstruction: string,
  useGoogleSearch: boolean
) {
  const now = Date.now();
  if (useGoogleSearch && now >= searchGroundingCooldownUntil) {
    try {
      return await generateContentWithRetry(ai, {
        model: GEMINI_FAST_CHAT_MODEL,
        contents,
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
      contents,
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
        contents,
        config: {
          systemInstruction,
        },
      });
    }
    throw err;
  }
}

export async function generateAiTutorReplyStateless(
  input: StatelessAiTutorInput
): Promise<StatelessAiTutorResult> {
  const ai = getGeminiClient();

  const wantsNews = isNewsOrCurrentAffairsQuery(input.message);
  const explicitWebQuery = needsLiveWebVerification(input.message);

  const liveNews =
    wantsNews || explicitWebQuery
      ? await fetchLiveNewsContext(input.message)
      : { newsSummaryText: '', sources: [] as AiWebSource[] };

  const queryContext = [
    input.message,
    ...input.history
      .filter((h) => h.role === 'user')
      .slice(-2)
      .map((h) => h.content),
  ].join(' ');
  const terms = extractSearchTerms(queryContext);

  const scoredPages = (input.textbookExcerpts || []).map((row) => {
    let score = 0;
    const haystack = `${row.bookTitle} ${row.courseCode} ${row.pageLabel} ${row.text}`.toLowerCase();
    for (const term of terms) {
      if (haystack.includes(term)) score += 2;
    }
    if (row.academicLevel === input.studentLevel || row.academicLevel === 'All Levels') {
      score += 1;
    }
    return { row, score };
  });
  scoredPages.sort((a, b) => b.score - a.score);
  const topPages = scoredPages.slice(0, 6).map((s) => s.row);

  const scoredLectures = (input.lectureExcerpts || []).map((lec) => {
    let score = 0;
    const haystack = `${lec.courseCode} ${lec.topicTitle} ${lec.text}`.toLowerCase();
    for (const term of terms) {
      if (haystack.includes(term)) score += 2;
    }
    if (lec.academicLevel === input.studentLevel) score += 1;
    return { row: lec, score };
  });
  scoredLectures.sort((a, b) => b.score - a.score);
  const topLectures = scoredLectures.slice(0, 5).map((s) => s.row);

  const todayStr = new Date().toLocaleDateString('en-NG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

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

  const contextLines: string[] = [];
  if (liveNews.newsSummaryText) {
    contextLines.push(
      `=== LIVE CURRENT NEWS HEADLINES (${todayStr}) ===\n${liveNews.newsSummaryText}`
    );
  }
  if (input.coursesSummary?.trim()) {
    contextLines.push(`=== AVAILABLE LEVEL COURSES ===\n${input.coursesSummary.trim()}`);
  }
  if (topLectures.length > 0) {
    contextLines.push(
      `=== COURSE LECTURE NOTES ===\n${topLectures
        .map((l) => `${l.courseCode} — ${l.topicTitle}:\n${l.text.slice(0, 1200)}`)
        .join('\n\n---\n\n')}`
    );
  }
  if (topPages.length > 0) {
    contextLines.push(
      `=== COURSE TEXTBOOK MATERIAL ===\n${topPages
        .map((b) => `${b.bookTitle} (${b.courseCode}, ${b.pageLabel}):\n${b.text.slice(0, 1200)}`)
        .join('\n\n---\n\n')}`
    );
  }

  const contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string }>;
  }> = [];

  if (contextLines.length > 0) {
    contents.push({
      role: 'user',
      parts: [
        {
          text: `Background reference context (use naturally without quoting system headers):\n\n${contextLines.join('\n\n')}`,
        },
      ],
    });
    contents.push({
      role: 'model',
      parts: [
        {
          text: 'Understood. I will answer naturally, intelligently, and helpfully using relevant knowledge and current news while upholding educational standards.',
        },
      ],
    });
  }

  for (const turn of (input.history || []).slice(-6)) {
    if (!turn.content?.trim()) continue;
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
      content: EDUCATIONAL_REFUSAL_TEXT,
      citations: [],
      webSources: [],
      refused: true,
    };
  }

  const refused = rawReply.toLowerCase().startsWith('this is an educational ai');
  if (refused) {
    return {
      content: rawReply,
      citations: [],
      webSources: [],
      refused: true,
    };
  }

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

  return {
    content: rawReply,
    citations: [],
    webSources: Array.from(webSourcesMap.values()).slice(0, 5),
    refused: false,
  };
}
