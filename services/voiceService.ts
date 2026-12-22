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
    // In Expo Go (storeClient), custom native modules like ExpoSpeechRecognition are not bundled.
    // Skip requiring expo-speech-recognition so requireNativeModule never throws an uncaught RedBox error.
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const Constants = require('expo-constants')?.default;
      if (Constants?.executionEnvironment === 'storeClient' || Constants?.appOwnership === 'expo') {
        cachedSpeechRecognitionModule = null;
        return null;
      }
    } catch {}
    // Also check expo-modules-core's optional native module lookup before loading the package entry point.
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const core = require('expo-modules-core');
      if (typeof core?.requireOptionalNativeModule === 'function') {
        const nativeMod = core.requireOptionalNativeModule('ExpoSpeechRecognition');
        if (!nativeMod) {
          cachedSpeechRecognitionModule = null;
          return null;
        }
      }
    } catch {}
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

export const AUDIO_SESSION_CAPABILITIES = {
  sampleRate: 16000,
  channelCount: 1,
  bitRate: 32000,
  androidAudioSource: 'voice_communication',
  iosVoiceProcessingEnabled: true,
  sdkLimitationNote:
    'Expo SDK 58 AudioMode (setAudioModeAsync) exposes allowsRecording, playsInSilentMode, shouldPlayInBackground, interruptionMode, shouldRouteThroughEarpiece, and allowsBackgroundRecording; echoCancellation, noiseSuppression, autoGainControl, channelCount=1, and sampleRate=16000 are applied via RecordingOptions (Android audioSource="voice_communication") and expo-speech-recognition iosVoiceProcessingEnabled + mode="voiceChat".',
} as const;

export const VOICE_RECORDING_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: {
    outputFormat: 'mpeg4' as const,
    audioEncoder: 'aac' as const,
    sampleRate: 16000,
    audioSource: 'voice_communication' as const,
  },
  ios: {
    ...RecordingPresets.HIGH_QUALITY.ios,
    sampleRate: 16000,
    audioQuality: 96,
  },
  web: {
    mimeType: 'audio/webm',
    bitsPerSecond: 32000,
  },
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
          interruptionMode: 'duckOthers',
          shouldRouteThroughEarpiece: false,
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

export interface PcmFrameVadAnalysis {
  frameDb: number;
  rms: number;
  zcr: number;
  voiceBandRatio: number;
  tonalConcentration: number;
  snrDb: number;
  confidence: number;
  isSpeechCandidate: boolean;
  classification: 'silence' | 'wind_or_rumble' | 'tonal_horn' | 'hiss' | 'speech';
}

function computeVoiceBandSpectrum512(samples: Float32Array, startOffset: number): {
  lowPower: number;
  voicePower: number;
  highPower: number;
  tonalConcentration: number;
} {
  const N = 512;
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const available = samples.length;

  for (let i = 0; i < N; i++) {
    const idx = (startOffset + i) % available;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    re[i] = samples[idx] * hann;
  }

  // Iterative radix-2 Cooley-Tukey FFT
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
  }

  for (let len = 2; len <= N; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }

  // At 16kHz / 512, bin width is 31.25 Hz: bins 1..9 = <300Hz, bins 10..108 = 300-3400Hz, bins 109..255 = >3400Hz
  const mag = new Float32Array(N / 2);
  let lowPower = 0;
  let voicePower = 0;
  let highPower = 0;
  let peakBin = 10;
  let peakVal = 0;

  for (let k = 1; k < N / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    mag[k] = p;
    if (k <= 9) {
      lowPower += p;
    } else if (k <= 108) {
      voicePower += p;
      if (p > peakVal) {
        peakVal = p;
        peakBin = k;
      }
    } else {
      highPower += p;
    }
  }

  // Sum peak + direct neighbors [k-1..k+1] to handle spectral leakage across bins
  const peakBand =
    (mag[peakBin - 1] || 0) + mag[peakBin] + (peakBin + 1 <= 108 ? mag[peakBin + 1] : 0);
  const tonalConcentration = peakBand / (voicePower + 1e-12);

  return { lowPower, voicePower, highPower, tonalConcentration };
}

