import { Type } from '@google/genai';
import { extractText, getDocumentProxy } from 'unpdf';
import type { CbtOptionLetter } from '../types.ts';

export interface ParsedCbtQuestion {
  questionNumber: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
  correctOption: CbtOptionLetter;
}

export interface ParsedCbtResult {
  questions: ParsedCbtQuestion[];
  unmatchedQuestionNumbers: number[];
  parserUsed: 'deterministic' | 'gemini';
  rawQuestionCount: number;
  rawAnswerCount: number;
}

const VALID_LETTERS = new Set<CbtOptionLetter>(['A', 'B', 'C', 'D', 'E']);

function normalizeText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export async function extractPdfPlainText(buffer: Buffer): Promise<string> {
  const uint8 = new Uint8Array(buffer);
  const pdf = await getDocumentProxy(uint8);
  const result = await extractText(pdf, { mergePages: false });
  const raw = Array.isArray(result.text)
    ? result.text.join('\n')
    : String(result.text || '');
  return normalizeText(raw);
}

interface RawQuestionBlock {
  questionNumber: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
  inlineAnswer: CbtOptionLetter | null;
}

function splitOptionsFromBlock(body: string): {
  questionText: string;
  options: Partial<Record<CbtOptionLetter, string>>;
  inlineAnswer: CbtOptionLetter | null;
} {
  let cleanBody = body.trim();
  let inlineAnswer: CbtOptionLetter | null = null;
  let inlineAnswerRawText: string | null = null;

  // Detect optional inline Answer marker at end of block (with optional Explanation line after it)
  // Examples:
  //   "Answer: B"
  //   "Ans. (B)"
  //   "Correct Answer: Option C"
  //   "Answer: B - Active note-taking\nExplanation: ..."
  //   "Answer: Active note-taking"
  const inlineAnsRegex =
    /(?:^|\n|[ \t]{2,})(?:\[|\()?(?:Correct\s+Answer|Correct\s+Option|Answer\s+Key|Answer|Ans\.?|Key)\s*(?:is|[:\-=.\u2192>])?\s*(?:\[|\()?(?:Option\s+)?([A-Ea-e])(?:\]|\))?(?:[.)\-:\s].*)?(?:\n(?:Explanation|Reason|Note)\s*[:\-].*)?$/is;
  const inlineAnsMatch = cleanBody.match(inlineAnsRegex);
  if (inlineAnsMatch) {
    const letter = inlineAnsMatch[1].toUpperCase() as CbtOptionLetter;
    if (VALID_LETTERS.has(letter)) {
      inlineAnswer = letter;
    }
    cleanBody = cleanBody.slice(0, inlineAnsMatch.index).trim();
  } else {
    // Also check full-text inline answer like "Answer: Active note-taking"
    const textAnsMatch = cleanBody.match(
      /(?:^|\n)(?:Correct\s+Answer|Correct\s+Option|Answer|Ans\.?)\s*[:\-=]\s*(.+?)(?:\n(?:Explanation|Reason|Note)\s*[:\-].*)?$/is
    );
    if (textAnsMatch && textAnsMatch[1].trim().length > 1) {
      inlineAnswerRawText = textAnsMatch[1].trim();
      cleanBody = cleanBody.slice(0, textAnsMatch.index).trim();
    }
  }

  // Match option labels: "A. ", "A) ", "(A) ", "[A] ", "a. ", "a) ", or "*A. "
  const optionRegex =
    /(?:^|\n|[ \t]{2,})(\*?)(?:\(([A-Ea-e])\)|\[([A-Ea-e])\]|([A-Ea-e])[.)\]:])\s+/g;

  const markers: Array<{
    letter: CbtOptionLetter;
    start: number;
    contentStart: number;
    leadingStar: boolean;
  }> = [];
  let m: RegExpExecArray | null;
  while ((m = optionRegex.exec(cleanBody)) !== null) {
    const rawLetter = (m[2] || m[3] || m[4] || '').toUpperCase() as CbtOptionLetter;
    if (!VALID_LETTERS.has(rawLetter)) continue;
    const expectedOrder = ['A', 'B', 'C', 'D', 'E'];
    const prevLetter = markers.length > 0 ? markers[markers.length - 1].letter : null;
    if (markers.length === 0 && rawLetter !== 'A') continue;
    if (
      prevLetter &&
      expectedOrder.indexOf(rawLetter) <= expectedOrder.indexOf(prevLetter)
    ) {
      continue;
    }
    markers.push({
      letter: rawLetter,
      start: m.index,
      contentStart: m.index + m[0].length,
      leadingStar: m[1] === '*',
    });
  }

  if (markers.length < 2) {
    return { questionText: cleanBody, options: {}, inlineAnswer };
  }

  const questionText = cleanBody
    .slice(0, markers[0].start)
    .replace(/\s*\n+\s*/g, ' ')
    .trim();

  const options: Partial<Record<CbtOptionLetter, string>> = {};
  for (let i = 0; i < markers.length; i++) {
    const cur = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].start : cleanBody.length;
    let val = cleanBody
      .slice(cur.contentStart, nextStart)
      .replace(/\s*\n+\s*/g, ' ')
      .trim();

    // Detect marked correct option indicators like "*B. text", "B. text *", "B. text (Correct)", "[Correct]"
    const markedMatch = val.match(/\s*(?:\*+|\((?:correct|ans(?:wer)?)\)|\[(?:correct|ans(?:wer)?)\])\s*$/i);
    if (cur.leadingStar || markedMatch) {
      if (!inlineAnswer) {
        inlineAnswer = cur.letter;
      }
      if (markedMatch) {
        val = val.slice(0, markedMatch.index).trim();
      }
    }

    options[cur.letter] = val;
  }

  if (!inlineAnswer && inlineAnswerRawText) {
    const normAns = inlineAnswerRawText
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (normAns) {
      for (const letter of ['A', 'B', 'C', 'D', 'E'] as const) {
        const optText = options[letter];
        if (!optText) continue;
        const normOpt = optText
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
        if (
          normOpt &&
          (normOpt === normAns ||
            normOpt.includes(normAns) ||
            normAns.includes(normOpt))
        ) {
          inlineAnswer = letter;
          break;
        }
      }
    }
  }

  return { questionText, options, inlineAnswer };
}

