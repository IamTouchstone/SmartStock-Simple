import { useEffect, useRef } from 'react';
import * as FileSystem from 'expo-file-system/legacy';
import { useAudioRecorder, RecordingPresets, setAudioModeAsync, requestRecordingPermissionsAsync, createAudioPlayer } from 'expo-audio';
import { getAuthSession } from './inventoryService';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

let currentRecorder: any = null;
let lastUri: string | null = null;

export function useVoiceService() {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const ref = useRef(recorder);
  ref.current = recorder;

  useEffect(() => {
    currentRecorder = recorder;
    return () => { currentRecorder = null; };
  }, [recorder]);

  useEffect(() => {
    (async () => {
      try {
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      } catch (e) { console.log('setAudioMode error:', e); }
    })();
  }, []);
}

export const startRecording = async (): Promise<void> => {
  const rec: any = currentRecorder;
  if (!rec) throw new Error('Voice recorder not ready - open Agent again.');
  try {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) throw new Error('Mic permission denied. Allow mic in phone Settings.');
    await rec.prepareToRecordAsync(RecordingPresets.HIGH_QUALITY);
    await rec.record();
    console.log('VOICE started recording');
  } catch (e: any) {
    console.log('startRecording error:', e?.message);
    throw e;
  }
};

export const stopRecording = async (): Promise<string | null> => {
  if (!currentRecorder) return lastUri;
  try {
    await currentRecorder.stop();
    await new Promise(r => setTimeout(r, 150));
    const anyRec: any = currentRecorder;
    const uri = anyRec.uri ?? anyRec.getStatus?.()?.uri ?? anyRec._uri ?? lastUri;
    console.log('VOICE stopRecording uri:', uri);
    lastUri = uri ?? null;
    return lastUri;
  } catch (e) {
    console.log('stopRecording error:', e);
    return lastUri;
  }
};

export const playRecording = async (uri?: string | null): Promise<void> => {
  const toPlay = uri || lastUri;
  if (!toPlay) throw new Error('No recording to play.');
  try {
    const player = createAudioPlayer({ uri: toPlay });
    player.play();
  } catch (e: any) {
    console.log('playRecording error:', e?.message);
    throw e;
  }
};

export const transcribeRecording = async (uri: string): Promise<string | null> => {
  console.log('VOICE transcribe start, uri:', uri);

  const info: any = await FileSystem.getInfoAsync(uri).catch(() => null);
  console.log('VOICE file size:', info?.size);
  if (!info?.exists || !info?.size) throw new Error('Recording file is empty - speak for 2-3 seconds, not a quick tap.');

  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' as any });
  console.log('VOICE base64 length:', base64.length);
  if (!base64 || base64.length < 1000) throw new Error('Recording too short - hold mic, speak a full sentence, then tap again.');

  // Backend holds Gemini/Groq keys. Phone never calls Google directly.
  const { token } = await getAuthSession();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${BACKEND_URL}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ audioBase64: base64 }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Transcription failed (${res.status})`);
    const out = String(data?.text || data?.transcription || '').trim();
    if (!out) throw new Error('Transcription returned empty - speak for 2-3 seconds, not a quick tap.');
    return out;
  } catch (e: any) {
    clearTimeout(timeout);
    if (e?.name === 'AbortError') throw new Error('Transcription timed out after 30s');
    console.log('VOICE transcribe error:', e?.message || e);
    throw e;
  }
};