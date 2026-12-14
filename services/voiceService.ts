// services/voiceService.ts - Voice recording + transcription
// SDK 54 FIX: expo-file-system removed getInfoAsync / readAsStringAsync
// Must import legacy API: 'expo-file-system/legacy'
// Recorder fix: use useAudioRecorder(), NOT new AudioRecorder()
import { useEffect } from 'react';
import { AudioModule, useAudioRecorder, RecordingPresets } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';
import { BACKEND_URL, getAuthSession } from './inventoryService';

let recorder: ReturnType<typeof useAudioRecorder> | null = null;

export function useVoiceService() {
  const hookRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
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

export async function speakText(_text: string): Promise<void> {
  return;
}