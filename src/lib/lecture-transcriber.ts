import fs from 'fs';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { lectures } from '../db/schema.ts';
import {
  GEMINI_TUTOR_MODEL,
  generateContentWithRetry,
  getGeminiClient,
  isGeminiConfigured,
} from './gemini-client.ts';
import { readMediaBufferFromDb, resolveAudioPath } from './media-storage.ts';

const INLINE_AUDIO_LIMIT_BYTES = 14 * 1024 * 1024;
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

function normalizeAudioMimeType(rawMime?: string | null, fileName?: string | null): string {
  const mime = (rawMime || '').trim().toLowerCase().split(';')[0];
  if (mime === 'audio/x-wav' || mime === 'audio/wave') return 'audio/wav';
  if (mime === 'audio/x-m4a' || mime === 'audio/m4a') return 'audio/mp4';
  if (mime === 'audio/mp3') return 'audio/mpeg';
  if (
    mime === 'audio/mpeg' ||
    mime === 'audio/wav' ||
    mime === 'audio/mp4' ||
    mime === 'audio/aac' ||
    mime === 'audio/ogg' ||
    mime === 'audio/webm' ||
    mime === 'audio/flac'
  ) {
    return mime;
  }
  const lowerName = (fileName || '').toLowerCase();
  if (lowerName.endsWith('.wav')) return 'audio/wav';
  if (lowerName.endsWith('.m4a')) return 'audio/mp4';
  if (lowerName.endsWith('.ogg')) return 'audio/ogg';
  if (lowerName.endsWith('.aac')) return 'audio/aac';
  if (lowerName.endsWith('.webm')) return 'audio/webm';
  if (lowerName.endsWith('.flac')) return 'audio/flac';
  return 'audio/mpeg';
}

export async function loadLectureAudioBytes(
  fileName: string | null | undefined,
  fallbackMime?: string | null
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  if (!fileName || fileName.startsWith('seed_')) return null;

  const fromDb = await readMediaBufferFromDb(fileName);
  if (fromDb && fromDb.buffer.length > 0) {
    return {
      buffer: fromDb.buffer,
      mimeType: normalizeAudioMimeType(fromDb.mimeType || fallbackMime, fileName),
    };
  }

  const diskPath = resolveAudioPath(fileName);
  if (fs.existsSync(diskPath)) {
    const buffer = fs.readFileSync(diskPath);
    if (buffer.length > 0) {
      return {
        buffer,
        mimeType: normalizeAudioMimeType(fallbackMime, fileName),
      };
    }
  }

  return null;
}

export async function transcribeLectureAudio(
  buffer: Buffer,
  rawMimeType: string,
  meta: {
    courseCode: string;
    topicTitle: string;
    fileName?: string | null;
  }
): Promise<string> {
  if (!isGeminiConfigured() || buffer.length === 0) return '';

  const ai = getGeminiClient();
  const mimeType = normalizeAudioMimeType(rawMimeType, meta.fileName);

  let uploadedFileName: string | null = null;
  let audioPart:
    | { inlineData: { mimeType: string; data: string } }
    | { fileData: { fileUri: string; mimeType: string } };

  try {
    if (buffer.length <= INLINE_AUDIO_LIMIT_BYTES) {
      audioPart = {
        inlineData: {
          mimeType,
          data: buffer.toString('base64'),
        },
      };
    } else {
      const uploaded = await ai.files.upload({
        file: new Blob([new Uint8Array(buffer)], { type: mimeType }),
        config: { mimeType },
      });
      if (!uploaded.uri) {
        throw new Error('Failed to upload large audio file to AI service.');
      }
      uploadedFileName = uploaded.name || null;
      audioPart = {
        fileData: {
          fileUri: uploaded.uri,
          mimeType: uploaded.mimeType || mimeType,
        },
      };
    }

    // 1. Primary transcription pass with dedicated audio transcription model
    let transcript = '';
    try {
      const transcribeResp = await ai.models.generateContent({
        model: TRANSCRIBE_MODEL,
        contents: {
          parts: [
            audioPart,
            {
              text: `Transcribe all spoken content in this university lecture (${meta.courseCode}: ${meta.topicTitle}).`,
            },
          ],
        },
      });
      transcript = (transcribeResp.text || '').trim();
    } catch (err) {
      console.warn('Primary audio transcription fallback triggered:', err);
    }

    // 2. Fallback / rich listening pass with gemini-4-hydrogen if primary returned empty
    if (!transcript) {
      const fallbackResp = await generateContentWithRetry(ai, {
        model: GEMINI_TUTOR_MODEL,
        contents: {
          parts: [
            audioPart,
            {
              text:
                `You are listening to an uploaded university audio lecture (${meta.courseCode}: ${meta.topicTitle}).\n` +
                `Transcribe ALL spoken words, definitions, formulas, dates, names, and examples taught in this lecture accurately as clean prose. ` +
                `If the audio is purely silent or contains only a tone with no speech, reply with the exact string: NO_SPEECH`,
            },
          ],
        },
      });
      const raw = (fallbackResp.text || '').trim();
      if (raw && !/^NO_SPEECH\b/i.test(raw)) {
        transcript = raw;
      }
    }

    return transcript.slice(0, 35000);
  } catch (err) {
    console.warn('Lecture audio transcription warning:', err);
    return '';
  } finally {
    if (uploadedFileName) {
      await ai.files.delete({ name: uploadedFileName }).catch(() => {});
    }
  }
}

export async function ensureLectureTranscribed(lectureRow: {
  id: number;
  courseCode: string;
  topicTitle: string;
  audioFileName: string | null;
  audioMimeType: string;
  transcriptText: string;
}): Promise<string> {
  if (lectureRow.transcriptText.trim()) {
    return lectureRow.transcriptText.trim();
  }
  if (!lectureRow.audioFileName || lectureRow.audioFileName.startsWith('seed_')) {
    return '';
  }
  if (!isGeminiConfigured()) {
    return '';
  }

  const loaded = await loadLectureAudioBytes(
    lectureRow.audioFileName,
    lectureRow.audioMimeType
  );
  if (!loaded) return '';

  const transcribed = await transcribeLectureAudio(loaded.buffer, loaded.mimeType, {
    courseCode: lectureRow.courseCode,
    topicTitle: lectureRow.topicTitle,
    fileName: lectureRow.audioFileName,
  });

  if (transcribed) {
    await db
      .update(lectures)
      .set({ transcriptText: transcribed })
      .where(eq(lectures.id, lectureRow.id));
  }

  return transcribed;
}
