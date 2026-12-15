import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from '@google/genai';

export const GEMINI_TUTOR_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FAST_CHAT_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('AI service is not configured yet.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientOrRateLimitError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 429 ||
    status === 503 ||
    status === 500 ||
    /UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|try again later|rate limit/i.test(
      msg
    )
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'> & { model?: string }
): Promise<GenerateContentResponse> {
  const primaryModel = params.model || GEMINI_TUTOR_MODEL;
  const secondaryModel =
    primaryModel === GEMINI_FALLBACK_MODEL
      ? GEMINI_TUTOR_MODEL
      : GEMINI_FALLBACK_MODEL;
  const candidateModels = Array.from(new Set([primaryModel, secondaryModel]));

  let lastError: unknown;
  for (let i = 0; i < candidateModels.length; i++) {
    const model = candidateModels[i];
    const maxAttempts = i === 0 ? 3 : 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await ai.models.generateContent({
          ...params,
          model,
        });
      } catch (err) {
        lastError = err;
        const status = (err as { status?: number })?.status;
        const msg = err instanceof Error ? err.message : String(err);

        // If fallback model rejects thinkingConfig with 400, retry once without thinkingConfig
        if (
          status === 400 &&
          params.config &&
          'thinkingConfig' in params.config &&
          /thinking/i.test(msg)
        ) {
          const { thinkingConfig: _omit, ...restConfig } = params.config;
          try {
            return await ai.models.generateContent({
              ...params,
              config: restConfig,
              model,
            });
          } catch (innerErr) {
            lastError = innerErr;
            if (!isTransientOrRateLimitError(innerErr)) {
              throw innerErr;
            }
          }
        } else if (!isTransientOrRateLimitError(err)) {
          throw err;
        }

        if (attempt + 1 < maxAttempts) {
          const jitter = Math.floor(Math.random() * 250);
          await sleep(600 * Math.pow(2, attempt) + jitter);
        }
      }
    }
    if (i + 1 < candidateModels.length) {
      await sleep(200);
    }
  }

  console.error(
    'All Gemini attempts and fallbacks failed:',
    lastError instanceof Error ? lastError.message.slice(0, 180) : String(lastError)
  );
  throw lastError instanceof Error
    ? lastError
    : new Error('AI service request failed.');
}
