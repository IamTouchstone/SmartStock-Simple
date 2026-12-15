// services/voiceService.ts - Voice recording + transcription
// SDK 54 FIX: expo-file-system removed getInfoAsync / readAsStringAsync
// Must import legacy API: 'expo-file-system/legacy'
// Recorder fix: use useAudioRecorder(), NOT new AudioRecorder()
import { useEffect, useRef } from 'react';
import { AudioModule, createAudioPlayer, useAudioRecorder, RecordingPresets } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';
import * as Speech from 'expo-speech';
import { BACKEND_URL, getAuthSession } from './inventoryService';

let cachedSpeechRecognitionModule: any | null | undefined;

export function getSpeechRecognitionModule(): any | null {
  if (cachedSpeechRecognitionModule !== undefined) {
    return cachedSpeechRecognitionModule;
  }
  try {
    // Lazy-load so Expo Go (where native ExpoSpeechRecognition is absent) never crashes on module load.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo-speech-recognition');
    cachedSpeechRecognitionModule = mod?.ExpoSpeechRecognitionModule ?? null;
    return cachedSpeechRecognitionModule;
  } catch {
    cachedSpeechRecognitionModule = null;
    return null;
  }
}

export function resetSpeechRecognitionCacheForTests(): void {
  cachedSpeechRecognitionModule = undefined;
}

export function useSpeechRecognitionEvent(
  eventName: string,
  listener: (event: any) => void
): void {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useEffect(() => {
    const mod = getSpeechRecognitionModule();
    if (!mod || typeof mod.addListener !== 'function') {
      return;
    }
    let sub: { remove?: () => void } | null = null;
    try {
      sub = mod.addListener(eventName, (ev: any) => {
        listenerRef.current?.(ev);
      });
    } catch {
      sub = null;
    }
    return () => {
      try {
        sub?.remove?.();
      } catch {}
    };
  }, [eventName]);
}

const VOICE_RECORDING_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
};

let recorder: ReturnType<typeof useAudioRecorder> | null = null;

export function useVoiceService() {
  const hookRecorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  useEffect(() => {
    recorder = hookRecorder;
    (async () => {
      try {
        await AudioModule.setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          shouldPlayInBackground: false,
        });
      } catch {}
    })();
    return () => {
      if (recorder) {
        recorder.stop().catch(() => {});
        recorder = null;
      }
    };
  }, [hookRecorder]);
  return {};
}

export interface SilenceTrackerConfig {
  silenceThresholdDb?: number;
  minSpeechMs?: number;
  silenceDurationMs?: number;
  noSpeechFallbackMs?: number;
}

export interface SilenceStepResult {
  shouldStop: boolean;
  reason: 'silence' | 'fallback_timeout' | null;
  speechDetected: boolean;
  normalizedLevel: number;
}

export function createSilenceAutoStopTracker(
  config: SilenceTrackerConfig = {},
  startedAt = Date.now()
) {
  const silenceThresholdDb = config.silenceThresholdDb ?? -38;
  const minSpeechMs = config.minSpeechMs ?? 1000;
  const silenceDurationMs = config.silenceDurationMs ?? 2500;
  const noSpeechFallbackMs = config.noSpeechFallbackMs ?? 8000;

  let speechStartAt: number | null = null;
  let lastSpeechAt: number | null = null;

  return {
    step(metering: number | undefined | null, now = Date.now()): SilenceStepResult {
      let normalizedLevel = 0;
      if (typeof metering === 'number' && Number.isFinite(metering)) {
        normalizedLevel = Math.max(0, Math.min(1, (metering + 60) / 60));
        if (metering > silenceThresholdDb) {
          if (speechStartAt === null) {
            speechStartAt = now;
          }
          lastSpeechAt = now;
        }
        if (
          speechStartAt !== null &&
          lastSpeechAt !== null &&
          now - speechStartAt >= minSpeechMs &&
          now - lastSpeechAt >= silenceDurationMs
        ) {
          return {
            shouldStop: true,
            reason: 'silence',
            speechDetected: true,
            normalizedLevel,
          };
        }
      }

      if (speechStartAt === null && now - startedAt >= noSpeechFallbackMs) {
        return {
          shouldStop: true,
          reason: 'fallback_timeout',
          speechDetected: false,
          normalizedLevel,
        };
      }

      return {
        shouldStop: false,
        reason: null,
        speechDetected: speechStartAt !== null,
        normalizedLevel,
      };
    },
  };
}

