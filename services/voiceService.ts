// services/voiceService.ts - Voice recording + transcription
// Migrated from expo-av (deprecated, crashes on New Architecture) to expo-audio
// Server route is POST /api/voice/transcribe
// Server expects JSON { audioBase64 } + Authorization: Bearer <token>
// Server returns { ok: true, text, transcription }
import { useEffect } from 'react';
import { AudioModule, AudioRecorder, RecordingPresets } from 'expo-audio';
import * as FileSystem from 'expo-file-system';
import { BACKEND_URL, getAuthSession } from './inventoryService';

let recorder: AudioRecorder | null = null;

// Hook used by AgentScreen: useVoiceService() - prepares audio mode, cleans up on unmount
export function useVoiceService() {
  useEffect(() => {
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
  }, []);
  return {};
}

export async function startVoiceRecording(): Promise<boolean> {
  try {
    const perm = await AudioModule.requestRecordingPermissionsAsync();
    if (perm.status !== 'granted') {
      throw new Error('Microphone permission denied. Allow mic in Settings to use voice.');
    }
    await AudioModule.setAudioModeAsync({
      allowsRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
    });
    // Clean up any old recorder
    if (recorder) {
      try { await recorder.stop(); } catch {}
      recorder = null;
    }
    recorder = new AudioRecorder(RecordingPresets.HIGH_QUALITY);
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
    recorder = null;
    await AudioModule.setAudioModeAsync({ allowsRecording: false });
    return uri ?? null;
  } catch (e) {
    console.log('stopVoiceRecording error', e);
    recorder = null;
    return null;
  }
}

export async function cancelVoiceRecording(): Promise<void> {
  try {
    if (recorder) {
      await recorder.stop();
      recorder = null;
    }
  } catch {}
}

function getMimeFromUri(uri: string): string {
  const lower = uri.toLowerCase();
  if (lower.endsWith('.m4a')) return 'audio/m4a';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.caf')) return 'audio/x-caf';
  return 'audio/m4a';
}

// Core transcribe - reads file as base64, POSTs JSON to /api/voice/transcribe with Bearer token
export async function transcribeAudioFile(audioUri: string): Promise<string> {
  if (!audioUri) throw new Error('No audio file to transcribe.');
  const info = await FileSystem.getInfoAsync(audioUri);
  if (!info.exists) throw new Error('Audio file not found. Try recording again.');
  // @ts-ignore - fileInfo.size exists on FileInfo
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

// Helper used by Agent screen: record -> stop -> transcribe in one call
export async function recordAndTranscribe(): Promise<string> {
  const uri = await stopVoiceRecording();
  if (!uri) throw new Error('No recording found.');
  return transcribeAudioFile(uri);
}

// Aliases - these are the exact names app/(tabs)/agent.tsx imports.
export const startRecording = startVoiceRecording;
export const stopRecording = stopVoiceRecording;
export const transcribeVoice = transcribeAudioFile;
export const sendVoiceToBackend = transcribeAudioFile;
export const transcribeRecording = transcribeAudioFile;
export const cancelRecording = cancelVoiceRecording;

export async function speakText(_text: string): Promise<void> {
  return;
}