function splitCombinedQuestionsAndAnswersSection(rawText: string): {
  questionsPart: string;
  answersPart: string;
} {
  const text = normalizeText(rawText);
  if (!text) return { questionsPart: '', answersPart: '' };

  const lines = text.split('\n');
  const explicitHeaderRegex =
    /^(?:answers?|answer\s*key|answers?\s*section|correct\s*answers?|marking\s*(?:scheme|guide)|key\s*to\s*(?:the\s*)?questions?|solutions?)\s*[:\-—.]*$/i;
  const answerPairLineRegex =
    /^(?:Question\s+|Q\.?\s*|Ans(?:wer)?\s*)?(\d{1,3})\s*[.):\-=>]\s*(?:Option\s+)?\(?([A-Ea-e])\)?(?:\s*[.)\-].*)?$/i;

  // Look for an explicit Answer Key heading after questions have appeared
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (i > 4 && explicitHeaderRegex.test(trimmed)) {
      const remainder = lines.slice(i + 1).join('\n').trim();
      // Confirm remainder actually contains answer-like tokens before splitting
      if (parseAnswersFromText(remainder).size >= 1) {
        return {
          questionsPart: lines.slice(0, i).join('\n').trim(),
          answersPart: remainder,
        };
      }
    }
  }

  // Fallback: detect a dense trailing answer-key block (e.g. "1. B\n2. A\n3. C..." at end without heading)
  let consecutiveShortAnswerLines = 0;
  let blockStartIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    // Check single-line or multi-column answer pairs like "1. B  2. A  3. C"
    const tokens = trimmed.match(
      /(?:^|\s)(?:Q\.?\s*)?\d{1,3}\s*[.):\-=>]\s*\(?[A-Ea-e]\)?(?=$|\s|[,;])/gi
    );
    if (
      answerPairLineRegex.test(trimmed) ||
      (tokens && tokens.length >= 2 && trimmed.length <= 160)
    ) {
      consecutiveShortAnswerLines++;
      blockStartIdx = i;
    } else {
      break;
    }
  }

  if (consecutiveShortAnswerLines >= 2 && blockStartIdx > 5) {
    return {
      questionsPart: lines.slice(0, blockStartIdx).join('\n').trim(),
      answersPart: lines.slice(blockStartIdx).join('\n').trim(),
    };
  }

  return { questionsPart: text, answersPart: '' };
}

