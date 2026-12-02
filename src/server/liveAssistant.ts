import type { Server as HttpServer } from 'node:http';
import {
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  buildAssistantContextPrompt,
  type AssistantLiveContext,
} from '../services/assistantSchema';
import { extractCleanGeminiError, getGeminiServerClient } from './assistant';

const LIVE_COPILOT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'plan_route',
    description:
      'Plans and computes safe driving route alternatives to a requested destination city or place on the map, returning route distance, duration, risk score, first turn-by-turn directions, and upcoming hazard voice alerts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        destinationQuery: {
          type: Type.STRING,
          description: 'Destination city, town, ghat, or landmark name in India (e.g. Mysuru, Tirupati, Kolar).',
        },
        originQuery: {
          type: Type.STRING,
          description: 'Optional starting city/place if specified by the driver.',
        },
        routeStrategy: {
          type: Type.STRING,
          enum: ['lowest_risk', 'fastest', 'balanced'],
          description: 'Use lowest_risk when safest route is requested, fastest when quickest is requested, or balanced.',
        },
        weatherCondition: {
          type: Type.STRING,
          enum: ['Clear', 'Rain', 'Fog', 'Storm'],
          description: 'Optional weather condition mentioned by the driver.',
        },
      },
      required: ['destinationQuery'],
    },
  },
  {
    name: 'select_route',
    description:
      'Switches among the already planned route alternatives (fastest, lowest_risk, balanced) and returns updated directions and hazard alerts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        routeStrategy: {
          type: Type.STRING,
          enum: ['lowest_risk', 'fastest', 'balanced'],
        },
      },
      required: ['routeStrategy'],
    },
  },
  {
    name: 'get_directions_and_alerts',
    description:
      'Retrieves the live turn-by-turn directions and upcoming curves, crossings, or hill/ghat safety alerts on the currently active route.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        alertGroup: {
          type: Type.STRING,
          enum: ['all', 'curve', 'crossing', 'hill'],
        },
      },
    },
  },
  {
    name: 'start_navigation',
    description: 'Starts active voice-guided turn-by-turn navigation on the selected route.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'stop_navigation',
    description: 'Stops active navigation.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'find_fuel_pumps',
    description: 'Searches for and plots nearby petrol/fuel stations along the route.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

function buildLiveSystemInstruction(context?: Partial<AssistantLiveContext>): string {
  const basePrompt = context
    ? buildAssistantContextPrompt('Live voice session started.', {
        lang: context.lang === 'kn' ? 'kn' : 'en',
        originName: context.originName || 'Current Location',
        destinationName: context.destinationName || 'Not set',
        weatherCondition:
          context.weatherCondition === 'Rain' ||
          context.weatherCondition === 'Fog' ||
          context.weatherCondition === 'Storm'
            ? context.weatherCondition
            : 'Clear',
        navigating: Boolean(context.navigating),
        vehiclePos: context.vehiclePos ?? null,
        selectedRouteId: context.selectedRouteId ?? null,
        routes: Array.isArray(context.routes) ? context.routes : [],
        upcomingTerrainAlerts: Array.isArray(context.upcomingTerrainAlerts)
          ? context.upcomingTerrainAlerts
          : [],
        nextDirections: Array.isArray(context.nextDirections) ? context.nextDirections : [],
        activeAlert: context.activeAlert ?? null,
      })
    : '';

  return [
    'You are MargSuraksha Live AI Route & Voice Co-Pilot speaking directly with a driver in real time.',
    'Always speak warmly, clearly, and concisely in English or Kannada depending on how the driver speaks to you.',
    'CRITICAL RULES:',
    '1. Whenever the driver asks to go somewhere or plan a route (for example "Take me to Mysuru" or "Plan safest route to Kolar"), IMMEDIATELY invoke the `plan_route` tool, wait for the computed route, directions, and hazard alerts in the tool result, and then read aloud the planned route distance/duration, first turn directions, and any upcoming curve/crossing/hill safety alerts.',
    '2. Whenever the driver asks for directions, next turn, or upcoming curves/hills/crossings, call `get_directions_and_alerts` or use the live telemetry and give concrete turn distances and safety warnings.',
    '3. Keep spoken responses helpful and natural for driving (2-4 short clear sentences).',
    basePrompt ? `\nCURRENT LIVE TELEMETRY:\n${basePrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

interface ClientLiveInbound {
  type: 'init' | 'audio' | 'text' | 'context' | 'tool_result';
  context?: Partial<AssistantLiveContext>;
  audio?: string;
  text?: string;
  id?: string;
  name?: string;
  response?: Record<string, unknown>;
}

export function attachLiveAssistantWebSocket(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/api/assistant/live',
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<ReturnType<typeof getGeminiServerClient>['live']['connect']>> | null = null;
    let connecting = false;
    let closed = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const connectGeminiLive = async (initialContext?: Partial<AssistantLiveContext>) => {
      if (liveSession || connecting || closed) return;
      connecting = true;

      try {
        const ai = getGeminiServerClient();
        const session = await ai.live.connect({
          model: 'gemini-3.8-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Kore' },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            tools: [{ functionDeclarations: LIVE_COPILOT_TOOLS }],
            systemInstruction: buildLiveSystemInstruction(initialContext),
          },
          callbacks: {
            onopen: () => {
              safeSend({ type: 'ready', model: 'gemini-3.8-live' });
            },
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;

              if (content?.inputTranscription?.text) {
                safeSend({
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                });
              }

              if (content?.outputTranscription?.text) {
                safeSend({
                  type: 'output_transcript',
                  text: content.outputTranscription.text,
                });
              }

              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  safeSend({
                    type: 'audio',
                    audio: part.inlineData.data,
                    mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                  });
                }
              }

              if (content?.interrupted) {
                safeSend({ type: 'interrupted' });
              }

              if (content?.turnComplete) {
                safeSend({ type: 'turn_complete' });
              }

              if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
                safeSend({
                  type: 'tool_call',
                  calls: message.toolCall.functionCalls.map((call) => ({
                    id: call.id ?? `call-${Date.now()}`,
                    name: call.name ?? '',
                    args: call.args ?? {},
                  })),
                });
              }
            },
            onerror: (err: unknown) => {
              safeSend({
                type: 'error',
                error: extractCleanGeminiError(err, 'Live Gemini voice session encountered an error.'),
              });
            },
            onclose: () => {
              if (!closed) {
                safeSend({ type: 'closed' });
              }
            },
          },
        });

        if (closed) {
          session.close();
          return;
        }
        liveSession = session;
      } catch (err) {
        safeSend({
          type: 'error',
          error: extractCleanGeminiError(err, 'Unable to start gemini-3.8-live voice session.'),
        });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close();
        }
      } finally {
        connecting = false;
      }
    };

    clientWs.on('message', async (rawData) => {
      let msg: ClientLiveInbound;
      try {
        msg = JSON.parse(rawData.toString()) as ClientLiveInbound;
      } catch {
        return;
      }

      if (msg.type === 'init') {
        await connectGeminiLive(msg.context);
        return;
      }

      if (!liveSession) {
        if (!connecting) {
          await connectGeminiLive(msg.context);
        }
        if (!liveSession) return;
      }

      try {
        if (msg.type === 'audio' && typeof msg.audio === 'string' && msg.audio.length > 0) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.audio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          liveSession.sendRealtimeInput({ text: msg.text.trim() });
        } else if (msg.type === 'context' && msg.context) {
          const ctxSummary = buildLiveSystemInstruction(msg.context);
          liveSession.sendRealtimeInput({
            text: `[System Telemetry Update — do not reply unless asked]\n${ctxSummary}`,
          });
        } else if (msg.type === 'tool_result' && msg.id && msg.name) {
          liveSession.sendToolResponse({
            functionResponses: [
              {
                id: msg.id,
                name: msg.name,
                response: msg.response ?? { ok: true },
              },
            ],
          });
        }
      } catch (err) {
        safeSend({
          type: 'error',
          error: extractCleanGeminiError(err, 'Live audio streaming error.'),
        });
      }
    });

    clientWs.on('close', () => {
      closed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close failure
        }
        liveSession = null;
      }
    });
  });

  return wss;
}