export function startRecordingSilenceMonitor(opts: {
  onLevel?: (level: number, speechDetected: boolean) => void;
  onAutoStop: (reason: 'silence' | 'fallback_timeout') => void;
  isBlocked?: () => boolean;
  config?: SilenceTrackerConfig;
  pollIntervalMs?: number;
}): () => void {
  const tracker = createSilenceAutoStopTracker(opts.config, Date.now());
  const intervalMs = opts.pollIntervalMs ?? 160;
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    if (opts.isBlocked?.() || isCurrentlySpeaking()) {
      return;
    }
    let metering: number | undefined;
    try {
      const status = recorder?.getStatus?.();
      metering = status?.isRecording === false ? undefined : status?.metering;
    } catch {
      metering = undefined;
    }

    const res = tracker.step(metering, Date.now());
    opts.onLevel?.(res.normalizedLevel, res.speechDetected);
    if (res.shouldStop && res.reason) {
      stopped = true;
      clearInterval(timer);
      opts.onAutoStop(res.reason);
    }
  }, intervalMs);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function startVoiceRecording(): Promise<boolean> {
  try {
    if (!recorder) {
      throw new Error('Mic not available - close and reopen Agent screen, then try again.');
    }
    const perm = await AudioModule.requestRecordingPermissionsAsync();
    if (perm.status !== 'granted') {
      throw new Error('Microphone permission denied. Allow mic in Settings to use voice.');
    }
    await AudioModule.setAudioModeAsync({
      allowsRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
    });
    await recorder.prepareToRecordAsync();
    recorder.record();
    return true;
  } catch (e: any) {
    console.log('startVoiceRecording error', e);
    throw new Error(e?.message || 'Could not start recording.');
  }
}

export async function stopVoiceRecording(): Promise<string | null> {
  try {
    if (!recorder) return null;
    await recorder.stop();
    const uri = recorder.uri;
    await AudioModule.setAudioModeAsync({ allowsRecording: false });
    return uri ?? null;
  } catch (e) {
    console.log('stopVoiceRecording error', e);
    return null;
  }
}

export async function cancelVoiceRecording(): Promise<void> {
  try {
    if (recorder) {
      await recorder.stop();
    }
  } catch {}
}