/**
 * Analyze one 100ms mono PCM frame using adaptive energy + 512-pt Hann FFT 300-3400Hz voice band
 * + tonal horn rejection + zero-crossing rate (works in Expo Go / Hermes with zero WASM/native deps).
 */
export function analyzePcmFrame(
  rawSamples: ArrayLike<number>,
  sampleRate = 16000,
  adaptiveFloorDb = -50
): PcmFrameVadAnalysis {
  const n = rawSamples?.length || 0;
  if (n < 32) {
    return {
      frameDb: -160,
      rms: 0,
      zcr: 0,
      voiceBandRatio: 0,
      tonalConcentration: 0,
      snrDb: 0,
      confidence: 0,
      isSpeechCandidate: false,
      classification: 'silence',
    };
  }

  let mean = 0;
  for (let i = 0; i < n; i++) mean += Number(rawSamples[i]) || 0;
  mean /= n;

  // Normalize int16-range arrays if values exceed [-1.5, 1.5]
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.abs((Number(rawSamples[i]) || 0) - mean);
    if (v > peak) peak = v;
  }
  const scale = peak > 1.5 ? 1 / 32768 : 1;

  const dcRemoved = new Float32Array(n);
  let sumSq = 0;
  let zeroCrossings = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const x = ((Number(rawSamples[i]) || 0) - mean) * scale;
    dcRemoved[i] = x;
    sumSq += x * x;
    if (i > 0 && ((prev >= 0 && x < 0) || (prev < 0 && x >= 0))) {
      zeroCrossings++;
    }
    prev = x;
  }

  const rms = Math.sqrt(sumSq / n);
  const frameDb = 20 * Math.log10(Math.max(rms, 1e-6));
  const zcr = zeroCrossings / (n - 1);
  const snrDb = frameDb - adaptiveFloorDb;

  const s1 = computeVoiceBandSpectrum512(dcRemoved, 0);
  const s2 = computeVoiceBandSpectrum512(dcRemoved, Math.max(0, Math.floor((n - 512) / 2)));
  const lowPower = (s1.lowPower + s2.lowPower) * 0.5;
  const voicePower = (s1.voicePower + s2.voicePower) * 0.5;
  const highPower = (s1.highPower + s2.highPower) * 0.5;
  const tonalConcentration = (s1.tonalConcentration + s2.tonalConcentration) * 0.5;

  const totalSpec = lowPower + voicePower + highPower + 1e-12;
  const voiceBandRatio = voicePower / totalSpec;

  if (snrDb < 7.5 || frameDb < -52) {
    return { frameDb, rms, zcr, voiceBandRatio, tonalConcentration, snrDb, confidence: 0, isSpeechCandidate: false, classification: 'silence' };
  }

  if (voiceBandRatio < 0.42 || zcr < 0.02) {
    return {
      frameDb,
      rms,
      zcr,
      voiceBandRatio,
      tonalConcentration,
      snrDb,
      confidence: 0.1,
      isSpeechCandidate: false,
      classification: lowPower >= highPower ? 'wind_or_rumble' : 'hiss',
    };
  }

  if (zcr > 0.46) {
    return { frameDb, rms, zcr, voiceBandRatio, tonalConcentration, snrDb, confidence: 0.15, isSpeechCandidate: false, classification: 'hiss' };
  }

  if (tonalConcentration > 0.72) {
    return { frameDb, rms, zcr, voiceBandRatio, tonalConcentration, snrDb, confidence: 0.2, isSpeechCandidate: false, classification: 'tonal_horn' };
  }

  const snrScore = Math.max(0, Math.min(1, (snrDb - 5) / 14));
  const bandScore = Math.max(0, Math.min(1, (voiceBandRatio - 0.35) / 0.45));
  const spreadScore = Math.max(0, Math.min(1, (0.85 - tonalConcentration) / 0.5));
  const confidence = Number((0.45 * snrScore + 0.35 * bandScore + 0.2 * spreadScore).toFixed(3));

  return {
    frameDb,
    rms,
    zcr,
    voiceBandRatio,
    tonalConcentration,
    snrDb,
    confidence,
    isSpeechCandidate: confidence >= 0.5,
    classification: confidence >= 0.5 ? 'speech' : 'silence',
  };
}

