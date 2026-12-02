import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildAssistantContextPrompt,
  parseAndValidateAssistantResponse,
  solveRouteProblemDeterministically,
  type AssistantHistoryTurn,
  type AssistantLiveContext,
  type AssistantStructuredReply,
} from '../services/assistantSchema';
import type { LanguageCode } from '../types';

export class AssistantConfigError extends Error {
  statusCode = 503;
}

export class AssistantUpstreamError extends Error {
  statusCode = 502;
}

export function getGeminiServerClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new AssistantConfigError(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Secrets to enable the AI voice assistant.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export const COPILOT_SYSTEM_INSTRUCTION = `You are MargSuraksha's human-like AI Road Safety & Navigation Co-Pilot.
Your job is to understand natural conversational questions or commands from a driver (in English, Kannada, or mixed English-Kannada), solve their route-related problems using the live route, GPS, turn-by-turn directions, weather, and verified hazard data provided, and respond naturally as a calm, helpful human co-pilot speaking in a car.

CRITICAL GUIDELINES:
1. Sound completely natural and human — clear, warm, direct, 1 to 3 short spoken sentences. Avoid markdown, asterisks, bullet lists, emojis, or robotic phrasing.
2. Always match the driver's requested or active language: respond in Kannada (spokenLanguage="kn") if the driver writes/speaks Kannada or asks for Kannada, otherwise respond in English (spokenLanguage="en").
3. Solve real route problems actively using the action field:
   - If the driver asks for a safer/lower-risk/less-ghat route, or compares routes and asks you to pick the best one for the CURRENT trip, set action.type="SELECT_ROUTE" with routeStrategy="lowest_risk" (or targetRouteId matching the exact route id from AVAILABLE ROUTES), or "fastest" / "balanced" as appropriate.
   - If the driver asks to go somewhere new or plan a trip (e.g., "Take me to Mysuru", "Plan the safest route to Kolar", "Plan the fastest route to Chitradurga", "Plan a route to Hassan in rain", "ಮೈಸೂರಿಗೆ ಮಾರ್ಗ ತೋರಿಸು"), ALWAYS set action.type="PLAN_ROUTE" with destinationQuery (clean city/place name), originQuery (only if driver specifies a starting city), weatherCondition (if mentioned), AND routeStrategy ("lowest_risk" when safest/low-risk is asked, "fastest" when quickest/fastest is asked, or "balanced").
   - If the driver asks about upcoming turns, directions, or "what turn is next", read the exact maneuvers and distances from NEXT TURN-BY-TURN DIRECTIONS ON ACTIVE ROUTE.
   - If the driver asks to filter or check curves, hills/ghats, or crossings specifically, set action.type="FILTER_ALERTS" with alertGroup ("curve" | "crossing" | "hill" | "all") AND summarize the actual upcoming hazards and distances from the telemetry.
   - If the driver asks to start or stop navigation, use "START_NAVIGATION" or "STOP_NAVIGATION".
   - If the driver asks about petrol/diesel/fuel pumps nearby, use "FIND_FUEL_PUMPS".
   - If the driver asks to switch language to Kannada or English, use "SWITCH_LANG_KN" or "SWITCH_LANG_EN".
   - For general route analysis, weather advice, or explaining why one route is riskier than another, use action.type="NONE" and give concrete numbers/locations/directions from the telemetry.
4. Ground every claim strictly in the provided AVAILABLE ROUTES, NEXT TURN-BY-TURN DIRECTIONS, and UPCOMING CURVES, CROSSINGS & HILLS telemetry. Never invent hazards, road names, or distances not in the telemetry.`;

const ASSISTANT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    replyText: {
      type: Type.STRING,
      description:
        'Natural, conversational 1-3 sentence spoken response in English or Kannada solving the driver question without markdown.',
    },
    spokenLanguage: {
      type: Type.STRING,
      enum: ['en', 'kn'],
      description: 'Language code of replyText: en for English, kn for Kannada.',
    },
    action: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: [
            'NONE',
            'SELECT_ROUTE',
            'PLAN_ROUTE',
            'START_NAVIGATION',
            'STOP_NAVIGATION',
            'FIND_FUEL_PUMPS',
            'FILTER_ALERTS',
            'SWITCH_LANG_KN',
            'SWITCH_LANG_EN',
          ],
        },
        targetRouteId: { type: Type.STRING },
        routeStrategy: { type: Type.STRING, enum: ['fastest', 'lowest_risk', 'balanced'] },
        originQuery: { type: Type.STRING },
        destinationQuery: { type: Type.STRING },
        weatherCondition: { type: Type.STRING, enum: ['Clear', 'Rain', 'Fog', 'Storm'] },
        alertGroup: { type: Type.STRING, enum: ['all', 'curve', 'crossing', 'hill'] },
      },
      required: ['type'],
    },
  },
  required: ['replyText', 'spokenLanguage', 'action'],
};

