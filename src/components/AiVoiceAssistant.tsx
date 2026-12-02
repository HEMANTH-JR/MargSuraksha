import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Play,
  Send,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import { apiRequest } from '../utils/api';
import {
  buildAssistantLiveContext,
  extractRoutePlanIntentFromText,
  type AssistantActionPayload,
  type AssistantExecutionResult,
  type AssistantHistoryTurn,
  type AssistantStructuredReply,
  type AssistantWeather,
} from '../services/assistantSchema';
import type { NearbyHazardAlert } from '../services/geo';
import type { UpcomingTurnStep } from '../services/navigationAlerts';
import type { AlertRecord, LanguageCode, RouteAlternative } from '../types';

export interface AiVoiceAssistantProps {
  lang: LanguageCode;
  voiceMuted: boolean;
  originName: string;
  destinationName: string;
  weatherCondition: AssistantWeather;
  navigating: boolean;
  vehiclePos: { lat: number; lng: number; speedKmh: number } | null;
  selectedRouteId: string | null;
  routes: RouteAlternative[];
  nearbyTerrainAlerts: NearbyHazardAlert[];
  upcomingTurns?: UpcomingTurnStep[];
  activeAlert: AlertRecord | null;
  onExecuteAction: (
    action: AssistantActionPayload
  ) => Promise<AssistantExecutionResult> | AssistantExecutionResult;
}

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  spokenLanguage?: LanguageCode;
  actionSummary?: string | null;
  audioBase64?: string;
  audioMimeType?: string;
  ttsError?: string | null;
  isError?: boolean;
  fallbackPlanAction?: AssistantActionPayload;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface LiveServerOutbound {
  type:
    | 'ready'
    | 'input_transcript'
    | 'output_transcript'
    | 'audio'
    | 'interrupted'
    | 'turn_complete'
    | 'tool_call'
    | 'error'
    | 'closed';
  text?: string;
  audio?: string;
  mimeType?: string;
  error?: string;
  calls?: Array<{
    id: string;
    name: string;
    args?: Record<string, unknown>;
  }>;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/wav' });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

function resampleFloat32To16kPcmBase64(samples: Float32Array, sourceRate: number): string {
  const targetRate = 16000;
  let resampled = samples;
  if (sourceRate !== targetRate && sourceRate > 0) {
    const ratio = sourceRate / targetRate;
    const outLen = Math.max(1, Math.round(samples.length / ratio));
    resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[idx] ?? 0;
      const s1 = samples[Math.min(idx + 1, samples.length - 1)] ?? s0;
      resampled[i] = s0 + (s1 - s0) * frac;
    }
  }

  const buffer = new ArrayBuffer(resampled.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < resampled.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function decodeBase64Pcm24kToFloat32(base64: string): Float32Array {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

// 1-sample silent PCM WAV data URI used synchronously on user click to unlock browser <audio> autoplay
const SILENT_WAV_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function speakViaBrowserFallback(text: string, targetLang: LanguageCode): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = targetLang === 'kn' ? 'kn-IN' : 'en-IN';
    utter.rate = 0.98;
    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) =>
      v.lang.toLowerCase().startsWith(targetLang === 'kn' ? 'kn' : 'en')
    );
    if (match) utter.voice = match;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function AiVoiceAssistant({
  lang,
  voiceMuted,
  originName,
  destinationName,
  weatherCondition,
  navigating,
  vehiclePos,
  selectedRouteId,
  routes,
  nearbyTerrainAlerts,
  upcomingTurns = [],
  activeAlert,
  onExecuteAction,
}: AiVoiceAssistantProps) {
  const [inputText, setInputText] = useState('');
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [thinking, setThinking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);

  // Real-time Gemini Live Voice Call state
  const [liveStatus, setLiveStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const liveStatusRef = useRef<'idle' | 'connecting' | 'live'>('idle');
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveMicStreamRef = useRef<MediaStream | null>(null);
  const liveInputCtxRef = useRef<AudioContext | null>(null);
  const liveOutputCtxRef = useRef<AudioContext | null>(null);
  const liveProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const liveNextStartTimeRef = useRef<number>(0);
  const liveActiveSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const liveUserTurnIdRef = useRef<string | null>(null);
  const liveModelTurnIdRef = useRef<string | null>(null);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const buildLatestContext = useCallback(
    () =>
      buildAssistantLiveContext({
        lang,
        originName,
        destinationName,
        weatherCondition,
        navigating,
        vehiclePos,
        selectedRouteId,
        routes,
        nearbyTerrainAlerts,
        upcomingTurns,
        activeAlert,
      }),
    [
      activeAlert,
      destinationName,
      lang,
      navigating,
      nearbyTerrainAlerts,
      originName,
      routes,
      selectedRouteId,
      upcomingTurns,
      vehiclePos,
      weatherCondition,
    ]
  );

  const latestContextRef = useRef(buildLatestContext());
  latestContextRef.current = buildLatestContext();

  const onExecuteActionRef = useRef(onExecuteAction);
  onExecuteActionRef.current = onExecuteAction;

  const voiceMutedRef = useRef(voiceMuted);
  voiceMutedRef.current = voiceMuted;

  const unlockAudioForUserGesture = useCallback(() => {
    const el = audioElRef.current;
    if (!el) return;
    if (el.paused && !audioUrlRef.current) {
      el.src = SILENT_WAV_URI;
      el.play().catch(() => {
        // Ignore silent unlock failure in restricted/headless contexts
      });
    }
  }, []);

  const stopAudioPlayback = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.onended = null;
      audioElRef.current.onerror = null;
      audioElRef.current.removeAttribute('src');
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    setPlayingId(null);
  }, []);

  const interruptLivePlayback = useCallback(() => {
    for (const src of liveActiveSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // Ignore already stopped buffer
      }
    }
    liveActiveSourcesRef.current = [];
    liveNextStartTimeRef.current = 0;
  }, []);

  const stopLiveVoiceSession = useCallback(() => {
    liveStatusRef.current = 'idle';
    setLiveStatus('idle');
    liveUserTurnIdRef.current = null;
    liveModelTurnIdRef.current = null;
    interruptLivePlayback();

    if (liveProcessorRef.current) {
      try {
        liveProcessorRef.current.disconnect();
        liveProcessorRef.current.onaudioprocess = null;
      } catch {
        // Ignore
      }
      liveProcessorRef.current = null;
    }

    if (liveMicStreamRef.current) {
      liveMicStreamRef.current.getTracks().forEach((t) => t.stop());
      liveMicStreamRef.current = null;
    }

    if (liveInputCtxRef.current) {
      void liveInputCtxRef.current.close().catch(() => {});
      liveInputCtxRef.current = null;
    }

    if (liveOutputCtxRef.current) {
      void liveOutputCtxRef.current.close().catch(() => {});
      liveOutputCtxRef.current = null;
    }

    if (liveWsRef.current) {
      try {
        liveWsRef.current.close();
      } catch {
        // Ignore
      }
      liveWsRef.current = null;
    }
  }, [interruptLivePlayback]);

  useEffect(() => {
    return () => {
      stopAudioPlayback();
      stopLiveVoiceSession();
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [stopAudioPlayback, stopLiveVoiceSession]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, thinking]);

  const scheduleLivePcmChunk = useCallback((base64Audio: string) => {
    if (voiceMutedRef.current) return;
    const outCtx = liveOutputCtxRef.current;
    if (!outCtx) return;

    if (outCtx.state === 'suspended') {
      void outCtx.resume().catch(() => {});
    }

    try {
      const floatSamples = decodeBase64Pcm24kToFloat32(base64Audio);
      if (floatSamples.length === 0) return;

      const audioBuffer = outCtx.createBuffer(1, floatSamples.length, 24000);
      audioBuffer.getChannelData(0).set(floatSamples);

      const source = outCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(outCtx.destination);

      const startAt = Math.max(outCtx.currentTime, liveNextStartTimeRef.current);
      source.start(startAt);
      liveNextStartTimeRef.current = startAt + audioBuffer.duration;

      liveActiveSourcesRef.current.push(source);
      source.onended = () => {
        liveActiveSourcesRef.current = liveActiveSourcesRef.current.filter((s) => s !== source);
      };
    } catch {
      // Ignore malformed chunk
    }
  }, []);

  const handleLiveToolCall = useCallback(
    async (call: { id: string; name: string; args?: Record<string, unknown> }) => {
      const args = call.args ?? {};
      let actionPayload: AssistantActionPayload = { type: 'NONE' };

      if (call.name === 'plan_route') {
        actionPayload = {
          type: 'PLAN_ROUTE',
          destinationQuery:
            typeof args.destinationQuery === 'string' ? args.destinationQuery : undefined,
          originQuery: typeof args.originQuery === 'string' ? args.originQuery : undefined,
          routeStrategy:
            args.routeStrategy === 'fastest' ||
            args.routeStrategy === 'lowest_risk' ||
            args.routeStrategy === 'balanced'
              ? args.routeStrategy
              : 'lowest_risk',
          weatherCondition:
            args.weatherCondition === 'Clear' ||
            args.weatherCondition === 'Rain' ||
            args.weatherCondition === 'Fog' ||
            args.weatherCondition === 'Storm'
              ? args.weatherCondition
              : undefined,
        };
      } else if (call.name === 'select_route') {
        actionPayload = {
          type: 'SELECT_ROUTE',
          routeStrategy:
            args.routeStrategy === 'fastest' ||
            args.routeStrategy === 'lowest_risk' ||
            args.routeStrategy === 'balanced'
              ? args.routeStrategy
              : 'lowest_risk',
        };
      } else if (call.name === 'get_directions_and_alerts') {
        const ctx = latestContextRef.current;
        const alertGroup =
          args.alertGroup === 'curve' ||
          args.alertGroup === 'crossing' ||
          args.alertGroup === 'hill' ||
          args.alertGroup === 'all'
            ? args.alertGroup
            : undefined;
        if (alertGroup) {
          await onExecuteActionRef.current({ type: 'FILTER_ALERTS', alertGroup });
        }
        const ws = liveWsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'tool_result',
              id: call.id,
              name: call.name,
              response: {
                nextDirections: ctx.nextDirections ?? [],
                upcomingAlerts: ctx.upcomingTerrainAlerts,
              },
            })
          );
        }
        return;
      } else if (call.name === 'start_navigation') {
        actionPayload = { type: 'START_NAVIGATION' };
      } else if (call.name === 'stop_navigation') {
        actionPayload = { type: 'STOP_NAVIGATION' };
      } else if (call.name === 'find_fuel_pumps') {
        actionPayload = { type: 'FIND_FUEL_PUMPS' };
      }

      const execResult = await onExecuteActionRef.current(actionPayload);
      const ws = liveWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'tool_result',
            id: call.id,
            name: call.name,
            response: {
              summary: execResult.summary ?? 'Action completed',
              directionsAndAlerts: execResult.spokenBriefing ?? '',
            },
          })
        );
      }
    },
    []
  );

  const toggleLiveVoiceSession = async () => {
    setMicError(null);
    unlockAudioForUserGesture();
    stopAudioPlayback();

    if (liveStatusRef.current !== 'idle') {
      stopLiveVoiceSession();
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === 'undefined'
    ) {
      setMicError('Live voice requires microphone and WebAudio support in this browser.');
      return;
    }

    liveStatusRef.current = 'connecting';
    setLiveStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      liveMicStreamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      liveInputCtxRef.current = inputCtx;
      liveOutputCtxRef.current = outputCtx;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/assistant/live`);
      liveWsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'init',
            context: latestContextRef.current,
          })
        );

        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        liveProcessorRef.current = processor;
        source.connect(processor);
        processor.connect(inputCtx.destination);

        processor.onaudioprocess = (ev) => {
          const activeWs = liveWsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN || liveStatusRef.current !== 'live') {
            return;
          }
          const channel = ev.inputBuffer.getChannelData(0);
          const base64Pcm = resampleFloat32To16kPcmBase64(channel, inputCtx.sampleRate);
          activeWs.send(JSON.stringify({ type: 'audio', audio: base64Pcm }));
        };
      };

      ws.onmessage = (ev) => {
        let msg: LiveServerOutbound;
        try {
          msg = JSON.parse(String(ev.data)) as LiveServerOutbound;
        } catch {
          return;
        }

        if (msg.type === 'ready') {
          liveStatusRef.current = 'live';
          setLiveStatus('live');
        } else if (msg.type === 'audio' && msg.audio) {
          scheduleLivePcmChunk(msg.audio);
        } else if (msg.type === 'interrupted') {
          interruptLivePlayback();
          liveModelTurnIdRef.current = null;
        } else if (msg.type === 'turn_complete') {
          liveUserTurnIdRef.current = null;
          liveModelTurnIdRef.current = null;
        } else if (msg.type === 'input_transcript' && msg.text) {
          const chunk = msg.text;
          const existingId = liveUserTurnIdRef.current;
          if (!existingId) {
            const newId = `lu-${Date.now()}`;
            liveUserTurnIdRef.current = newId;
            setMessages((prev) => [...prev, { id: newId, role: 'user', text: chunk }]);
          } else {
            setMessages((prev) =>
              prev.map((m) => (m.id === existingId ? { ...m, text: m.text + chunk } : m))
            );
          }
        } else if (msg.type === 'output_transcript' && msg.text) {
          const chunk = msg.text;
          const existingId = liveModelTurnIdRef.current;
          if (!existingId) {
            const newId = `la-${Date.now()}`;
            liveModelTurnIdRef.current = newId;
            setMessages((prev) => [
              ...prev,
              { id: newId, role: 'assistant', text: chunk, spokenLanguage: lang },
            ]);
          } else {
            setMessages((prev) =>
              prev.map((m) => (m.id === existingId ? { ...m, text: m.text + chunk } : m))
            );
          }
        } else if (msg.type === 'tool_call' && Array.isArray(msg.calls)) {
          for (const call of msg.calls) {
            void handleLiveToolCall(call);
          }
        } else if (msg.type === 'error') {
          setMicError(msg.error || 'Live voice session error.');
          stopLiveVoiceSession();
        } else if (msg.type === 'closed') {
          stopLiveVoiceSession();
        }
      };

      ws.onerror = () => {
        setMicError('Could not establish live voice WebSocket connection.');
        stopLiveVoiceSession();
      };

      ws.onclose = () => {
        if (liveStatusRef.current !== 'idle') {
          stopLiveVoiceSession();
        }
      };
    } catch {
      setMicError('Microphone access is needed for real-time voice conversation.');
      stopLiveVoiceSession();
    }
  };

  const playVoiceForEntry = useCallback(
    async (
      entryId: string,
      text: string,
      targetLang: LanguageCode,
      cachedBase64?: string,
      cachedMime?: string
    ) => {
      stopAudioPlayback();

      let audioBase64 = cachedBase64;
      let mimeType = cachedMime || 'audio/wav';

      if (!audioBase64) {
        setLoadingTtsId(entryId);
        try {
          const ttsRes = await apiRequest<{ audioBase64: string; mimeType: string }>(
            '/api/assistant/tts',
            {
              method: 'POST',
              body: JSON.stringify({ text, lang: targetLang }),
            }
          );
          audioBase64 = ttsRes.audioBase64;
          mimeType = ttsRes.mimeType || 'audio/wav';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === entryId ? { ...m, audioBase64, audioMimeType: mimeType, ttsError: null } : m
            )
          );
        } catch (err) {
          setLoadingTtsId(null);
          const spokeFallback = speakViaBrowserFallback(text, targetLang);
          if (spokeFallback) {
            setMessages((prev) =>
              prev.map((m) => (m.id === entryId ? { ...m, ttsError: null } : m))
            );
            return;
          }
          const errMsg = err instanceof Error ? err.message : 'Unable to generate spoken voice.';
          setMessages((prev) =>
            prev.map((m) => (m.id === entryId ? { ...m, ttsError: errMsg } : m))
          );
          return;
        }
        setLoadingTtsId(null);
      }

      try {
        const blob = base64ToBlob(audioBase64, mimeType);
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = audioElRef.current ?? new Audio();
        audioElRef.current = audio;
        audio.src = url;
        setPlayingId(entryId);

        audio.onended = () => {
          stopAudioPlayback();
        };
        audio.onerror = () => {
          stopAudioPlayback();
          const spokeFallback = speakViaBrowserFallback(text, targetLang);
          if (!spokeFallback) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === entryId ? { ...m, ttsError: 'Audio playback failed in this browser.' } : m
              )
            );
          }
        };

        await audio.play();
      } catch {
        stopAudioPlayback();
        const spokeFallback = speakViaBrowserFallback(text, targetLang);
        if (!spokeFallback) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === entryId ? { ...m, ttsError: 'Tap Play Voice to hear audio.' } : m
            )
          );
        }
      }
    },
    [stopAudioPlayback]
  );

  const sendMessageToAssistant = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed || thinking) return;

      unlockAudioForUserGesture();
      setMicError(null);
      setInputText('');

      const userEntryId = `u-${Date.now()}`;
      setMessages((prev) => [...prev, { id: userEntryId, role: 'user', text: trimmed }]);
      setThinking(true);

      const history: AssistantHistoryTurn[] = messages
        .filter((m) => !m.isError)
        .slice(-6)
        .map((m) => ({ role: m.role, text: m.text }));

      const liveContext = buildLatestContext();

      try {
        const reply = await apiRequest<AssistantStructuredReply>('/api/assistant/chat', {
          method: 'POST',
          body: JSON.stringify({
            message: trimmed,
            history,
            context: liveContext,
          }),
        });

        const safeAction: AssistantActionPayload =
          reply?.action && typeof reply.action === 'object' && typeof reply.action.type === 'string'
            ? reply.action
            : { type: 'NONE' };

        const execResult = await onExecuteAction(safeAction);
        const safeLang: LanguageCode =
          execResult.spokenLanguage ??
          (reply?.spokenLanguage === 'kn' || reply?.spokenLanguage === 'en'
            ? reply.spokenLanguage
            : lang);

        const rawReplyText =
          typeof reply?.replyText === 'string' && reply.replyText.trim()
            ? reply.replyText.trim()
            : '';

        let finalAssistantText = rawReplyText;
        if (execResult.spokenBriefing) {
          if (
            safeAction.type === 'PLAN_ROUTE' ||
            safeAction.type === 'SELECT_ROUTE' ||
            !finalAssistantText
          ) {
            finalAssistantText = execResult.spokenBriefing;
          } else {
            finalAssistantText = `${finalAssistantText} ${execResult.spokenBriefing}`;
          }
        } else if (!finalAssistantText) {
          finalAssistantText =
            execResult.summary ||
            (safeLang === 'kn'
              ? 'ಮಾರ್ಗದ ವಿವರಗಳನ್ನು ಪರಿಶೀಲಿಸಲಾಗಿದೆ.'
              : 'Your route and hazard status have been refreshed.');
        }

        const assistantEntryId = `a-${Date.now()}`;
        const assistantEntry: ChatEntry = {
          id: assistantEntryId,
          role: 'assistant',
          text: finalAssistantText,
          spokenLanguage: safeLang,
          actionSummary: execResult.summary,
        };

        setMessages((prev) => [...prev, assistantEntry]);
        setThinking(false);

        if (!voiceMuted) {
          void playVoiceForEntry(assistantEntryId, finalAssistantText, safeLang);
        }
      } catch (err) {
        setThinking(false);
        const msg = err instanceof Error ? err.message : 'Unable to reach AI route assistant.';
        const inferredPlan = extractRoutePlanIntentFromText(trimmed);
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: msg,
            isError: true,
            fallbackPlanAction: inferredPlan
              ? {
                  type: 'PLAN_ROUTE',
                  destinationQuery: inferredPlan.destinationQuery,
                  routeStrategy: inferredPlan.routeStrategy,
                  ...(inferredPlan.weatherCondition
                    ? { weatherCondition: inferredPlan.weatherCondition }
                    : {}),
                }
              : undefined,
          },
        ]);
      }
    },
    [
      buildLatestContext,
      lang,
      messages,
      onExecuteAction,
      playVoiceForEntry,
      thinking,
      unlockAudioForUserGesture,
      voiceMuted,
    ]
  );

  const handleFallbackPlanClick = async (entryId: string, action: AssistantActionPayload) => {
    unlockAudioForUserGesture();
    const res = await onExecuteAction(action);
    const responseText =
      res.spokenBriefing ||
      res.summary ||
      `Route planned to ${action.destinationQuery ?? 'destination'}.`;
    const newId = `a-${Date.now()}`;
    setMessages((prev) => [
      ...prev.map((m) => (m.id === entryId ? { ...m, fallbackPlanAction: undefined } : m)),
      {
        id: newId,
        role: 'assistant',
        text: responseText,
        spokenLanguage: lang,
        actionSummary: res.summary,
      },
    ]);
    if (!voiceMuted) {
      void playVoiceForEntry(newId, responseText, lang);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessageToAssistant(inputText);
  };

  const stopRecordingAndTranscribe = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
    }
    setRecording(false);
  }, []);

  const toggleVoiceInput = async () => {
    setMicError(null);
    unlockAudioForUserGesture();

    if (liveStatusRef.current !== 'idle') {
      stopLiveVoiceSession();
    }

    if (recording) {
      stopRecordingAndTranscribe();
      return;
    }

    if (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        const preferredMime = MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : MediaRecorder.isTypeSupported('audio/ogg')
          ? 'audio/ogg'
          : '';
        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);

        audioChunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };

        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
          setRecording(false);

          const rawMime = (recorder.mimeType || preferredMime || 'audio/webm').split(';')[0].trim();
          const normalizedMime = rawMime === 'video/webm' ? 'audio/webm' : rawMime || 'audio/webm';
          const blob = new Blob(audioChunksRef.current, { type: normalizedMime });
          audioChunksRef.current = [];

          if (blob.size < 400) {
            setMicError('Recording was too short. Hold or speak clearly, then tap Done.');
            return;
          }

          setTranscribing(true);
          try {
            const audioBase64 = await blobToBase64(blob);
            const res = await apiRequest<{ transcript: string }>('/api/assistant/transcribe', {
              method: 'POST',
              body: JSON.stringify({
                audioBase64,
                mimeType: normalizedMime,
                lang,
              }),
            });
            setTranscribing(false);
            if (res.transcript) {
              void sendMessageToAssistant(res.transcript);
            }
          } catch (err) {
            setTranscribing(false);
            setMicError(err instanceof Error ? err.message : 'Unable to transcribe audio.');
          }
        };

        mediaRecorderRef.current = recorder;
        recorder.start();
        setRecording(true);
        return;
      } catch {
        // Fall through to Web SpeechRecognition if getUserMedia fails or is denied
      }
    }

    const SpeechRecCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
        .webkitSpeechRecognition;

    if (!SpeechRecCtor) {
      setMicError(
        'Microphone recording is unavailable in this browser. Type your route question below.'
      );
      return;
    }

    try {
      const rec = new SpeechRecCtor();
      rec.lang = lang === 'kn' ? 'kn-IN' : 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results[0]?.[0]?.transcript ?? '';
        if (transcript.trim()) {
          void sendMessageToAssistant(transcript);
        }
      };
      rec.onerror = () => {
        setRecording(false);
        setMicError('Microphone access was blocked or timed out.');
      };
      rec.onend = () => setRecording(false);
      recognitionRef.current = rec;
      setRecording(true);
      rec.start();
    } catch {
      setRecording(false);
      setMicError('Unable to access microphone.');
    }
  };

  const quickPrompts =
    lang === 'kn'
      ? [
          'ಮಳೆಯಲ್ಲಿ ಯಾವ ಮಾರ್ಗ ಸುರಕ್ಷಿತವಾಗಿದೆ?',
          'ಮುಂದೆ ಯಾವ ತಿರುವುಗಳು ಮತ್ತು ಘಾಟ್‌ಗಳಿವೆ?',
          'ಮೈಸೂರಿಗೆ ಸುರಕ್ಷಿತ ಮಾರ್ಗ ಯೋಜಿಸು',
          'ಹತ್ತಿರದ ಪೆಟ್ರೋಲ್ ಬಂಕ್‌ಗಳನ್ನು ತೋರಿಸು',
        ]
      : [
          'Which route is safest in rain?',
          'What turns, curves, or hills are ahead?',
          'Plan the safest route to Mysuru',
          'Where is the nearest fuel pump?',
        ];

  return (
    <section
      data-testid="ai-voice-assistant"
      className="pt-4 border-t border-slate-200 space-y-2.5"
    >
      <audio ref={audioElRef} preload="auto" className="hidden" />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-blue-700 shrink-0" />
          <h3 className="text-sm font-bold text-slate-900">
            {lang === 'kn' ? 'AI ಮಾರ್ಗ ಮತ್ತು ಧ್ವನಿ ಸಹಾಯಕ' : 'AI Route & Voice Co-Pilot'}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => void toggleLiveVoiceSession()}
          disabled={thinking || recording || transcribing}
          aria-pressed={liveStatus !== 'idle'}
          className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
            liveStatus === 'live'
              ? 'bg-emerald-700 border-emerald-700 text-white'
              : liveStatus === 'connecting'
              ? 'bg-blue-50 border-blue-300 text-blue-800'
              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
          }`}
        >
          {liveStatus === 'connecting' ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : liveStatus === 'live' ? (
            <PhoneOff className="w-3 h-3" />
          ) : (
            <Phone className="w-3 h-3" />
          )}
          {liveStatus === 'live'
            ? lang === 'kn'
              ? 'ಲೈವ್ ಧ್ವನಿ ನಿಲ್ಲಿಸಿ'
              : 'End Live Voice'
            : liveStatus === 'connecting'
            ? 'Connecting...'
            : lang === 'kn'
            ? 'ಲೈವ್ ಧ್ವನಿ ಕರೆ'
            : 'Live Voice Call'}
        </button>
      </div>

      {liveStatus === 'live' && (
        <div className="flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-900">
          <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse shrink-0" />
          <span>
            {lang === 'kn'
              ? 'ಲೈವ್ AI ಸಹಾಯಕ ಸಕ್ರಿಯವಾಗಿದೆ — ನೇರವಾಗಿ ಮಾತನಾಡಿ.'
              : 'Live Gemini Voice active — speak naturally about routes, turns, or alerts.'}
          </span>
        </div>
      )}

      {/* Quick human-language prompts */}
      <div className="flex flex-wrap gap-1.5">
        {quickPrompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            disabled={thinking || transcribing}
            onClick={() => void sendMessageToAssistant(prompt)}
            className="px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 rounded-md border border-slate-200 cursor-pointer text-left"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Conversational Thread */}
      {messages.length > 0 && (
        <div className="max-h-60 overflow-y-auto space-y-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-slate-900 text-white ml-6'
                  : msg.isError
                  ? 'bg-red-50 border border-red-200 text-red-900 mr-2'
                  : 'bg-white border border-slate-200 text-slate-800 mr-2'
              }`}
            >
              <p>{msg.text}</p>

              {msg.actionSummary && (
                <p className="mt-1 text-[11px] font-semibold text-blue-700">
                  {msg.actionSummary}
                </p>
              )}

              {msg.fallbackPlanAction && (
                <button
                  type="button"
                  onClick={() => void handleFallbackPlanClick(msg.id, msg.fallbackPlanAction!)}
                  className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-red-300 text-red-800 hover:bg-red-100 rounded cursor-pointer"
                >
                  Plan route to {msg.fallbackPlanAction.destinationQuery} directly
                </button>
              )}

              {msg.role === 'assistant' && !msg.isError && (
                <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                  {playingId === msg.id ? (
                    <button
                      type="button"
                      onClick={stopAudioPlayback}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 hover:underline cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      Stop Voice
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={loadingTtsId === msg.id}
                      onClick={() =>
                        void playVoiceForEntry(
                          msg.id,
                          msg.text,
                          msg.spokenLanguage ?? lang,
                          msg.audioBase64,
                          msg.audioMimeType
                        )
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline disabled:opacity-60 cursor-pointer"
                    >
                      {loadingTtsId === msg.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : msg.audioBase64 ? (
                        <Play className="w-3 h-3" />
                      ) : (
                        <Volume2 className="w-3 h-3" />
                      )}
                      {loadingTtsId === msg.id
                        ? 'Generating voice...'
                        : msg.audioBase64
                        ? 'Replay Voice'
                        : 'Play Voice'}
                    </button>
                  )}

                  {msg.ttsError && (
                    <span className="text-[11px] text-amber-800">{msg.ttsError}</span>
                  )}
                </div>
              )}
            </div>
          ))}

          {thinking && (
            <div className="flex items-center gap-1.5 text-xs text-slate-600 px-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                {lang === 'kn' ? 'ಮಾರ್ಗವನ್ನು ವಿಶ್ಲೇಷಿಸುತ್ತಿದೆ...' : 'Analyzing routes & hazards...'}
              </span>
            </div>
          )}
          <div ref={threadEndRef} />
        </div>
      )}

      {(recording || transcribing) && (
        <div className="flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-md border border-blue-200 bg-blue-50 text-blue-900">
          {recording ? (
            <>
              <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse shrink-0" />
              <span>
                {lang === 'kn'
                  ? 'ಕೇಳುತ್ತಿದೆ... ಮಾತನಾಡಿದ ನಂತರ Done ಒತ್ತಿ.'
                  : 'Listening... Speak your question, then tap Done.'}
              </span>
            </>
          ) : (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>
                {lang === 'kn'
                  ? 'ಧ್ವನಿಯನ್ನು ಪಠ್ಯಕ್ಕೆ ಪರಿವರ್ತಿಸುತ್ತಿದೆ...'
                  : 'Converting speech to text...'}
              </span>
            </>
          )}
        </div>
      )}

      {micError && (
        <p role="alert" className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">
          {micError}
        </p>
      )}

      {/* Natural Language Input + Mic Bar */}
      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void toggleVoiceInput()}
          disabled={thinking || transcribing}
          aria-label={recording ? 'Stop recording voice' : 'Speak to AI assistant'}
          title={recording ? 'Tap to send recorded voice' : 'Speak naturally in English or Kannada'}
          className={`shrink-0 inline-flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
            recording
              ? 'bg-red-600 border-red-600 text-white'
              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
          }`}
        >
          {transcribing ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : recording ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
          {recording ? 'Done' : transcribing ? '...' : ''}
        </button>

        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={thinking || recording || transcribing}
          placeholder={
            lang === 'kn'
              ? 'ಮಾರ್ಗ, ತಿರುವು ಅಥವಾ ಹವಾಮಾನದ ಬಗ್ಗೆ ಕೇಳಿ...'
              : 'Ask about routes, curves, rain, or destination...'
          }
          className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
        />

        <button
          type="submit"
          disabled={!inputText.trim() || thinking || recording || transcribing}
          aria-label="Send to AI assistant"
          className="shrink-0 inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
        >
          <Send className="w-3.5 h-3.5" />
          Ask
        </button>
      </form>
    </section>
  );
}