export function parseQuestionsFromText(rawText: string): RawQuestionBlock[] {
  const text = normalizeText(rawText);
  if (!text) return [];

  // Pre-insert newlines if PDF extracted all lines into single space-separated stream before numbered items like " 1. " ... " 2. "
  const prepared = text.replace(
    /([.?)"'])\s+(?=(?:Question\s+|Q\.?\s*)?\d{1,3}\s*[.):]\s+[A-Za-z"'(])/g,
    '$1\n'
  );

  const lines = prepared.split('\n');
  const blocks: Array<{ num: number; lines: string[] }> = [];
  const qHeaderRegex = /^(?:Question\s+|Q\.?\s*)?(\d{1,3})\s*[.):\-]\s*(.+)$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip obvious page header/footer lines like "Page 1 of 5"
    if (/^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line)) continue;

    const match = line.match(qHeaderRegex);
    if (match) {
      const num = Number(match[1]);
      const rest = match[2].trim();
      const prevNum = blocks.length > 0 ? blocks[blocks.length - 1].num : 0;
      // Avoid splitting numbered sub-lists inside a question unless it continues the question sequence
      const looksSequential =
        blocks.length === 0
          ? num >= 1 && num <= 5
          : num > prevNum && num <= prevNum + 5;
      const hasExplicitQPrefix = /^(?:Question|Q\.?)\s*\d+/i.test(line);

      if (num >= 1 && (looksSequential || hasExplicitQPrefix) && rest.length > 0) {
        blocks.push({ num, lines: [rest] });
        continue;
      }
    }

    if (blocks.length > 0) {
      blocks[blocks.length - 1].lines.push(line);
    }
  }

  const parsed: RawQuestionBlock[] = [];
  for (const b of blocks) {
    const { questionText, options, inlineAnswer } = splitOptionsFromBlock(
      b.lines.join('\n')
    );
    if (!questionText || !options.A || !options.B) continue;
    parsed.push({
      questionNumber: b.num,
      questionText,
      optionA: options.A,
      optionB: options.B,
      optionC: options.C || '',
      optionD: options.D || '',
      optionE: options.E || null,
      inlineAnswer,
    });
  }

  return parsed;
}

interface ParsedAnswerEntry {
  letter: CbtOptionLetter | null;
  rawText: string;
}

