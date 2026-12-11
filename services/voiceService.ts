// services/voiceService.ts - Voice recording + transcription
// FIXED to match real server contract in backend/server.js:
// Server route is POST /api/voice/transcribe (NOT /api/transcribe)
// Server expects JSON { audioBase64 } + Authorization: Bearer <token> (NOT FormData / multipart)
// Server returns { ok: true, text, transcription }
// Agent (app/(tabs)/agent.tsx) imports: startRecording, stopRecording, transcribeRecording, useVoiceService
// This file now exports all 4. No FormData is used anywhere - that was the cause of
// "Unsupported FormDataPart implementation" on Android.
import { useEffect } from 'react';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import { BACKEND_URL, getAuthSession } from './inventoryService';

let recording: Audio.Recording | null = null;

// Hook used by AgentScreen: useVoiceService() - prepares audio mode, cleans up on unmount
export function useVoiceService() {
  useEffect(() => {
    (async () => {
      try {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: true,
          playsInSilentModeIOS: true,
          staysActiveInBackground: false,
        });
      } catch {}
    })();
    return () => {
      if (recording) {
        recording.stopAndUnloadAsync().catch(() => {});
        recording = null;
      }
    };
  }, []);
  return {};
}

export async function startVoiceRecording(): Promise<boolean> {
  try {
    const perm = await Audio.requestPermissionsAsync();
    if (perm.status !== 'granted') {
      throw new Error('Microphone permission denied. Allow mic in Settings to use voice.');
    }
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: false,
    });
    // Clean up any old recording
    if (recording) {
      try { await recording.stopAndUnloadAsync(); } catch {}
      recording = null;
    }
    recording = new Audio.Recording();
    await recording.prepareToRecordAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
    await recording.startAsync();
    return true;
  } catch (e: any) {
    console.log('startVoiceRecording error', e);
    throw new Error(e?.message || 'Could not start recording.');
  }
}

export async function stopVoiceRecording(): Promise<string | null> {
  try {
    if (!recording) return null;
    await recording.stopAndUnloadAsync();
    const uri = recording.getURI();
    recording = null;
    await Audio.setAudioModeAsync({ allowsRecordingIOS: false });
    return uri;
  } catch (e) {
    console.log('stopVoiceRecording error', e);
    recording = null;
    return null;
  }
}

export async function cancelVoiceRecording(): Promise<void> {
  try {
    if (recording) {
      await recording.stopAndUnloadAsync();
      recording = null;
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
// This matches backend/server.js exactly. No FormData, no multipart, no manual Content-Type boundary.
export async function transcribeAudioFile(audioUri: string): Promise<string> {
  if (!audioUri) throw new Error('No audio file to transcribe.');
  const info = await FileSystem.getInfoAsync(audioUri);
  if (!info.exists) throw new Error('Audio file not found. Try recording again.');
  // @ts-ignore - fileInfo.size exists on FileInfo
  if ((info as any).size === 0) throw new Error('Audio file is empty. Hold mic longer and try again.');

  // Auth - server calls verifyUser(req) which requires Bearer token
  const session = await getAuthSession();
  const token = (session as any)?.token || '';
  if (!token) throw new Error('Please log in again to use SmartStock Agent.');

  // Convert audio file to base64 - server does Buffer.from(audioBase64, 'base64')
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
// Previously transcribeRecording and useVoiceService did NOT exist, so Agent crashed.
// Now they exist and point to the fixed implementation above.
export const startRecording = startVoiceRecording;
export const stopRecording = stopVoiceRecording;
export const transcribeVoice = transcribeAudioFile;
export const sendVoiceToBackend = transcribeAudioFile;
export const transcribeRecording = transcribeAudioFile;
export const cancelRecording = cancelVoiceRecording;

export async function speakText(_text: string): Promise<void> {
  // Placeholder - TTS is handled elsewhere if you use expo-speech
  // Keep this so imports don't break
  return;
}