export function extractCleanGeminiError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: number; message?: string; status?: string } };
    if (parsed?.error?.status === 'UNAVAILABLE' || parsed?.error?.code === 503) {
      return 'The Gemini AI service is temporarily experiencing high demand. Please retry in a few seconds.';
    }
    if (parsed?.error?.code === 429 || parsed?.error?.status === 'RESOURCE_EXHAUSTED') {
      return 'Gemini API free-tier quota limit reached for this request. Please retry shortly or check your Gemini API quota.';
    }
    if (typeof parsed?.error?.message === 'string' && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
  } catch {
    // Raw message is plain text
  }
  if (raw.includes('"status":"UNAVAILABLE"') || raw.includes('high demand')) {
    return 'The Gemini AI service is temporarily experiencing high demand. Please retry in a few seconds.';
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('exceeded your current quota')) {
    return 'Gemini API quota limit reached for this model. Please retry shortly or check your API plan.';
  }
  return raw || fallback;
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('exceeded your current quota')
  );
}

let geminiTextCooldownUntilMs = 0;

export async function solveRouteProblemWithAi(params: {
  message: string;
  context: AssistantLiveContext;
  history: AssistantHistoryTurn[];
}): Promise<AssistantStructuredReply> {
  const ai = getGeminiServerClient();
  const prompt = buildAssistantContextPrompt(params.message, params.context, params.history);

  if (Date.now() < geminiTextCooldownUntilMs) {
    return solveRouteProblemDeterministically(params.message, params.context);
  }

  // Use gemini-3.1-flash-lite first for fast interactive navigation tasks; fall back to gemini-4-hydrogen
  const attempts: Array<{ model: 'gemini-3.1-flash-lite' | 'gemini-4-hydrogen'; withThinking: boolean }> = [
    { model: 'gemini-3.1-flash-lite', withThinking: false },
    { model: 'gemini-4-hydrogen', withThinking: true },
  ];
  let lastError: unknown = null;

  for (const attempt of attempts) {
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: prompt,
        config: {
          systemInstruction: COPILOT_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: ASSISTANT_RESPONSE_SCHEMA,
          ...(attempt.withThinking
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
        },
      });

      const text = response.text;
      if (!text) {
        throw new AssistantUpstreamError('AI assistant did not return a response.');
      }
      geminiTextCooldownUntilMs = 0;
      return parseAndValidateAssistantResponse(text, params.context.lang, params.message);
    } catch (err) {
      lastError = err;
      if (isRetryableGeminiError(err)) {
        continue;
      }
      break;
    }
  }

  // Fallback to telemetry-grounded deterministic route solver when live Gemini text models
  // hit quota/transient availability limits so driver routing & voice guidance keep working.
  if (lastError && isRetryableGeminiError(lastError)) {
    geminiTextCooldownUntilMs = Date.now() + 45_000;
    console.warn('Gemini text models unavailable/quota-limited; falling back to deterministic route solver.');
    return solveRouteProblemDeterministically(params.message, params.context);
  }

  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, 'Failed to reach Gemini AI assistant.')
  );
}

export async function synthesizeAssistantSpeech(params: {
  text: string;
  lang: LanguageCode;
  urgent?: boolean;
}): Promise<{ audioBase64: string; mimeType: string }> {
  const ai = getGeminiServerClient();

  const style = params.urgent
    ? params.lang === 'kn'
      ? 'Calm, clear, urgent road-safety co-pilot warning spoken in natural Kannada'
      : 'Calm, clear, urgent road-safety co-pilot warning spoken in natural Indian English'
    : params.lang === 'kn'
    ? 'Warm, friendly, natural human navigation co-pilot speaking clearly in Kannada'
    : 'Warm, friendly, natural human navigation co-pilot speaking clearly in conversational English';

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: params.text,
                speechMetadata: { style },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inlineData?.data) {
        throw new AssistantUpstreamError('Voice synthesis model returned no audio data.');
      }
      return {
        audioBase64: inlineData.data,
        mimeType: inlineData.mimeType || 'audio/wav',
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0 && isRetryableGeminiError(err)) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      break;
    }
  }

  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, 'Voice generation failed.')
  );
}

export async function transcribeDriverAudio(params: {
  audioBase64: string;
  mimeType: string;
  preferredLang: LanguageCode;
}): Promise<{ transcript: string }> {
  const ai = getGeminiServerClient();
  const promptText =
    params.preferredLang === 'kn'
      ? 'Transcribe this spoken navigation or road-safety query accurately in Kannada or English. Output only the spoken words.'
      : 'Transcribe this spoken navigation or road-safety query accurately in English or Kannada. Output only the spoken words.';

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 600));
    }
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.audioBase64,
              },
            },
            {
              text: promptText,
            },
          ],
        },
      });

      const transcript = (response.text ?? '').trim();
      if (!transcript) {
        throw new AssistantUpstreamError('Could not detect clear speech in the audio clip.');
      }
      return { transcript };
    } catch (err) {
      lastError = err;
      if (attempt === 0 && isRetryableGeminiError(err)) {
        continue;
      }
      break;
    }
  }

  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, 'Audio transcription failed.')
  );
}