export function parseAnswersFromText(
  rawText: string
): Map<number, ParsedAnswerEntry> {
  const text = normalizeText(rawText);
  const map = new Map<number, ParsedAnswerEntry>();
  if (!text) return map;

  // Handle single-line or multi-column answer keys: e.g. "1. B   2. A   3. D" or "Q1: C"
  const multiTokenRegex =
    /(?:^|[\n\s,;])(?:Question\s+|Q\.?\s*|Ans(?:wer)?\s*)?(\d{1,3})\s*(?:[.):\-=>]|\s)\s*(?:Option\s*)?\(?([A-Ea-e])\)?(?=$|[\s.,;)\]-])/gi;

  let m: RegExpExecArray | null;
  while ((m = multiTokenRegex.exec(text)) !== null) {
    const qNum = Number(m[1]);
    const letter = m[2].toUpperCase() as CbtOptionLetter;
    if (qNum >= 1 && qNum <= 500 && VALID_LETTERS.has(letter)) {
      if (!map.has(qNum)) {
        map.set(qNum, { letter, rawText: letter });
      }
    }
  }

  // Also parse line-by-line for full-text answer keys (e.g. "1. Aristotle" or "1. B - Aristotle")
  const lines = text.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const lineMatch = line.match(
      /^(?:Question\s+|Q\.?\s*)?(\d{1,3})\s*[.):\-=>]\s*(.+)$/i
    );
    if (!lineMatch) continue;
    const qNum = Number(lineMatch[1]);
    const val = lineMatch[2].trim();
    if (qNum < 1 || qNum > 500 || !val) continue;

    const letterMatch = val.match(
      /^(?:Option\s+|Answer\s*[:\-]?\s*)?\(?([A-Ea-e])\)?(?:[.):\-\s]|$)/i
    );
    if (letterMatch && VALID_LETTERS.has(letterMatch[1].toUpperCase() as CbtOptionLetter)) {
      map.set(qNum, {
        letter: letterMatch[1].toUpperCase() as CbtOptionLetter,
        rawText: val,
      });
    } else if (!map.has(qNum)) {
      map.set(qNum, { letter: null, rawText: val });
    }
  }

  return map;
}

function matchAnswerToQuestion(
  q: RawQuestionBlock,
  answersMap: Map<number, ParsedAnswerEntry>
): CbtOptionLetter | null {
  const entry = answersMap.get(q.questionNumber);
  if (entry) {
    if (entry.letter && VALID_LETTERS.has(entry.letter)) {
      if (entry.letter === 'C' && !q.optionC) return null;
      if (entry.letter === 'D' && !q.optionD) return null;
      if (entry.letter === 'E' && !q.optionE) return null;
      return entry.letter;
    }
    const normAns = entry.rawText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const candidates: Array<[CbtOptionLetter, string | null]> = [
      ['A', q.optionA],
      ['B', q.optionB],
      ['C', q.optionC],
      ['D', q.optionD],
      ['E', q.optionE],
    ];
    for (const [letter, optText] of candidates) {
      if (!optText) continue;
      const normOpt = optText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (normOpt === normAns || normOpt.includes(normAns) || normAns.includes(normOpt)) {
        return letter;
      }
    }
  }
  return q.inlineAnswer;
}

async function parseWithGeminiFallback(
  questionsText: string,
  answersText: string
): Promise<ParsedCbtQuestion[]> {
  const { getGeminiClient, GEMINI_TUTOR_MODEL, isGeminiConfigured } = await import('./gemini-client.ts');
  if (!isGeminiConfigured()) return [];

  const ai = getGeminiClient();
  const promptText = answersText.trim()
    ? `Extract all multiple-choice CBT exam questions from the Questions PDF text and match each question number with its correct answer letter (A, B, C, D, or E) from the Answers PDF text.\n\n=== QUESTIONS PDF ===\n${questionsText.slice(0, 60000)}\n\n=== ANSWERS PDF ===\n${answersText.slice(0, 20000)}`
    : `Extract all multiple-choice CBT exam questions AND their correct answer letters (A, B, C, D, or E) from this single combined Questions & Answers PDF text. Answers may appear inline below each question (e.g. "Answer: B"), marked on the correct option, or in an answer key section at the end of the document.\n\n=== COMBINED QUESTIONS & ANSWERS PDF ===\n${questionsText.slice(0, 80000)}`;

  const response = await ai.models.generateContent({
    model: GEMINI_TUTOR_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: promptText,
          },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            questionNumber: { type: Type.INTEGER },
            questionText: { type: Type.STRING },
            optionA: { type: Type.STRING },
            optionB: { type: Type.STRING },
            optionC: { type: Type.STRING },
            optionD: { type: Type.STRING },
            optionE: { type: Type.STRING },
            correctOption: { type: Type.STRING },
          },
          required: [
            'questionNumber',
            'questionText',
            'optionA',
            'optionB',
            'optionC',
            'optionD',
            'correctOption',
          ],
        },
      },
    },
  });

  const text = response.text;
  if (!text) return [];
  const items = JSON.parse(text) as Array<Record<string, unknown>>;
  if (!Array.isArray(items)) return [];

  const out: ParsedCbtQuestion[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const correct = String(it.correctOption || '').trim().toUpperCase() as CbtOptionLetter;
    if (!VALID_LETTERS.has(correct)) continue;
    const qText = String(it.questionText || '').trim();
    const a = String(it.optionA || '').trim();
    const b = String(it.optionB || '').trim();
    if (!qText || !a || !b) continue;
    out.push({
      questionNumber: Number(it.questionNumber) || i + 1,
      questionText: qText,
      optionA: a,
      optionB: b,
      optionC: String(it.optionC || '').trim(),
      optionD: String(it.optionD || '').trim(),
      optionE: it.optionE ? String(it.optionE).trim() : null,
      correctOption: correct,
    });
  }
  return out;
}