export interface SilenceTrackerConfig {
  silenceThresholdDb?: number;
  initialNoiseFloorDb?: number;
  minSnrDb?: number;
  minSpeechOnsetMs?: number;
  minSpeechMs?: number;
  silenceDurationMs?: number;
  pauseHintMs?: number;
  noSpeechFallbackMs?: number;
}

export interface SilenceStepResult {
  shouldStop: boolean;
  reason: 'silence' | 'fallback_timeout' | null;
  speechDetected: boolean;
  vadConfirmedSpeech: boolean;
  isSpeechFrame: boolean;
  isPaused: boolean;
  vadConfidence: number;
  noiseFloorDb: number;
  speechDurationMs: number;
  normalizedLevel: number;
}

export function createRoadNoiseAdaptiveVAD(
  config: SilenceTrackerConfig = {},
  startedAt = Date.now()
) {
  const minSnrDb = config.minSnrDb ?? 8;
  const minSpeechOnsetMs = config.minSpeechOnsetMs ?? 400;
  const minSpeechMs = config.minSpeechMs ?? 1000;
  const silenceDurationMs = config.silenceDurationMs ?? 800;
  const pauseHintMs = config.pauseHintMs ?? 350;
  const noSpeechFallbackMs = config.noSpeechFallbackMs ?? 10000;

  let noiseFloorDb = config.initialNoiseFloorDb ?? -48;
  let candidateStartAt: number | null = null;
  let consecutiveNoiseFrames = 0;
  let vadConfirmedSpeech = false;
  let speechStartAt: number | null = null;
  let lastSpeechAt: number | null = null;
  const recentLevels: number[] = [];

  const updateWindowStdDev = (db: number): number => {
    recentLevels.push(db);
    if (recentLevels.length > 8) recentLevels.shift();
    if (recentLevels.length < 3) return 0;
    const avg = recentLevels.reduce((a, b) => a + b, 0) / recentLevels.length;
    const variance = recentLevels.reduce((a, b) => a + (b - avg) * (b - avg), 0) / recentLevels.length;
    return Math.sqrt(variance);
  };

  const evaluateFrame = (
    input: { pcm?: ArrayLike<number>; sampleRate?: number; metering?: number | null },
    now = Date.now()
  ): SilenceStepResult => {
    let frameDb: number | undefined;
    let isCandidate = false;
    let vadConfidence = 0;

    if (input.pcm && input.pcm.length >= 32) {
      const pcmRes = analyzePcmFrame(input.pcm, input.sampleRate ?? 16000, noiseFloorDb);
      frameDb = pcmRes.frameDb;
      isCandidate = pcmRes.isSpeechCandidate;
      vadConfidence = pcmRes.confidence;
    } else if (typeof input.metering === 'number' && Number.isFinite(input.metering)) {
      frameDb = input.metering;
      const windowStdDev = updateWindowStdDev(frameDb);
      const effectiveFloor =
        typeof config.silenceThresholdDb === 'number'
          ? Math.max(noiseFloorDb, config.silenceThresholdDb - minSnrDb)
          : noiseFloorDb;
      const snr = frameDb - effectiveFloor;
      // Reject flat constant road drone (steady loud ambient energy with almost no syllabic modulation once window fills)
      const isFlatRoadDrone = recentLevels.length >= 6 && windowStdDev < 1.1 && snr < 16;
      isCandidate = snr >= minSnrDb && !isFlatRoadDrone && frameDb > -48;
      vadConfidence = isCandidate ? Math.max(0.55, Math.min(1, snr / 18)) : Math.max(0, Math.min(0.4, snr / 20));
    }

    const normalizedLevel =
      typeof frameDb === 'number' ? Math.max(0, Math.min(1, (frameDb + 60) / 60)) : 0;

    // Adapt road-noise floor only on non-speech frames so user speech never pushes up the threshold
    if (typeof frameDb === 'number' && Number.isFinite(frameDb) && !isCandidate) {
      const clampedFrame = Math.max(-62, Math.min(-16, frameDb));
      const alpha = clampedFrame < noiseFloorDb ? 0.18 : 0.08;
      noiseFloorDb = noiseFloorDb + alpha * (clampedFrame - noiseFloorDb);
    }

    if (isCandidate) {
      consecutiveNoiseFrames = 0;
      if (candidateStartAt === null) {
        candidateStartAt = now;
      }
      if (!vadConfirmedSpeech && now - candidateStartAt >= minSpeechOnsetMs) {
        vadConfirmedSpeech = true;
        speechStartAt = candidateStartAt;
      }
      if (vadConfirmedSpeech) {
        lastSpeechAt = now;
      }
    } else {
      consecutiveNoiseFrames++;
      // Allow 1 brief 100ms consonant/dip gap inside onset window, reset if noise persists >= 2 frames
      if (!vadConfirmedSpeech && consecutiveNoiseFrames >= 2) {
        candidateStartAt = null;
      }
    }

    const speechDurationMs =
      vadConfirmedSpeech && speechStartAt !== null && lastSpeechAt !== null
        ? Math.max(0, lastSpeechAt - speechStartAt)
        : 0;
    const silenceElapsedMs =
      vadConfirmedSpeech && lastSpeechAt !== null ? Math.max(0, now - lastSpeechAt) : 0;
    const isPaused =
      vadConfirmedSpeech &&
      speechDurationMs >= minSpeechMs &&
      silenceElapsedMs >= pauseHintMs &&
      silenceElapsedMs < silenceDurationMs;

    if (
      vadConfirmedSpeech &&
      speechStartAt !== null &&
      lastSpeechAt !== null &&
      speechDurationMs >= minSpeechMs &&
      silenceElapsedMs >= silenceDurationMs
    ) {
      return {
        shouldStop: true,
        reason: 'silence',
        speechDetected: true,
        vadConfirmedSpeech: true,
        isSpeechFrame: isCandidate,
        isPaused: false,
        vadConfidence,
        noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
        speechDurationMs,
        normalizedLevel,
      };
    }

    if (!vadConfirmedSpeech && now - startedAt >= noSpeechFallbackMs) {
      return {
        shouldStop: true,
        reason: 'fallback_timeout',
        speechDetected: false,
        vadConfirmedSpeech: false,
        isSpeechFrame: isCandidate,
        isPaused: false,
        vadConfidence,
        noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
        speechDurationMs: 0,
        normalizedLevel,
      };
    }

    return {
      shouldStop: false,
      reason: null,
      speechDetected: vadConfirmedSpeech,
      vadConfirmedSpeech,
      isSpeechFrame: isCandidate,
      isPaused,
      vadConfidence,
      noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
      speechDurationMs,
      normalizedLevel,
    };
  };

  return {
    stepPcm(samples: ArrayLike<number>, sampleRate = 16000, now = Date.now()): SilenceStepResult {
      return evaluateFrame({ pcm: samples, sampleRate }, now);
    },
    stepMetering(metering: number | undefined | null, now = Date.now()): SilenceStepResult {
      return evaluateFrame({ metering }, now);
    },
    step(meteringOrFrame: number | { pcm?: ArrayLike<number>; metering?: number | null; sampleRate?: number } | undefined | null, now = Date.now()): SilenceStepResult {
      if (typeof meteringOrFrame === 'number') {
        return evaluateFrame({ metering: meteringOrFrame }, now);
      }
      if (meteringOrFrame == null) {
        return evaluateFrame({ metering: undefined }, now);
      }
      return evaluateFrame(meteringOrFrame, now);
    },
  };
}

