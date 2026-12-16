import {
  GEMINI_TUTOR_MODEL,
  generateContentWithRetry,
  getGeminiClient,
  isGeminiConfigured,
} from './gemini-client.ts';

const INLINE_AUDIO_LIMIT_BYTES = 14 * 1024 * 1024;
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

function normalizeAudioMimeType(
  rawMime?: string | null,
  fileName?: string | null
): string {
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

export async function transcribeAudioBufferToText(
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

    return transcript.slice(0, 39000);
  } catch (err) {
    console.warn('Lecture audio transcription warning:', err);
    return '';
  } finally {
    if (uploadedFileName) {
      await ai.files.delete({ name: uploadedFileName }).catch(() => {});
    }
  }
}