export async function parseCbtExamPdfs(
  questionsPdfBuffer: Buffer,
  answersPdfBuffer?: Buffer | null
): Promise<ParsedCbtResult> {
  const fullQuestionsPdfText = await extractPdfPlainText(questionsPdfBuffer);
  const separateAnswersText = answersPdfBuffer
    ? await extractPdfPlainText(answersPdfBuffer)
    : '';

  const splitSingle = separateAnswersText
    ? { questionsPart: fullQuestionsPdfText, answersPart: separateAnswersText }
    : splitCombinedQuestionsAndAnswersSection(fullQuestionsPdfText);

  const rawQuestions = parseQuestionsFromText(splitSingle.questionsPart);
  const answersMap = parseAnswersFromText(splitSingle.answersPart);

  const matched: ParsedCbtQuestion[] = [];
  const unmatchedQuestionNumbers: number[] = [];

  let inlineAnswerCount = 0;
  for (const q of rawQuestions) {
    if (q.inlineAnswer) inlineAnswerCount++;
    const correct = matchAnswerToQuestion(q, answersMap);
    if (!correct) {
      unmatchedQuestionNumbers.push(q.questionNumber);
      continue;
    }
    matched.push({
      questionNumber: q.questionNumber,
      questionText: q.questionText,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      optionE: q.optionE,
      correctOption: correct,
    });
  }

  if (matched.length === 0 && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const geminiQuestions = await parseWithGeminiFallback(
        splitSingle.questionsPart || fullQuestionsPdfText,
        splitSingle.answersPart
      );
      if (geminiQuestions.length > 0) {
        return {
          questions: geminiQuestions,
          unmatchedQuestionNumbers: [],
          parserUsed: 'gemini',
          rawQuestionCount: geminiQuestions.length,
          rawAnswerCount: geminiQuestions.length,
        };
      }
    } catch (err) {
      console.warn('Gemini CBT PDF fallback failed:', err);
    }
  }

  return {
    questions: matched,
    unmatchedQuestionNumbers,
    parserUsed: 'deterministic',
    rawQuestionCount: rawQuestions.length,
    rawAnswerCount: Math.max(answersMap.size, inlineAnswerCount),
  };
}

function escapePdfString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

export function buildSimplePdfFromLines(
  title: string,
  lines: string[]
): Buffer {
  const streamLines: string[] = [
    'BT',
    '/F1 14 Tf',
    '48 750 Td',
    `(${escapePdfString(title)}) Tj`,
    '0 -22 Td',
    '/F1 10 Tf',
  ];
  for (const line of lines) {
    streamLines.push(`(${escapePdfString(line)}) Tj`);
    streamLines.push('0 -14 Td');
  }
  streamLines.push('ET');
  const streamContent = streamLines.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