export function createSilenceAutoStopTracker(
  config: SilenceTrackerConfig = {},
  startedAt = Date.now()
) {
  return createRoadNoiseAdaptiveVAD(config, startedAt);
}

export function startRecordingSilenceMonitor(opts: {
  onLevel?: (level: number, speechDetected: boolean, vadStatus?: SilenceStepResult) => void;
  onAutoStop: (reason: 'silence' | 'fallback_timeout', vadStatus?: SilenceStepResult) => void;
  isBlocked?: () => boolean;
  config?: SilenceTrackerConfig;
  pollIntervalMs?: number;
}): () => void {
  const tracker = createRoadNoiseAdaptiveVAD(opts.config, Date.now());
  const intervalMs = opts.pollIntervalMs ?? 100;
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

    const res = tracker.stepMetering(metering, Date.now());
    opts.onLevel?.(res.normalizedLevel, res.vadConfirmedSpeech, res);
    if (res.shouldStop && res.reason) {
      stopped = true;
      clearInterval(timer);
      opts.onAutoStop(res.reason, res);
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
      interruptionMode: 'duckOthers',
      shouldRouteThroughEarpiece: false,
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
let currentSpokenChunk = '';

export interface SpeakOptions {
  language?: string;
  rate?: number;
  pitch?: number;
  alreadyFormatted?: boolean;
  onStart?: () => void;
  onChunkStart?: (chunk: string) => void;
  onDone?: () => void;
  onStopped?: () => void;
  onError?: (err: any) => void;
}

export function getCurrentSpokenChunk(): string {
  return currentSpokenChunk;
}

export function clearSpeechQueue(): void {
  activeSpeechId++;
  activeSpeakingFlag = false;
  currentSpokenChunk = '';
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
      currentSpokenChunk = chunk;
      options.onChunkStart?.(chunk);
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
  'cancel',
  'never mind',
  'nevermind',
];

function normalizeForEchoCheck(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getEchoOverlapRatio(transcript: string, assistantSpokenText: string): number {
  const userNorm = normalizeForEchoCheck(transcript);
  const spokenNorm = normalizeForEchoCheck(assistantSpokenText);
  if (!userNorm || !spokenNorm) return 0;

  if (userNorm.length >= 6 && spokenNorm.includes(userNorm)) {
    return 1;
  }

  const spokenSet = new Set(spokenNorm.split(' ').filter((w) => w.length >= 2));
  const userWords = userNorm.split(' ').filter((w) => w.length >= 2);
  if (userWords.length === 0) return 0;

  let overlap = 0;
  for (const w of userWords) {
    if (spokenSet.has(w)) overlap++;
  }
  return overlap / userWords.length;
}

/**
 * Detect whether recognized audio during TTS playback is likely acoustic echo of the assistant's own voice.
 * Rejects when word overlap with current TTS chunk/reply is >= 80% (or exact substring match >= 6 chars).
 * Explicit barge-in phrases ("wait", "stop", "hold on", etc.) are never suppressed as echo.
 */
export function isLikelyEcho(transcript: string, assistantSpokenText: string): boolean {
  const userNorm = normalizeForEchoCheck(transcript);
  if (!userNorm) return true;

  if (BARGE_IN_KEYWORDS.some((kw) => userNorm === kw || userNorm.startsWith(`${kw} `))) {
    return false;
  }

  const spokenNorm = normalizeForEchoCheck(assistantSpokenText);
  if (!spokenNorm) return false;

  return getEchoOverlapRatio(userNorm, spokenNorm) >= 0.8;
}

/**
 * Decide whether live voice input should trigger barge-in (interruption) on a noisy road:
 * - Requires 1.0s grace period after TTS speaking starts (when speakingStartedAt is given)
 * - Rejects immediately if VAD has NOT confirmed human speech (vadConfirmed === false), even for keywords
 * - Requires confidence >= 0.6 (when supplied >= 0)
 * - Explicit keywords ("wait", "stop", "hold on", etc.) interrupt immediately once VAD + confidence pass
 * - Non-keyword speech requires VAD confirmation + duration >= 800ms + confidence >= 0.6 + <80% echo overlap
 */
export function shouldTriggerBargeIn(opts: {
  transcript: string;
  assistantSpokenText: string;
  currentTtsChunk?: string;
  isAssistantSpeaking: boolean;
  isAssistantProcessing: boolean;
  volume?: number;
  isFinal?: boolean;
  vadConfirmed?: boolean;
  speechDurationMs?: number;
  confidence?: number;
  speakingStartedAt?: number;
  now?: number;
}): boolean {
  if (!opts.isAssistantSpeaking && !opts.isAssistantProcessing) return false;
  const userNorm = normalizeForEchoCheck(opts.transcript);
  if (!userNorm) return false;

  // 1.0s grace period after TTS starts so initial speaker output doesn't self-interrupt
  if (opts.isAssistantSpeaking && typeof opts.speakingStartedAt === 'number') {
    const elapsedSinceSpeak = (opts.now ?? Date.now()) - opts.speakingStartedAt;
    if (elapsedSinceSpeak < 1000) return false;
  }

  // Must be VAD-confirmed human voice when VAD status is known — never interrupt on road noise/horn/wind
  if (opts.vadConfirmed === false) {
    return false;
  }

  // Confidence gate >= 0.6 when confidence score is supplied (0..1)
  if (typeof opts.confidence === 'number' && opts.confidence >= 0 && opts.confidence < 0.6) {
    return false;
  }

  // Explicit interruption commands ("wait", "stop", "hold on") interrupt immediately once VAD + confidence pass
  if (BARGE_IN_KEYWORDS.some((kw) => userNorm === kw || userNorm.startsWith(`${kw} `))) {
    return true;
  }

  // Reject echo against current TTS chunk and full spoken reply (overlap >= 80%)
  const echoTarget = opts.currentTtsChunk || opts.assistantSpokenText;
  if (
    opts.isAssistantSpeaking &&
    (isLikelyEcho(opts.transcript, echoTarget) || isLikelyEcho(opts.transcript, opts.assistantSpokenText))
  ) {
    return false;
  }

  // Non-keyword speech barge-in requires VAD confirmation + duration >= 800ms + confidence >= 0.6
  const wordCount = userNorm.split(' ').filter(Boolean).length;
  const hasDuration = typeof opts.speechDurationMs === 'number' ? opts.speechDurationMs >= 800 : !!opts.isFinal;
  const hasConfidence = typeof opts.confidence === 'number' ? opts.confidence >= 0.6 : opts.vadConfirmed === true;
  if (opts.vadConfirmed !== true) return false;
  if (!hasDuration || !hasConfidence) return false;
  return wordCount >= 2 && userNorm.length >= 6;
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
    // Note: Expo SDK 58 AudioMode does not expose echoCancellation/noiseSuppression/autoGainControl/
    // channelCount/sampleRate directly; those are applied via VOICE_RECORDING_OPTIONS (16kHz mono +
    // Android audioSource='voice_communication') and expo-speech-recognition iosVoiceProcessingEnabled.
    await AudioModule.setAudioModeAsync({
      allowsRecording: active,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: active ? 'duckOthers' : 'mixWithOthers',
      shouldRouteThroughEarpiece: false,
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
        intervalMillis: 100,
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