export async function transcribeAudioFile(audioUri: string): Promise<string> {
  if (!audioUri) throw new Error('No audio file to transcribe.');
  const info = await FileSystem.getInfoAsync(audioUri);
  if (!info.exists) throw new Error('Audio file not found. Try recording again.');
  // @ts-ignore
  if ((info as any).size === 0) throw new Error('Audio file is empty. Hold mic longer and try again.');
  const session = await getAuthSession();
  const token = (session as any)?.token || '';
  if (!token) throw new Error('Please log in again to use SmartStock Agent.');
  const audioBase64 = await FileSystem.readAsStringAsync(audioUri, { encoding: 'base64' as any });
  if (!audioBase64) throw new Error('Could not read audio file. Try recording again.');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${BACKEND_URL}/api/voice/transcribe`, {
      method: 'POST',
      body: JSON.stringify({ audioBase64 }),
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    clearTimeout(timeoutId);
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      throw new Error(data?.error || `Transcribe failed (${res.status}). Please type instead.`);
    }
    const text = String(data?.text || data?.transcription || '').trim();
    if (!text) throw new Error("I heard you, but couldn't make out the words. Please type it.");
    return text;
  } catch (e: any) {
    clearTimeout(timeoutId);
    if (e?.name === 'AbortError') throw new Error('Transcription timed out after 35s - check internet');
    throw e;
  }
}

export async function recordAndTranscribe(): Promise<string> {
  const uri = await stopVoiceRecording();
  if (!uri) throw new Error('No recording found.');
  return transcribeAudioFile(uri);
}

export const startRecording = startVoiceRecording;
export const stopRecording = stopVoiceRecording;
export const transcribeVoice = transcribeAudioFile;
export const sendVoiceToBackend = transcribeAudioFile;
export const transcribeRecording = transcribeAudioFile;
export const cancelRecording = cancelVoiceRecording;

export async function playRecording(audioUri: string): Promise<void> {
  if (!audioUri) return;
  try {
    await AudioModule.setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const player = createAudioPlayer(audioUri);
    player.play();
  } catch (e) {
    console.log('playRecording error', e);
  }
}

/**
 * Convert a Markdown/formatted AI response into natural spoken prose for TTS.
 * Preserves numbers, dates, currencies, measurements, SKUs, and meaningful hyphenated words.
 */
export function formatTextForSpeech(rawText: string): string {
  if (!rawText) return '';
  let text = String(rawText);

  // 1. Remove fenced code blocks (keep brief spoken summary if block is JSON/code)
  text = text.replace(/```[\s\S]*?```/g, ' ');

  // 2. Remove HTML tags & decode common entities
  text = text
    .replace(/<br\s*\/?>/gi, '. ')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, 'and')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, 'less than')
    .replace(/&gt;/gi, 'greater than')
    .replace(/&quot;/gi, '"');

  // 3. Markdown links [label](url) -> label; bare URLs -> omit raw URL noise
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]+\)/gi, '$1');
  text = text.replace(/\(\s*(?:https?:\/\/|www\.)[^\s)]+\s*\)/gi, '');
  text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '');

  // 4. Remove decorative Markdown horizontal rules / separator lines (---, ***, ___, ===, ~~~)
  text = text.replace(/^[ \t]*([-*_=`~•·—–]{2,}[ \t]*)+$/gm, ' ');

  // 5. Convert Markdown tables into spoken lines (strip separator rows and pipes)
  const lines = text.split(/\r?\n/);
  const spokenLines: string[] = [];
  for (let line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip Markdown table alignment/separator rows like | :--- | :---: | or ---|---
    if (/^\|?[\s:]*-{2,}[\s:]*(\|[\s:]*-{2,}[\s:]*)*\|?$/.test(trimmed)) {
      continue;
    }

    // Table data row: | A | B | C | -> A, B, C.
    if (trimmed.includes('|') && (trimmed.startsWith('|') || (trimmed.match(/\|/g) || []).length >= 2)) {
      const cells = trimmed
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length > 0) {
        let rowSentence = cells.join(', ');
        if (!/[.!?]$/.test(rowSentence)) rowSentence += '.';
        spokenLines.push(rowSentence);
      }
      continue;
    }

    // Strip Markdown heading markers (#, ##, ### ...)
    if (/^#{1,6}\s+/.test(trimmed)) {
      line = trimmed.replace(/^#{1,6}\s+/, '');
      if (line && !/[.!?:]$/.test(line)) line += '.';
      spokenLines.push(line);
      continue;
    }

    // Strip blockquote markers (> )
    line = trimmed.replace(/^>\s?/, '');

    // Convert bullet markers (-, *, +, •) at start of line into natural sentences
    if (/^[-*+•▪◦‣]\s+/.test(line)) {
      line = line.replace(/^[-*+•▪◦‣]\s+/, '');
      if (line && !/[.!?]$/.test(line)) line += '.';
      spokenLines.push(line);
      continue;
    }

    // Convert numbered lists "1. Item" or "1) Item" cleanly
    if (/^\d+[.)]\s+/.test(line)) {
      line = line.replace(/^(\d+)[.)]\s+/, '$1. ');
      if (line && !/[.!?]$/.test(line)) line += '.';
      spokenLines.push(line);
      continue;
    }

    spokenLines.push(line);
  }
  text = spokenLines.join(' ');

  // 6. Strip inline code backticks and Markdown emphasis (**bold**, *italic*, __bold__, ~~strike~~)
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/\*([^*\n]+)\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/(^|\s)_([^_\n]+)_(\s|[.,!?;:]|$)/g, '$1$2$3');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/[*~`]/g, '');

  // 7. Remove decorative standalone dashes / em-dashes / repeated hyphens between spaces
  // Preserve meaningful hyphenated words (best-before, real-time), SKUs (CWAY-1201), and ISO dates (2026-12-15)
  text = text.replace(/\s+[-–—]{1,}\s+/g, ', ');
  text = text.replace(/[-–—]{2,}/g, ' ');

  // 8. Handle slashes naturally without breaking dates (01/11/2026)
  text = text.replace(/\band\/or\b/gi, 'and or');
  text = text.replace(/([a-zA-Z]{2,})\/([a-zA-Z]{2,})/g, '$1 or $2');

  // 9. Strip residual emojis/decorative symbols that TTS reads awkwardly, keep currency & punctuation
  text = text.replace(/[⚠️🚨✅❌📋📦🛒💡🔍📌✨👉→←↑↓]/g, '');

  // 10. Clean whitespace and duplicate punctuation
  text = text
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.,!?;:])\1+/g, '$1')
    .replace(/,\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text;
}

export function splitSpeechChunks(text: string, maxChunkLen = 360): string[] {
  const clean = (text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxChunkLen) return [clean];

  const sentences = clean.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let current = '';

  for (const s of sentences) {
    if (!s) continue;
    if (s.length > maxChunkLen) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      // Split overly long sentence on commas or word boundaries
      const words = s.split(/\s+/);
      let part = '';
      for (const w of words) {
        if ((part + ' ' + w).trim().length > maxChunkLen) {
          if (part) chunks.push(part.trim());
          part = w;
        } else {
          part = (part ? part + ' ' : '') + w;
        }
      }
      if (part) chunks.push(part.trim());
      continue;
    }

    if ((current + ' ' + s).trim().length > maxChunkLen) {
      if (current) chunks.push(current.trim());
      current = s;
    } else {
      current = (current ? current + ' ' : '') + s;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

let activeSpeechId = 0;
let activeSpeakingFlag = false;
let activeSpeechQueue: string[] = [];
let activeSpeechResolve: (() => void) | null = null;

export interface SpeakOptions {
  language?: string;
  rate?: number;
  pitch?: number;
  alreadyFormatted?: boolean;
  onStart?: () => void;
  onDone?: () => void;
  onStopped?: () => void;
  onError?: (err: any) => void;
}

export function clearSpeechQueue(): void {
  activeSpeechId++;
  activeSpeakingFlag = false;
  activeSpeechQueue.length = 0;
  if (activeSpeechResolve) {
    const resolvePending = activeSpeechResolve;
    activeSpeechResolve = null;
    try {
      resolvePending();
    } catch {}
  }
}

export async function stopSpeaking(): Promise<void> {
  clearSpeechQueue();
  try {
    await Speech.stop();
  } catch {}
}

export function isCurrentlySpeaking(): boolean {
  return activeSpeakingFlag;
}

export async function speakText(text: string, options: SpeakOptions = {}): Promise<void> {
  const speechReady = options.alreadyFormatted ? String(text || '').trim() : formatTextForSpeech(text);
  clearSpeechQueue();
  const myId = activeSpeechId;

  try {
    await Speech.stop();
  } catch {}

  if (!speechReady) {
    activeSpeakingFlag = false;
    options.onDone?.();
    return;
  }

  const chunks = splitSpeechChunks(speechReady);
  if (chunks.length === 0) {
    activeSpeakingFlag = false;
    options.onDone?.();
    return;
  }

  activeSpeechQueue = [...chunks];
  activeSpeakingFlag = true;
  options.onStart?.();

  const language = options.language || 'en';
  const rate = options.rate ?? 0.95;
  const pitch = options.pitch ?? 1.0;

  return new Promise<void>((resolve) => {
    let settled = false;
    const settle = (cb?: () => void) => {
      if (settled) return;
      settled = true;
      if (activeSpeechResolve === stopSettle) {
        activeSpeechResolve = null;
      }
      activeSpeakingFlag = false;
      cb?.();
      resolve();
    };
    const stopSettle = () => settle(options.onStopped);
    activeSpeechResolve = stopSettle;

    const speakNext = () => {
      if (myId !== activeSpeechId || activeSpeechQueue.length === 0) {
        if (myId !== activeSpeechId) {
          settle(options.onStopped);
        } else {
          settle(options.onDone);
        }
        return;
      }
      const chunk = activeSpeechQueue.shift()!;
      try {
        Speech.speak(chunk, {
          language,
          rate,
          pitch,
          onDone: () => {
            if (myId !== activeSpeechId) {
              settle(options.onStopped);
              return;
            }
            speakNext();
          },
          onStopped: () => {
            settle(options.onStopped);
          },
          onError: (err) => {
            if (myId !== activeSpeechId) {
              settle(options.onStopped);
              return;
            }
            settle(() => options.onError?.(err));
          },
        });
      } catch (err) {
        settle(() => options.onError?.(err));
      }
    };
    speakNext();
  });
}

export type VoiceSessionState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'interrupted'
  | 'muted'
  | 'error';

const BARGE_IN_KEYWORDS = [
  'wait',
  'stop',
  'hold on',
  'hang on',
  'pause',
  'excuse me',
  'no wait',
  'actually',
  'cancel',
  'never mind',
  'nevermind',
  'repeat',
  'explain',
];

function normalizeForEchoCheck(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detect whether recognized audio during TTS playback is likely acoustic echo of the assistant's own voice.
 * Explicit barge-in phrases ("wait", "stop", "hold on", etc.) are NEVER treated as echo.
 */
export function isLikelyEcho(transcript: string, assistantSpokenText: string): boolean {
  const userNorm = normalizeForEchoCheck(transcript);
  if (!userNorm) return true;

  if (BARGE_IN_KEYWORDS.some((kw) => userNorm === kw || userNorm.startsWith(`${kw} `))) {
    return false;
  }

  const spokenNorm = normalizeForEchoCheck(assistantSpokenText);
  if (!spokenNorm) return false;

  if (userNorm.length >= 6 && spokenNorm.includes(userNorm)) {
    return true;
  }

  const spokenSet = new Set(spokenNorm.split(' ').filter((w) => w.length >= 2));
  const userWords = userNorm.split(' ').filter((w) => w.length >= 2);
  if (userWords.length === 0) return true;

  let overlap = 0;
  for (const w of userWords) {
    if (spokenSet.has(w)) overlap++;
  }
  const ratio = overlap / userWords.length;
  return userWords.length <= 6 && ratio >= 0.65;
}

/**
 * Decide whether live recognition input should trigger immediate barge-in (interruption).
 */
export function shouldTriggerBargeIn(opts: {
  transcript: string;
  assistantSpokenText: string;
  isAssistantSpeaking: boolean;
  isAssistantProcessing: boolean;
  volume?: number;
  isFinal?: boolean;
}): boolean {
  if (!opts.isAssistantSpeaking && !opts.isAssistantProcessing) return false;
  const userNorm = normalizeForEchoCheck(opts.transcript);
  if (!userNorm) return false;

  // Explicit interruption commands always interrupt immediately
  if (BARGE_IN_KEYWORDS.some((kw) => userNorm === kw || userNorm.startsWith(`${kw} `))) {
    return true;
  }

  if (opts.isAssistantSpeaking && isLikelyEcho(opts.transcript, opts.assistantSpokenText)) {
    return false;
  }

  // While speaking on loudspeaker, require either a final result, >= 2 words, or confident speech energy
  const wordCount = userNorm.split(' ').filter(Boolean).length;
  if (opts.isFinal) return wordCount >= 1 && userNorm.length >= 2;
  if (wordCount >= 2 && userNorm.length >= 6) return true;
  if (opts.volume !== undefined && opts.volume >= 2.0 && userNorm.length >= 4) return true;
  return false;
}

/**
 * Bound conversation history sent to the AI backend so follow-ups keep context without unbounded token growth.
 */
export function trimConversationHistory<T extends { role: string; text: string }>(
  msgs: T[],
  maxTurns = 10,
  maxChars = 4500
): { role: 'user' | 'assistant'; content: string }[] {
  if (!Array.isArray(msgs)) return [];
  const mapped = msgs
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .slice(-maxTurns)
    .map((m) => ({
      role: (m.role === 'agent' || m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: m.text.trim().slice(0, 1200),
    }));

  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  let total = 0;
  for (let i = mapped.length - 1; i >= 0; i--) {
    if (total + mapped[i].content.length > maxChars && out.length > 0) break;
    total += mapped[i].content.length;
    out.unshift(mapped[i]);
  }
  return out;
}

export function isSpeechRecognitionAvailable(): boolean {
  try {
    const mod = getSpeechRecognitionModule();
    return !!mod && typeof mod.start === 'function' && !!mod.isRecognitionAvailable?.();
  } catch {
    return false;
  }
}

export async function requestSpeechRecognitionPermissions(): Promise<boolean> {
  try {
    const mod = getSpeechRecognitionModule();
    if (!mod?.requestPermissionsAsync) {
      const perm = await AudioModule.requestRecordingPermissionsAsync();
      return perm.status === 'granted';
    }
    const res = await mod.requestPermissionsAsync();
    return !!res?.granted;
  } catch {
    return false;
  }
}

export async function configureVoiceChatAudioMode(active: boolean): Promise<void> {
  try {
    await AudioModule.setAudioModeAsync({
      allowsRecording: active,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: active ? 'duckOthers' : 'mixWithOthers',
    });
  } catch {}
}

export function startNativeSpeechRecognition(lang = 'en-US'): boolean {
  try {
    const mod = getSpeechRecognitionModule();
    if (!mod || typeof mod.start !== 'function') {
      return false;
    }
    mod.start({
      lang,
      interimResults: true,
      continuous: true,
      addsPunctuation: true,
      iosVoiceProcessingEnabled: true,
      iosCategory: {
        category: 'playAndRecord',
        categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
        mode: 'voiceChat',
      },
      volumeChangeEventOptions: {
        enabled: true,
        intervalMillis: 160,
      },
    });
    return true;
  } catch {
    return false;
  }
}

export function stopNativeSpeechRecognition(): void {
  try {
    getSpeechRecognitionModule()?.stop?.();
  } catch {}
}

export function abortNativeSpeechRecognition(): void {
  try {
    getSpeechRecognitionModule()?.abort?.();
  } catch {}
}