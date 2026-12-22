import React, { useState, useRef, useCallback, useEffect } from 'react';
import { View, Text, TextInput, TouchableOpacity, Pressable, ScrollView, StyleSheet, Alert, ActivityIndicator, Modal, Image, Linking, AppState, KeyboardAvoidingView, Platform, Keyboard, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { CameraView, useCameraPermissions } from 'expo-camera';
import {
  startRecording,
  stopRecording,
  cancelRecording,
  transcribeRecording,
  useVoiceService,
  speakText,
  stopSpeaking,
  formatTextForSpeech,
  getCurrentSpokenChunk,
  SilenceStepResult,
  VoiceSessionState,
  shouldTriggerBargeIn,
  trimConversationHistory,
  isSpeechRecognitionAvailable,
  requestSpeechRecognitionPermissions,
  configureVoiceChatAudioMode,
  startNativeSpeechRecognition,
  stopNativeSpeechRecognition,
  abortNativeSpeechRecognition,
  useSpeechRecognitionEvent,
  startRecordingSilenceMonitor,
  isCurrentlySpeaking,
} from '../../services/voiceService';
import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useRouter, useFocusEffect } from 'expo-router';
import { addProduct, generateUniqueBarcode, getAuthSession, getInventory, getInventoryLocalOnly, uploadProductImagesToStorage } from '../../services/inventoryService';
import { recordExpiry } from '../../services/expiryHistoryService';
import {
  getActiveConversationId,
  setActiveConversationId,
  listConversations,
  loadConversationMessages,
  saveConversationMessagesLocal,
  syncPendingConversation,
  syncAllPendingConversations,
  renameConversation,
  deleteConversation,
  listMemories,
  addMemory,
  deleteMemory,
  AgentConversationSummary,
  AgentMemoryItem,
  MessageSyncStatus,
} from '../../services/agentMemoryService';

type WebSource = { title: string; url: string };
type Msg = { role: 'user' | 'agent', text: string, speechText?: string, image?: string, time?: string, usedWebSearch?: boolean, sources?: WebSource[], syncStatus?: MessageSyncStatus, id?: string, createdAt?: string };
type ParsedLabel = {
  name: string; size: string; expiryDate: string; productionDate: string;
  batchNo: string; nafdacNo: string; barcode: string; supplier: string;
  expiryVisible?: boolean; whereToFindExpiry?: string; rawText?: string;
};
type PendingAction =
  | { kind: 'addProduct', data: any }
  | { kind: 'recordDisposal', data: any }
  | null;

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';
const AGENT_TIP_SEEN_KEY = 'smartstock_agent_tip_seen';

function formatDate(raw: any): string {
  if (!raw) return '-';
  const d = raw instanceof Date ? raw : new Date(raw);
  if (isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function toISODate(input: string): string {
  if (!input) return '';
  const s = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dm = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (dm) {
    const y = dm[3].length === 2 ? `20${dm[3]}` : dm[3];
    return `${y}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
  }
  const my = s.match(/^(\d{1,2})[\/\-.](\d{4})$/);
  if (my) {
    const y = Number(my[2]); const m = Number(my[1]);
    const last = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }
  const months: Record<string, string> = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', SEPT: '09', OCT: '10', NOV: '11', DEC: '12' };
  const tm = s.toUpperCase().match(/^(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\s+(\d{4})$/);
  if (tm) return `${tm[3]}-${months[tm[2]]}-${tm[1].padStart(2, '0')}`;
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return '';
}
const norm = (s: any) => String(s || '').toLowerCase().trim();

async function callBackendAgent(
  message: string,
  history: Msg[],
  type: 'chat' | 'label' = 'chat',
  imageBase64?: string,
  forceWebSearch = false,
  opts?: {
    voiceMode?: boolean;
    requestId?: string;
    signal?: AbortSignal;
    activeRequestIdRef?: React.MutableRefObject<number>;
    conversationId?: string | null;
  }
): Promise<{ reply: string; speechReply: string; usedWebSearch: boolean; webStatus: string; sources: WebSource[]; conversationId?: string | null } | null> {
  const session = await getAuthSession();
  const token = session?.token || null;
  if (!token) throw new Error('Please log in again to use SmartStock Agent.');
  const reqId = opts?.requestId || String(opts?.activeRequestIdRef?.current ?? Date.now());
  const mappedHistory = trimConversationHistory(history, 10, 4500);
  const res = await fetch(`${BACKEND_URL}/api/agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    signal: opts?.signal,
    body: JSON.stringify({
      type,
      message,
      history: mappedHistory,
      forceWebSearch,
      voiceMode: !!opts?.voiceMode,
      requestId: reqId,
      ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
      ...(imageBase64 ? { imageBase64 } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (opts?.activeRequestIdRef) {
    const expectedActiveId = String(opts.activeRequestIdRef.current);
    const responseRequestId = data?.requestId != null ? String(data.requestId) : reqId;
    if (responseRequestId !== expectedActiveId || reqId !== expectedActiveId) {
      console.log('dropped stale reply after interrupt');
      return null;
    }
  }
  if (!res.ok) throw new Error(data?.error || `Agent failed (${res.status})`);
  const out = data?.reply || data?.text || '';
  if (!out) throw new Error('Agent returned an empty reply.');
  return {
    reply: out,
    speechReply: String(data?.speechReply || ''),
    usedWebSearch: !!data?.usedWebSearch,
    webStatus: String(data?.webStatus || ''),
    sources: Array.isArray(data?.sources) ? data.sources : [],
    conversationId: data?.conversationId || opts?.conversationId || null,
  };
}

function extractJson(text: string): any {
  const cleaned = text.replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

export default function AgentScreen() {
  const router = useRouter();
  useVoiceService();
  const [msgs, setMsgs] = useState<Msg[]>([
    { role: 'agent', text: 'Hi, I am SmartStock Agent. Send a photo of a product label and I will read the name, expiry date, batch and supplier. Or type a question, for example: What expires in the next 7 days? Or: Record 2 units of Mufa Nala as thrown away.', time: new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: true }) }
  ]);
  const [input, setInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [lastParsed, setLastParsed] = useState<{ name: string, imageUri?: string, images?: string[], qty?: string, detectedText?: string, nafdacNo?: string, barcode?: string } | null>(null);
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [showBarcode, setShowBarcode] = useState(false);
  const [scanMode, setScanMode] = useState<'website' | 'register'>('register');
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [scannedLink, setScannedLink] = useState('');
  const [editName, setEditName] = useState('');
  const [editQty, setEditQty] = useState('1');
  const [editSize, setEditSize] = useState('');
  const [editExpiry, setEditExpiry] = useState('');
  const [editBatch, setEditBatch] = useState('');
  const [editSupplier, setEditSupplier] = useState('');
  const [editPrice, setEditPrice] = useState('0');
  const [editCost, setEditCost] = useState('0');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceSessionActive, setVoiceSessionActive] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceSessionState>('idle');
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceFallbackBanner, setVoiceFallbackBanner] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [vadPaused, setVadPaused] = useState(false);
  const [vadSpeechDetected, setVadSpeechDetected] = useState(false);
  const [holdToTalkActive, setHoldToTalkActive] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [showAgentTip, setShowAgentTip] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [nameError, setNameError] = useState(false);
  const [priceError, setPriceError] = useState(false);
  const [expiryError, setExpiryError] = useState(false);
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const [showMemoryModal, setShowMemoryModal] = useState(false);
  const [memoryTab, setMemoryTab] = useState<'history' | 'memories'>('history');
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [convSearch, setConvSearch] = useState('');
  const [memories, setMemories] = useState<AgentMemoryItem[]>([]);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [renamingConvId, setRenamingConvId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [isOnlineState, setIsOnlineState] = useState(true);
  const [permission, requestPermission] = useCameraPermissions();

  // Restore last active conversation locally on open and sync pending offline messages when online
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const savedConvId = await getActiveConversationId();
        if (savedConvId && active) {
          conversationIdRef.current = savedConvId;
          setConversationId(savedConvId);
          const stored = await loadConversationMessages(savedConvId);
          if (stored.length > 0 && active) {
            setMsgs(stored.map((m) => ({
              id: m.id,
              role: m.role,
              text: m.text,
              time: m.time,
              usedWebSearch: m.usedWebSearch,
              sources: m.sources,
              syncStatus: m.syncStatus,
              createdAt: m.createdAt,
            })));
          }
        } else if (active) {
          // Warm conversation list & memories from backend after re-login or device switch
          const [convs] = await Promise.all([
            listConversations('').catch(() => []),
            listMemories().catch(() => []),
          ]);
          if (convs.length > 0 && active) {
            setConversations(convs);
          }
        }
      } catch {}
    })();

    const unsubNet = NetInfo.addEventListener((state) => {
      const connected = !!state.isConnected && state.isInternetReachable !== false;
      setIsOnlineState(connected);
      if (connected) {
        syncAllPendingConversations().catch(() => {});
      }
    });
    return () => {
      active = false;
      unsubNet();
    };
  }, []);

  const refreshMemoryModalData = useCallback(async (searchQuery = convSearch) => {
    setMemoryBusy(true);
    try {
      const [convList, memList] = await Promise.all([
        listConversations(searchQuery),
        listMemories(),
      ]);
      setConversations(convList);
      setMemories(memList);
    } finally {
      setMemoryBusy(false);
    }
  }, [convSearch]);

  const openMemoryModal = (tab: 'history' | 'memories' = 'history') => {
    setMemoryTab(tab);
    setShowMemoryModal(true);
    refreshMemoryModalData(convSearch);
  };

  const startNewConversation = async () => {
    const welcome: Msg = {
      role: 'agent',
      text: 'Started a new conversation. Ask me anything about your inventory, sales, expiry, or business plans.',
      time: new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: true }),
    };
    conversationIdRef.current = null;
    setConversationId(null);
    await setActiveConversationId(null).catch(() => {});
    setMsgs([welcome]);
    setShowMemoryModal(false);
  };

  const selectConversation = async (conv: AgentConversationSummary) => {
    setMemoryBusy(true);
    try {
      conversationIdRef.current = conv.id;
      setConversationId(conv.id);
      await setActiveConversationId(conv.id);
      const loaded = await loadConversationMessages(conv.id);
      setMsgs(
        loaded.length > 0
          ? loaded.map((m) => ({
              id: m.id,
              role: m.role,
              text: m.text,
              time: m.time,
              usedWebSearch: m.usedWebSearch,
              sources: m.sources,
              syncStatus: m.syncStatus,
              createdAt: m.createdAt,
            }))
          : [{ role: 'agent', text: `Loaded "${conv.title}". Continue your conversation below.` }]
      );
      setShowMemoryModal(false);
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleRenameConv = async (convId: string) => {
    if (!renameTitle.trim()) return;
    await renameConversation(convId, renameTitle);
    setRenamingConvId(null);
    setRenameTitle('');
    refreshMemoryModalData(convSearch);
  };

  const handleDeleteConv = async (convId: string) => {
    await deleteConversation(convId);
    if (conversationIdRef.current === convId) {
      await startNewConversation();
    }
    refreshMemoryModalData(convSearch);
  };

  const handleAddMemory = async () => {
    const txt = newMemoryText.trim();
    if (!txt) return;
    setMemoryBusy(true);
    try {
      await addMemory(txt, 'instruction', 'user');
      setNewMemoryText('');
      const memList = await listMemories();
      setMemories(memList);
    } catch (e: any) {
      Alert.alert('Memory Error', e?.message || 'Could not save memory while offline.');
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    await deleteMemory(memoryId);
    setMemories((prev) => prev.filter((m) => m.id !== memoryId));
  };
  const scannedRef = useRef(false);
  const chatScrollRef = useRef<any>(null);
  const [duplicateInfo, setDuplicateInfo] = useState<any | null>(null);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [noExpiry, setNoExpiry] = useState(false);
  const [forceWebSearch, setForceWebSearch] = useState(false);
  const [pendingImage, setPendingImage] = useState<{ uri: string; base64: string } | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  // HISTORY + APPROVAL (Priority 4)
  const [showNameApprovalModal, setShowNameApprovalModal] = useState(false);
  const [approvalName, setApprovalName] = useState('');
  const [editReceiverName, setEditReceiverName] = useState('');
  const [editReceiverBranch, setEditReceiverBranch] = useState('Main Warehouse');
  const [pendingApprovalName, setPendingApprovalName] = useState('');
  const [pendingReceiverName, setPendingReceiverName] = useState('');
  const [pendingReceiverBranch, setPendingReceiverBranch] = useState('Main Warehouse');

  const lastParsedRef = useRef(lastParsed);
  const editNameRef = useRef(editName);
  const editQtyRef = useRef(editQty);
  const editSizeRef = useRef(editSize);
  const editExpiryRef = useRef(editExpiry);
  const editBatchRef = useRef(editBatch);
  const editSupplierRef = useRef(editSupplier);
  const showApproveModalRef = useRef(showApproveModal);
  const msgsRef = useRef<Msg[]>(msgs);
  const voiceSessionActiveRef = useRef(false);
  const voiceMutedRef = useRef(false);
  const voiceStateRef = useRef<VoiceSessionState>('idle');
  const activeRequestIdRef = useRef(0);
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const assistantSpokenTextRef = useRef('');
  const lastVolumeRef = useRef<number | undefined>(undefined);
  const interimTranscriptRef = useRef('');
  const silenceCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartRecognitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interruptedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silenceMonitorStopRef = useRef<(() => void) | null>(null);
  const legacyStopInFlightRef = useRef(false);
  const legacyStartInFlightRef = useRef(false);
  const listeningRef = useRef(false);
  const holdToTalkActiveRef = useRef(false);
  const speakingStartedAtRef = useRef<number>(0);
  const currentTtsChunkRef = useRef<string>('');
  const bargeInSpeechStartRef = useRef<number | null>(null);
  const nativeSpeechStartedAtRef = useRef<number | null>(null);
  const nativePauseHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startVoiceSessionRef = useRef<(() => Promise<void>) | null>(null);
  const startLegacyListeningRef = useRef<(() => Promise<void>) | null>(null);
  const showAgentTipRef = useRef(false);

  useEffect(() => { showAgentTipRef.current = showAgentTip; }, [showAgentTip]);

  const dismissAgentTip = useCallback(async () => {
    showAgentTipRef.current = false;
    setShowAgentTip(false);
    try {
      await AsyncStorage.setItem(AGENT_TIP_SEEN_KEY, '1');
    } catch {}
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        try {
          const session = await getAuthSession();
          if (!session?.user) return;
          const seen = await AsyncStorage.getItem(AGENT_TIP_SEEN_KEY);
          if (!cancelled && seen !== '1') {
            setShowAgentTip(true);
          }
        } catch {}
      })();
      return () => { cancelled = true; };
    }, [])
  );

  useEffect(() => { msgsRef.current = msgs; }, [msgs]);
  useEffect(() => { lastParsedRef.current = lastParsed; }, [lastParsed]);
  useEffect(() => { editNameRef.current = editName; }, [editName]);
  useEffect(() => { editQtyRef.current = editQty; }, [editQty]);
  useEffect(() => { editSizeRef.current = editSize; }, [editSize]);
  useEffect(() => { editExpiryRef.current = editExpiry; }, [editExpiry]);
  useEffect(() => { editBatchRef.current = editBatch; }, [editBatch]);
  useEffect(() => { editSupplierRef.current = editSupplier; }, [editSupplier]);
  useEffect(() => { showApproveModalRef.current = showApproveModal; }, [showApproveModal]);

  const setVoiceStateSafe = useCallback((next: VoiceSessionState) => {
    voiceStateRef.current = next;
    setVoiceState(next);
  }, []);

  const clearVoiceTimers = useCallback(() => {
    if (silenceCommitTimerRef.current) {
      clearTimeout(silenceCommitTimerRef.current);
      silenceCommitTimerRef.current = null;
    }
    if (restartRecognitionTimerRef.current) {
      clearTimeout(restartRecognitionTimerRef.current);
      restartRecognitionTimerRef.current = null;
    }
    if (interruptedTimerRef.current) {
      clearTimeout(interruptedTimerRef.current);
      interruptedTimerRef.current = null;
    }
    if (nativePauseHintTimerRef.current) {
      clearTimeout(nativePauseHintTimerRef.current);
      nativePauseHintTimerRef.current = null;
    }
  }, []);

  const speak = useCallback((t: string, preformattedSpeech?: string) => {
    if (muted) return;
    const toSpeak = preformattedSpeech ? formatTextForSpeech(preformattedSpeech) : formatTextForSpeech(t);
    if (!toSpeak) return;
    assistantSpokenTextRef.current = toSpeak;
    speakingStartedAtRef.current = Date.now();
    currentTtsChunkRef.current = '';
    bargeInSpeechStartRef.current = null;
    setVadPaused(false);
    setVoiceStateSafe('speaking');
    speakText(toSpeak, {
      language: 'en',
      rate: 0.95,
      alreadyFormatted: true,
      onStart: () => {
        speakingStartedAtRef.current = Date.now();
      },
      onChunkStart: (chunk) => {
        currentTtsChunkRef.current = chunk;
      },
      onDone: () => {
        assistantSpokenTextRef.current = '';
        speakingStartedAtRef.current = 0;
        currentTtsChunkRef.current = '';
        bargeInSpeechStartRef.current = null;
        if (voiceStateRef.current === 'speaking') {
          setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
        }
      },
      onStopped: () => {
        assistantSpokenTextRef.current = '';
        speakingStartedAtRef.current = 0;
        currentTtsChunkRef.current = '';
        bargeInSpeechStartRef.current = null;
        if (voiceStateRef.current === 'speaking') {
          setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
        }
      },
      onError: () => {
        assistantSpokenTextRef.current = '';
        speakingStartedAtRef.current = 0;
        currentTtsChunkRef.current = '';
        bargeInSpeechStartRef.current = null;
        if (voiceStateRef.current === 'speaking') {
          setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
        }
      },
    }).catch(() => {
      assistantSpokenTextRef.current = '';
      speakingStartedAtRef.current = 0;
      currentTtsChunkRef.current = '';
    });
  }, [muted, setVoiceStateSafe]);

  const addMsg = useCallback((role: 'user' | 'agent', text: string, image?: string, shouldSpeak = false, extra?: { usedWebSearch?: boolean; sources?: WebSource[]; speechText?: string }) => {
    const time = new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos' });
    const speechText = role === 'agent' ? (extra?.speechText || formatTextForSpeech(text)) : undefined;
    const nextMsg: Msg = { role, text, image, time, ...(extra || {}), ...(speechText ? { speechText } : {}) };
    msgsRef.current = [...msgsRef.current, nextMsg];
    setMsgs(msgsRef.current);
    if (shouldSpeak && role === 'agent') speak(text, speechText);
  }, [speak]);

  const stopSilenceMonitor = useCallback(() => {
    if (silenceMonitorStopRef.current) {
      try { silenceMonitorStopRef.current(); } catch {}
      silenceMonitorStopRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const interruptAssistant = useCallback((opts?: { autoListen?: boolean }) => {
    const shouldAutoListen = opts?.autoListen !== false;
    // a + c) Stop TTS and clear pending chunk queue immediately (<10ms, non-blocking)
    stopSpeaking();
    assistantSpokenTextRef.current = '';
    speakingStartedAtRef.current = 0;
    currentTtsChunkRef.current = '';
    bargeInSpeechStartRef.current = null;
    nativeSpeechStartedAtRef.current = null;
    setVadPaused(false);
    setVadSpeechDetected(false);
    // b) Abort any in-flight /api/agent request and invalidate activeRequestIdRef
    if (activeAbortControllerRef.current) {
      try { activeAbortControllerRef.current.abort(); } catch {}
      activeAbortControllerRef.current = null;
    }
    activeRequestIdRef.current++;
    setChatLoading(false);
    clearVoiceTimers();
    // d) Show Interrupted state briefly (1s), then Listening (or idle if user interrupted to type)
    setVoiceStateSafe(voiceMutedRef.current ? 'muted' : 'interrupted');
    interruptedTimerRef.current = setTimeout(() => {
      interruptedTimerRef.current = null;
      if (voiceStateRef.current === 'interrupted') {
        if (shouldAutoListen) {
          setVoiceStateSafe(voiceMutedRef.current ? 'muted' : 'listening');
        } else {
          setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
        }
      }
    }, 1000);

    // e) Auto-start listening unless interrupted specifically to type/scan
    if (!shouldAutoListen || voiceMutedRef.current) return;
    if (voiceSessionActiveRef.current) {
      return;
    }
    if (isSpeechRecognitionAvailable()) {
      startVoiceSessionRef.current?.();
      return;
    }
    startLegacyListeningRef.current?.();
  }, [clearVoiceTimers, setVoiceStateSafe]);

  const endVoiceSession = useCallback(async () => {
    voiceSessionActiveRef.current = false;
    voiceMutedRef.current = false;
    setVoiceSessionActive(false);
    setVoiceMuted(false);
    setVoiceError(null);
    setVoiceFallbackBanner(null);
    setLiveTranscript('');
    interimTranscriptRef.current = '';
    clearVoiceTimers();
    stopSilenceMonitor();
    stopSpeaking();
    assistantSpokenTextRef.current = '';
    if (activeAbortControllerRef.current) {
      try { activeAbortControllerRef.current.abort(); } catch {}
      activeAbortControllerRef.current = null;
    }
    activeRequestIdRef.current++;
    setChatLoading(false);
    abortNativeSpeechRecognition();
    await cancelRecording();
    listeningRef.current = false;
    setListening(false);
    await configureVoiceChatAudioMode(false);
    setVoiceStateSafe('idle');
  }, [clearVoiceTimers, setVoiceStateSafe, stopSilenceMonitor]);

  useEffect(() => {
    setTimeout(() => (chatScrollRef.current as any)?.scrollToEnd({ animated: true }), 100);
  }, [msgs, ocrLoading, chatLoading]);

  const scheduleRecognitionRestart = useCallback((delayMs = 250) => {
    if (restartRecognitionTimerRef.current) clearTimeout(restartRecognitionTimerRef.current);
    restartRecognitionTimerRef.current = setTimeout(() => {
      if (!voiceSessionActiveRef.current || voiceMutedRef.current) return;
      try {
        const started = startNativeSpeechRecognition('en-US');
        if (!started) {
          setVoiceError('Speech recognition is unavailable in this build.');
          setVoiceStateSafe('error');
        }
      } catch (err: any) {
        setVoiceError(err?.message || 'Could not restart speech recognition.');
        setVoiceStateSafe('error');
      }
    }, delayMs);
  }, [setVoiceStateSafe]);

  const startVoiceSession = useCallback(async () => {
    setVoiceError(null);
    const nativeAvailable = isSpeechRecognitionAvailable();
    if (!nativeAvailable) {
      setVoiceFallbackBanner('Voice recognition needs a development build — Tap to use Tap-to-talk (recording) instead');
    }
    const granted = await requestSpeechRecognitionPermissions();
    if (!granted) {
      Alert.alert('Microphone permission required', 'Allow microphone and speech recognition permissions to use voice chat.');
      return;
    }

    // If native streaming speech recognition is unavailable (e.g. Expo Go), fall back to push-to-talk recorder
    if (!nativeAvailable) {
      voiceSessionActiveRef.current = false;
      await startListeningLegacy();
      return;
    }

    setVoiceFallbackBanner(null);
    stopSpeaking();
    assistantSpokenTextRef.current = '';
    voiceMutedRef.current = false;
    setVoiceMuted(false);
    voiceSessionActiveRef.current = true;
    setVoiceSessionActive(true);
    setLiveTranscript('');
    interimTranscriptRef.current = '';
    await configureVoiceChatAudioMode(true);
    setVoiceStateSafe('listening');
    try {
      const started = startNativeSpeechRecognition('en-US');
      if (!started) {
        setVoiceError('Unable to start speech recognition.');
        setVoiceStateSafe('error');
      }
    } catch (e: any) {
      setVoiceError(e?.message || 'Unable to start speech recognition.');
      setVoiceStateSafe('error');
    }
  }, [setVoiceStateSafe]);

  const toggleVoiceMute = useCallback(() => {
    if (!voiceSessionActiveRef.current) return;
    const nextMuted = !voiceMutedRef.current;
    voiceMutedRef.current = nextMuted;
    setVoiceMuted(nextMuted);
    if (nextMuted) {
      clearVoiceTimers();
      abortNativeSpeechRecognition();
      setLiveTranscript('');
      interimTranscriptRef.current = '';
      setVoiceStateSafe('muted');
    } else {
      setVoiceError(null);
      setVoiceStateSafe(assistantSpokenTextRef.current ? 'speaking' : 'listening');
      scheduleRecognitionRestart(150);
    }
  }, [clearVoiceTimers, scheduleRecognitionRestart, setVoiceStateSafe]);

  useSpeechRecognitionEvent('volumechange', (ev) => {
    const vol = typeof ev?.value === 'number' ? ev.value : undefined;
    lastVolumeRef.current = vol;
    if (voiceStateRef.current === 'speaking') {
      if (vol !== undefined && vol >= 1.2) {
        if (bargeInSpeechStartRef.current === null) {
          bargeInSpeechStartRef.current = Date.now();
        }
      } else if (vol !== undefined && vol < 0.4) {
        bargeInSpeechStartRef.current = null;
      }
    }
  });

  useSpeechRecognitionEvent('result', (ev) => {
    if (!voiceSessionActiveRef.current || voiceMutedRef.current) return;
    const primary = ev?.results?.[0];
    const transcript = String(primary?.transcript || '').trim();
    const resultConfidence = typeof primary?.confidence === 'number' ? primary.confidence : undefined;
    const isFinal = !!ev?.isFinal;
    if (!transcript) return;

    // Immediate barge-in check while assistant is speaking or thinking (road-noise gated)
    if (voiceStateRef.current === 'speaking' || voiceStateRef.current === 'processing') {
      const vol = lastVolumeRef.current ?? 0;
      const speechDurationMs = bargeInSpeechStartRef.current ? Date.now() - bargeInSpeechStartRef.current : 0;
      const vadConfirmed =
        (resultConfidence === undefined || resultConfidence >= 0.6) &&
        (vol >= 1.0 || (isFinal && (resultConfidence ?? 0.7) >= 0.6));
      const bargeIn = shouldTriggerBargeIn({
        transcript,
        assistantSpokenText: assistantSpokenTextRef.current,
        currentTtsChunk: currentTtsChunkRef.current || getCurrentSpokenChunk(),
        isAssistantSpeaking: voiceStateRef.current === 'speaking',
        isAssistantProcessing: voiceStateRef.current === 'processing',
        volume: lastVolumeRef.current,
        isFinal,
        vadConfirmed,
        speechDurationMs,
        confidence: resultConfidence ?? (vadConfirmed ? 0.7 : 0),
        speakingStartedAt: speakingStartedAtRef.current || undefined,
      });
      if (!bargeIn) return;
      interruptAssistant();
    }

    setVoiceError(null);
    if (nativeSpeechStartedAtRef.current === null) {
      nativeSpeechStartedAtRef.current = Date.now();
    }
    setVadPaused(false);
    setVadSpeechDetected(true);
    interimTranscriptRef.current = transcript;
    setLiveTranscript(transcript);
    if (silenceCommitTimerRef.current) clearTimeout(silenceCommitTimerRef.current);
    if (nativePauseHintTimerRef.current) clearTimeout(nativePauseHintTimerRef.current);

    if (isFinal) {
      nativeSpeechStartedAtRef.current = null;
      setVadPaused(false);
      interimTranscriptRef.current = '';
      setLiveTranscript('');
      handleSend(transcript, { isVoiceTurn: true });
    } else {
      nativePauseHintTimerRef.current = setTimeout(() => {
        const elapsedSpeech = nativeSpeechStartedAtRef.current ? Date.now() - nativeSpeechStartedAtRef.current : 0;
        if (elapsedSpeech >= 1000 && voiceSessionActiveRef.current && !voiceMutedRef.current) {
          setVadPaused(true);
        }
      }, 350);
      silenceCommitTimerRef.current = setTimeout(() => {
        const pending = interimTranscriptRef.current.trim();
        if (!pending || !voiceSessionActiveRef.current || voiceMutedRef.current) return;
        const elapsedSpeech = nativeSpeechStartedAtRef.current ? Date.now() - nativeSpeechStartedAtRef.current : 0;
        if (elapsedSpeech < 1000 && pending.split(/\s+/).length < 2) {
          return;
        }
        nativeSpeechStartedAtRef.current = null;
        setVadPaused(false);
        interimTranscriptRef.current = '';
        setLiveTranscript('');
        handleSend(pending, { isVoiceTurn: true });
      }, 800);
    }
  });

  useSpeechRecognitionEvent('speechend', () => {
    if (!voiceSessionActiveRef.current || voiceMutedRef.current) return;
    if (silenceCommitTimerRef.current) clearTimeout(silenceCommitTimerRef.current);
    const elapsedSpeech = nativeSpeechStartedAtRef.current ? Date.now() - nativeSpeechStartedAtRef.current : 0;
    if (elapsedSpeech >= 1000) {
      setVadPaused(true);
    }
    silenceCommitTimerRef.current = setTimeout(() => {
      const pending = interimTranscriptRef.current.trim();
      if (!pending || !voiceSessionActiveRef.current || voiceMutedRef.current) return;
      nativeSpeechStartedAtRef.current = null;
      setVadPaused(false);
      interimTranscriptRef.current = '';
      setLiveTranscript('');
      handleSend(pending, { isVoiceTurn: true });
    }, 800);
  });

  useSpeechRecognitionEvent('error', (ev) => {
    if (!voiceSessionActiveRef.current || voiceMutedRef.current) return;
    const code = String(ev?.error || '');
    if (code === 'aborted') return;
    if (code === 'no-speech' || code === 'speech-timeout') {
      scheduleRecognitionRestart(200);
      return;
    }
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      setVoiceError(ev?.message || 'Speech recognition permission or service unavailable.');
      setVoiceStateSafe('error');
      return;
    }
    if (code === 'network') {
      setVoiceError('Connection error during speech recognition.');
      setVoiceStateSafe('error');
      scheduleRecognitionRestart(1500);
      return;
    }
    scheduleRecognitionRestart(450);
  });

  useSpeechRecognitionEvent('end', () => {
    if (!voiceSessionActiveRef.current || voiceMutedRef.current) return;
    scheduleRecognitionRestart(220);
  });

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
      setTimeout(() => (chatScrollRef.current as any)?.scrollToEnd({ animated: true }), 80);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        if (voiceSessionActiveRef.current) {
          endVoiceSession();
        } else {
          stopSilenceMonitor();
          stopSpeaking();
        }
      }
    });
    return () => {
      sub.remove();
      clearVoiceTimers();
      stopSilenceMonitor();
      stopSpeaking();
      abortNativeSpeechRecognition();
      cancelRecording();
    };
  }, [clearVoiceTimers, endVoiceSession, stopSilenceMonitor]);

  const handleTopScanMe = () => {
    if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
      interruptAssistant({ autoListen: false });
    }
    setScanMode('website');
    openScanner();
  };
  const handleBottomScanMe = () => {
    if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
      interruptAssistant({ autoListen: false });
    }
    setScanMode('register');
    openScanner();
  };
  const openScanner = async () => {
    if (!permission?.granted) { await requestPermission(); }
    scannedRef.current = false;
    setShowBarcode(true);
  };

  const resetApproveState = () => {
    setDuplicateInfo(null); setAllowDuplicate(false); setNoExpiry(false);
    setNameError(false); setPriceError(false); setExpiryError(false);
    setApprovalName(''); setEditReceiverName(''); setEditReceiverBranch('Main Warehouse');
    setPendingApprovalName(''); setPendingReceiverName(''); setPendingReceiverBranch('Main Warehouse');
  };

  const finishLegacyRecording = useCallback(async (opts?: { forceTranscribe?: boolean; reason?: 'silence' | 'fallback_timeout'; vadConfirmedSpeech?: boolean }) => {
    if (legacyStopInFlightRef.current) return;
    legacyStopInFlightRef.current = true;
    stopSilenceMonitor();
    listeningRef.current = false;
    holdToTalkActiveRef.current = false;
    setHoldToTalkActive(false);
    setListening(false);
    setVadPaused(false);
    setVadSpeechDetected(false);

    // Do NOT send pure road noise / wind / horn timeout recordings to Whisper unless user triggered manually
    if (opts?.reason === 'fallback_timeout' && !opts?.vadConfirmedSpeech && !opts?.forceTranscribe) {
      await cancelRecording();
      setVoiceFallbackBanner('No clear speech detected over noise — tap mic or Hold to Talk');
      if (voiceStateRef.current === 'listening') {
        setVoiceStateSafe('idle');
      }
      legacyStopInFlightRef.current = false;
      return;
    }

    setVoiceFallbackBanner(null);
    setVoiceStateSafe('processing');
    setChatLoading(true);
    try {
      const uri = await stopRecording();
      if (!uri) {
        addMsg('agent', "I didn't capture any audio. Tap the mic, speak, and pause to send.", undefined, true);
        return;
      }
      const heard = await Promise.race([
        transcribeRecording(uri),
        new Promise<null>((_, rej) => setTimeout(() => rej(new Error('Transcription timed out after 35s - check internet')), 35000)),
      ]);
      if (heard?.trim()) {
        await handleSend(heard.trim(), { isVoiceTurn: true });
      } else {
        addMsg('agent', "I heard you, but couldn't make out the words. Please type it.", undefined, true);
      }
    } catch (e: any) {
      console.log('VOICE ERROR:', e?.message);
      addMsg('agent', `Voice failed: ${e?.message || e}. Please type it instead.`, undefined, true);
    } finally {
      legacyStopInFlightRef.current = false;
      setChatLoading(false);
      if (voiceStateRef.current === 'processing') {
        setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
      }
    }
  }, [addMsg, setVoiceStateSafe, stopSilenceMonitor]);

  const beginLegacyListening = useCallback(async (opts?: { bypassVad?: boolean }) => {
    if (listeningRef.current || legacyStartInFlightRef.current) return;
    legacyStartInFlightRef.current = true;
    if (isCurrentlySpeaking()) {
      stopSpeaking();
    }
    try {
      legacyStopInFlightRef.current = false;
      setVadPaused(false);
      setVadSpeechDetected(false);
      await startRecording();
      listeningRef.current = true;
      setListening(true);
      setVoiceFallbackBanner(
        opts?.bypassVad
          ? 'Listening (Hold to Talk — release to send)'
          : 'Listening... (auto-stop when you pause)'
      );
      if (voiceStateRef.current !== 'interrupted') {
        setVoiceStateSafe('listening');
      }
      stopSilenceMonitor();
      if (!opts?.bypassVad) {
        silenceMonitorStopRef.current = startRecordingSilenceMonitor({
          isBlocked: () => holdToTalkActiveRef.current || isCurrentlySpeaking() || voiceSessionActiveRef.current,
          onLevel: (level, speechDetected, vadStatus?: SilenceStepResult) => {
            setAudioLevel(level);
            setVadSpeechDetected(speechDetected);
            setVadPaused(Boolean(vadStatus?.isPaused));
          },
          onAutoStop: (reason, vadStatus) => {
            finishLegacyRecording({
              reason,
              vadConfirmedSpeech: Boolean(vadStatus?.vadConfirmedSpeech),
            });
          },
        });
      }
    } catch (e: any) {
      listeningRef.current = false;
      holdToTalkActiveRef.current = false;
      setHoldToTalkActive(false);
      setListening(false);
      setVadPaused(false);
      stopSilenceMonitor();
      Alert.alert('Mic not available', String(e?.message || 'Please type instead.'));
    } finally {
      legacyStartInFlightRef.current = false;
    }
  }, [finishLegacyRecording, setVoiceStateSafe, stopSilenceMonitor]);

  const startListeningLegacy = useCallback(async () => {
    if (listeningRef.current) {
      await finishLegacyRecording({ forceTranscribe: true });
      return;
    }
    await beginLegacyListening();
  }, [beginLegacyListening, finishLegacyRecording]);

  const handleHoldToTalkIn = useCallback(async () => {
    if (showAgentTipRef.current) {
      await dismissAgentTip();
    }
    if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
      interruptAssistant({ autoListen: false });
    }
    if (voiceSessionActiveRef.current) {
      await endVoiceSession();
    }
    holdToTalkActiveRef.current = true;
    setHoldToTalkActive(true);
    await beginLegacyListening({ bypassVad: true });
  }, [beginLegacyListening, dismissAgentTip, endVoiceSession, interruptAssistant]);

  const handleHoldToTalkOut = useCallback(async () => {
    if (!holdToTalkActiveRef.current) return;
    holdToTalkActiveRef.current = false;
    setHoldToTalkActive(false);
    if (listeningRef.current) {
      await finishLegacyRecording({ forceTranscribe: true });
    }
  }, [finishLegacyRecording]);

  useEffect(() => {
    startVoiceSessionRef.current = startVoiceSession;
    startLegacyListeningRef.current = beginLegacyListening;
  }, [startVoiceSession, beginLegacyListening]);

  const startListening = async () => {
    if (showAgentTipRef.current) {
      await dismissAgentTip();
    }
    if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
      interruptAssistant({ autoListen: true });
      return;
    }
    if (voiceSessionActiveRef.current) {
      await endVoiceSession();
      return;
    }
    if (isSpeechRecognitionAvailable()) {
      await startVoiceSession();
      return;
    }
    await startListeningLegacy();
  };

  const ensureImageBase64 = async (uri: string, initialBase64?: string | null): Promise<string> => {
    try {
      const compressed = await manipulateAsync(
        uri,
        [{ resize: { width: 1200 } }],
        { compress: 0.7, format: SaveFormat.JPEG }
      );
      const readB64 = await (FileSystem as any).readAsStringAsync(compressed.uri, { encoding: 'base64' });
      if (readB64 && String(readB64).trim()) return String(readB64).trim();
    } catch {}
    if (initialBase64 && String(initialBase64).trim()) {
      return String(initialBase64).replace(/^data:image\/\w+;base64,/, '').trim();
    }
    try {
      const rawB64 = await (FileSystem as any).readAsStringAsync(uri, { encoding: 'base64' });
      if (rawB64 && String(rawB64).trim()) return String(rawB64).trim();
    } catch {}
    return '';
  };

  const handleCopyReply = async (text: string, idx: number) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    try {
      await Clipboard.setStringAsync(clean);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((curr) => (curr === idx ? null : curr)), 1800);
    } catch {
      Alert.alert('Copy', 'Long-press or select text in the message to copy.');
    }
  };

  const pickImageFromCamera = async (appendMode = false) => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission required', 'Allow camera access to capture a label photo.');
    const res = await ImagePicker.launchCameraAsync({ quality: 0.6, base64: true });
    if (res.canceled || !res.assets?.[0]?.uri) return;
    const uri = res.assets[0].uri;
    const b64 = await ensureImageBase64(uri, res.assets[0].base64);
    if (!b64) {
      Alert.alert('Image Error', 'Could not read image data. Please try another photo.');
      return;
    }
    if (appendMode) {
      addMsg('user', 'Additional side photo captured', uri);
      readLabel(b64, uri, true);
      return;
    }
    setPendingImage({ uri, base64: b64 });
  };
  const pickImageFromGallery = async (appendMode = false) => {
    const res = await ImagePicker.launchImageLibraryAsync({ quality: 0.6, base64: true });
    if (res.canceled || !res.assets?.[0]?.uri) return;
    const uri = res.assets[0].uri;
    const b64 = await ensureImageBase64(uri, res.assets[0].base64);
    if (!b64) {
      Alert.alert('Image Error', 'Could not read image data. Please try another photo.');
      return;
    }
    if (appendMode) {
      addMsg('user', 'Additional side photo selected', uri);
      readLabel(b64, uri, true);
      return;
    }
    setPendingImage({ uri, base64: b64 });
  };

  const readLabel = async (base64: string, uri: string, appendMode = false) => {
    setOcrLoading(true);
    if (!appendMode) resetApproveState();
    try {
      const session = await getAuthSession();
      const orgId = session?.user?.org_id;
      setCurrencySymbol(session?.user?.currency_symbol || '₦');
      const prompt = `You are SmartStock label reader. Read this product label photo like a human shopkeeper would - look at the actual print, don't assume what should be there.
Return ONLY valid JSON, no markdown, no explanation:
{"name":"", "size":"", "expiryDate":"", "productionDate":"", "batchNo":"", "nafdacNo":"", "barcode":"", "supplier":"", "expiryVisible":true, "whereToFindExpiry":"", "rawText":""}
Rules:
- name: product brand + product name as printed, e.g. "Mamudia HERO Eau de Parfum", "RC Orange". NEVER leave empty if you can read any brand/product text. This is the most important field.
- size: e.g. "100ml", "500ml", "900g", "1kg". Empty string if NOT visible. Never guess. A perfume is NOT 900g.
- expiryDate: the EXPIRY date. Look for ALL of these, different companies use different ones: EXP / EXPIRY / USE BY / BEST BEFORE / BEST BEFORE END / BBE / BB / B.B. - they all mean expiry. Formats: BB 01/11/26, B.B. 23/04/29, BB 12/2027, BB 06 NOV 2026, EXP 26-10-2026, BEST BEFORE END: 06/11/2026. PD / MFD is NOT expiry. Return as YYYY-MM-DD. If only MM/YYYY, use last day of month. Empty if not visible.
- productionDate: PD / MFD / Production Date only, as YYYY-MM-DD. Empty if not visible. Never put production date in expiryDate.
- batchNo: BN / BTH No / Batch / Lot only. Empty if not visible. A time like 14:33 or a code like 111506639 is NOT a date.
- nafdacNo: NAFDAC Reg No if visible, else empty.
- barcode: numbers under barcode if visible, else empty.
- supplier: manufacturer / producer name if visible, else empty.
- expiryVisible: true if you can see an expiry date in this photo, false if it is not on this side.
- whereToFindExpiry: if expiryVisible is false, say where a shopkeeper would look next, e.g. "Flip bottle - check bottom / back / crimp seal / neck / cap" else empty.
- rawText: all text you can read, one line. Quote what you actually saw, e.g. "BB 01/11/26" - do not clean it up.
- NEVER return all empty because expiry is missing. If you can read the name, return the name.
- Never guess a date or size. Empty is correct when not visible. If it is blurry, cut off, or glared, leave that field empty - do not invent it.`;
      const agentRes = await callBackendAgent(prompt, msgs, 'label', base64);
      if (!agentRes) return;
      const raw = agentRes.reply;
      const parsed = extractJson(raw) as ParsedLabel | null;
      if (!parsed) throw new Error('Could not parse label. AI returned: ' + raw.slice(0, 200));
      const expiryISO = toISODate(parsed.expiryDate || '');
      const prodISO = toISODate(parsed.productionDate || '');
      if (appendMode && lastParsedRef.current) {
        const prev = lastParsedRef.current;
        const prevImages = prev.images || (prev.imageUri ? [prev.imageUri] : []);
        const nextImages = [...prevImages, uri].slice(0, 4);
        const mergedName = editNameRef.current.trim() || parsed.name || prev.name || '';
        const merged: any = {
          name: mergedName,
          imageUri: nextImages[0] || uri,
          images: nextImages,
          qty: editQtyRef.current || '1',
          detectedText: [prev.detectedText, parsed.rawText].filter(Boolean).join(' | '),
          nafdacNo: prev.nafdacNo || parsed.nafdacNo || '',
          barcode: prev.barcode || parsed.barcode || '',
        };
        setLastParsed(merged);
        if (!editNameRef.current.trim() && parsed.name) setEditName(parsed.name);
        if (!editSizeRef.current.trim() && parsed.size) setEditSize(parsed.size);
        if (expiryISO) { setEditExpiry(expiryISO); setExpiryError(false); }
        if (!editBatchRef.current.trim() && parsed.batchNo) setEditBatch(parsed.batchNo);
        if (!editSupplierRef.current.trim() && parsed.supplier) setEditSupplier(parsed.supplier);
        let mergeMsg = `2nd photo read & merged (${nextImages.length} photos attached).`;
        if (expiryISO) mergeMsg += `\nExpiry found: ${formatDate(expiryISO)}`;
        else mergeMsg += `\nNo expiry on this side either. ${parsed.whereToFindExpiry || 'Try another side, or type expiry manually.'}`;
        if (parsed.batchNo) mergeMsg += `\nBatch: ${parsed.batchNo}`;
        if (parsed.barcode) mergeMsg += `\nBarcode: ${parsed.barcode}`;
        addMsg('agent', mergeMsg, undefined, true);
        setShowApproveModal(true);
        return;
      }
      setLastParsed({ name: parsed.name || '', imageUri: uri, images: [uri], qty: '1', detectedText: parsed.rawText || raw, nafdacNo: parsed.nafdacNo || '', barcode: parsed.barcode || '' });
      setEditName(parsed.name || ''); setEditQty('1'); setEditSize(parsed.size || '');
      setEditExpiry(expiryISO); setEditBatch(parsed.batchNo || ''); setEditSupplier(parsed.supplier || '');
      let matched: any = null;
      try {
        if (orgId) {
          const all = await getInventory(orgId);
          matched = all.find((p: any) => parsed.barcode && norm(p.barcode) === norm(parsed.barcode))
            || all.find((p: any) => parsed.name && norm(p.name) === norm(parsed.name));
          if (matched) {
            setDuplicateInfo(matched);
            setEditPrice(String(matched.price ?? 0));
            setEditCost(String(matched.cost ?? 0));
            if (!parsed.supplier && matched.supplier) setEditSupplier(matched.supplier);
            if (!parsed.size && matched.item_size) setEditSize(matched.item_size);
          } else {
            setEditPrice('0'); setEditCost('0');
          }
        } else { setEditPrice('0'); setEditCost('0'); }
      } catch { setEditPrice('0'); setEditCost('0'); }
      let summary = '';
      if (parsed.name) {
        summary = `${parsed.name}${parsed.size ? ` (${parsed.size})` : ''}`;
        if (expiryISO) summary += `\nExpiry: ${formatDate(expiryISO)}`;
        else summary += `\nExpiry: Not visible on this side. ${parsed.whereToFindExpiry || 'Flip bottle - check bottom / back / crimp seal, then take a 2nd photo or type it.'}`;
        if (prodISO) summary += `\nProduction: ${formatDate(prodISO)}`;
        if (parsed.batchNo) summary += `\nBatch: ${parsed.batchNo}`;
        if (parsed.supplier) summary += `\nSupplier: ${parsed.supplier}`;
        if (parsed.nafdacNo) summary += `\nNAFDAC: ${parsed.nafdacNo}`;
        if (matched) summary += `\n\n⚠️ Already in stock: ${matched.total_stock} units at ${currencySymbol}${matched.price}. Price pre-filled from last sale. Check duplicate banner before approving.`;
        summary += `\n\nReview and confirm to save.`;
      } else {
        summary = 'I could not read a product name from this photo. Please take a clearer, closer photo of the label, or type the name and expiry date, then confirm.';
      }
      addMsg('agent', summary, undefined, true);
      setShowApproveModal(true);
    } catch (e: any) {
      console.log('READLABEL ERROR:', e?.message);
      if (appendMode && lastParsedRef.current) {
        addMsg('agent', `2nd photo could not be read: ${e?.message || e}. Your 1st photo details are still here - try again or type expiry manually.`, undefined, true);
        setShowApproveModal(true);
      } else {
        addMsg('agent', `I could not read this label. AI error: ${e?.message || e}`, undefined, true);
        setLastParsed({ name: '', imageUri: uri, detectedText: '' });
        setEditName(''); setEditSize(''); setEditExpiry(''); setEditBatch(''); setEditSupplier('');
        setEditPrice('0'); setEditCost('0');
        setShowApproveModal(true);
      }
    } finally {
      setOcrLoading(false);
    }
  };

  async function handleSend(overrideText?: string, opts?: { isVoiceTurn?: boolean }) {
    const attached = !overrideText ? pendingImage : null;
    const rawText = (overrideText ?? input).trim();
    if (!rawText && !attached) return;
    const text = rawText || 'Analyze this image and read any visible product details.';
    if (!overrideText) {
      setInput('');
      if (attached) setPendingImage(null);
    }

    // If user sends a new message while assistant is speaking or processing, cancel the old turn immediately
    clearVoiceTimers();
    if (activeAbortControllerRef.current) {
      try { activeAbortControllerRef.current.abort(); } catch {}
      activeAbortControllerRef.current = null;
    }
    stopSpeaking();
    assistantSpokenTextRef.current = '';

    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    activeAbortControllerRef.current = controller;
    const isVoiceTurn = !!opts?.isVoiceTurn || voiceSessionActiveRef.current;

    const historySnapshot = [...msgsRef.current];
    addMsg('user', text, attached?.uri);
    setChatLoading(true);
    if (isVoiceTurn || (voiceSessionActiveRef.current && !voiceMutedRef.current)) {
      setVoiceStateSafe('processing');
    }

    try {
      const session = await getAuthSession();
      if (requestId !== activeRequestIdRef.current) return;
      const user = session?.user as any;
      const orgId = user?.org_id;
      const symbol = user?.currency_symbol || '₦';
      setCurrencySymbol(symbol);
      if (!orgId) {
        if (requestId === activeRequestIdRef.current) {
          addMsg('agent', 'Please log in again to use SmartStock Agent.', undefined, true);
        }
        return;
      }
      const items = await getInventoryLocalOnly(orgId);
      if (items.length === 0) {
        getInventory(orgId).catch(() => []);
      }
      if (requestId !== activeRequestIdRef.current) return;

      const activeConvId = conversationIdRef.current || `conv_local_${Date.now().toString(36)}`;
      if (!conversationIdRef.current) {
        conversationIdRef.current = activeConvId;
        setConversationId(activeConvId);
        setActiveConversationId(activeConvId).catch(() => {});
      }

      const agentRes = await callBackendAgent(
        text,
        historySnapshot,
        'chat',
        attached?.base64 || undefined,
        forceWebSearch,
        {
          voiceMode: isVoiceTurn,
          requestId: String(requestId),
          signal: controller.signal,
          activeRequestIdRef,
          conversationId: conversationIdRef.current,
        }
      );
      if (!agentRes || requestId !== activeRequestIdRef.current) return;
      if (agentRes.conversationId && agentRes.conversationId !== conversationIdRef.current) {
        conversationIdRef.current = agentRes.conversationId;
        setConversationId(agentRes.conversationId);
        setActiveConversationId(agentRes.conversationId).catch(() => {});
      }

      const raw = agentRes.reply;
      const trimmed = raw.trim();
      let actionJson: any = null;
      if (trimmed.startsWith('{') && trimmed.includes('"intent"')) {
        actionJson = extractJson(trimmed);
      }
      if (actionJson?.intent === 'recordDisposal') {
        const match = items.find((p: any) => p.name.toLowerCase().includes(String(actionJson.productName || '').toLowerCase()) || String(actionJson.productName || '').toLowerCase().includes(p.name.toLowerCase()));
        if (!match || !actionJson.qty) {
          addMsg('agent', `I could not find "${actionJson.productName || ''}" with that quantity. Please confirm the product name and quantity.`, undefined, true);
        } else {
          const total = Number(actionJson.qty) * Number(match.cost || 0);
          setPendingAction({ kind: 'recordDisposal', data: { product: match, qty: Number(actionJson.qty), action: actionJson.action || 'thrown_away', supplier: actionJson.supplier || '', notes: actionJson.notes || '', total } });
          setPendingApprovalName(''); setPendingReceiverName(''); setPendingReceiverBranch('Main Warehouse');
          setShowConfirmModal(true);
          addMsg('agent', `Ready to record: ${actionJson.qty} x ${match.name} as ${actionJson.action === 'exchanged' ? 'Exchanged' : actionJson.action === 'replaced' ? 'Replaced' : 'Thrown Away'}. Total value: ${symbol}${total.toLocaleString('en-GB')}. Type your full name below to approve.`, undefined, true);
        }
        return;
      }
      if (actionJson?.intent === 'addProduct') {
        const existing = items.find((p: any) => norm(p.name) === norm(actionJson.name) || (actionJson.barcode && norm(p.barcode) === norm(actionJson.barcode)));
        const price = Number(actionJson.price) > 0 ? Number(actionJson.price) : Number(existing?.price || 0);
        const cost = Number(actionJson.cost) > 0 ? Number(actionJson.cost) : Number(existing?.cost || 0);
        const merged = { ...actionJson, price, cost, supplier: actionJson.supplier || (existing as any)?.supplier || '' };
        setPendingAction({ kind: 'addProduct', data: merged });
        setEditName(merged.name || ''); setEditQty(String(merged.qty || 1)); setEditSize(merged.size || '');
        setEditExpiry(toISODate(merged.expiryDate || '')); setEditSupplier(merged.supplier || '');
        setEditPrice(String(price)); setEditCost(String(cost));
        setDuplicateInfo(existing || null); setAllowDuplicate(false); setNoExpiry(false);
        setPendingApprovalName(''); setPendingReceiverName(''); setPendingReceiverBranch('Main Warehouse');
        setShowConfirmModal(true);
        addMsg('agent', `Ready to add: ${merged.name}${merged.qty ? `, ${merged.qty} units` : ''}${merged.expiryDate ? `, Expiry: ${formatDate(toISODate(merged.expiryDate))}` : ''}${existing ? ` - Note: already in stock (${existing.total_stock} units). Check before confirming.` : ''}. Type your full name below to approve.`, undefined, true);
        return;
      }
      addMsg('agent', raw.trim() || 'I could not understand that. Please try again.', undefined, true, {
        usedWebSearch: agentRes.usedWebSearch,
        sources: agentRes.sources,
        speechText: agentRes.speechReply || undefined,
      });
      if (conversationIdRef.current) {
        const nowIso = new Date().toISOString();
        const syncedMsgs = [...historySnapshot, { role: 'agent' as const, text: raw.trim(), createdAt: nowIso, syncStatus: 'synced' as const }].map((m, idx) => ({
          id: m.id || `m_${idx}_${Date.now()}`,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt || nowIso,
          syncStatus: 'synced' as const,
          usedWebSearch: m.usedWebSearch,
          sources: m.sources,
        }));
        saveConversationMessagesLocal(conversationIdRef.current, syncedMsgs).catch(() => {});
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || requestId !== activeRequestIdRef.current) {
        return;
      }
      console.log('HANDLESEND ERROR:', e?.message);
      if (voiceSessionActiveRef.current) {
        setVoiceError(e?.message || 'Connection error');
        setVoiceStateSafe('error');
      }
      const isOfflineErr = !isOnlineState || /network|fetch|failed to fetch|offline/i.test(String(e?.message || ''));
      if (conversationIdRef.current) {
        const nowIso = new Date().toISOString();
        const pendingMsgs = historySnapshot.map((m, idx) => ({
          id: m.id || `m_${idx}_${Date.now()}`,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt || nowIso,
          syncStatus: (isOfflineErr ? 'pending' : 'local') as MessageSyncStatus,
        }));
        saveConversationMessagesLocal(conversationIdRef.current, pendingMsgs).catch(() => {});
      }
      addMsg(
        'agent',
        isOfflineErr
          ? 'You are offline. Your message has been saved locally and queued for sync when internet returns. Cloud AI replies require an internet connection.'
          : `I could not process that. Real error: ${e?.message || e}`,
        undefined,
        true
      );
    } finally {
      if (requestId === activeRequestIdRef.current) {
        activeAbortControllerRef.current = null;
        setChatLoading(false);
        if (voiceStateRef.current === 'processing') {
          setVoiceStateSafe(voiceSessionActiveRef.current ? (voiceMutedRef.current ? 'muted' : 'listening') : 'idle');
        }
      }
    }
  };

  const executePendingAction = async () => {
    if (!pendingAction) return;
    // HISTORY: approval name is REQUIRED for chat actions too
    const approvedByName = pendingApprovalName.trim();
    if (!approvedByName) { Alert.alert('Approval required', 'Type your full name to approve this action.'); return; }
    setSaving(true);
    try {
      const session = await getAuthSession();
      const user = (session as any)?.user;
      const orgId = user?.org_id;
      if (!orgId) { Alert.alert('Login required', 'Please log in again.'); router.replace('/phone-login'); return; }
      if (pendingAction.kind === 'recordDisposal') {
        const { product, qty, action, supplier, notes } = pendingAction.data;
        const res = await recordExpiry({
          productId: (product as any).id || '', productName: product.name, sku: product.sku,
          barcode: (product as any).barcode || '', supplier: supplier || 'Not specified',
          qty_sold: product.sales_count || 0, qty_expired: qty, unit_cost: product.cost || 0,
          unit_price: product.price || 0, expiry_date: product.expiry_date || '',
          disposed_at: new Date().toISOString().slice(0, 10), action, notes,
          branches: product.branches || [{ branch: 'Main Warehouse', quantity: product.total_stock || 0 }],
          approved_by_name: approvedByName,
          receiver_name: pendingReceiverName.trim() || approvedByName,
          receiver_branch: pendingReceiverBranch.trim() || 'Main Warehouse',
          registered_by_name: approvedByName,
        } as any);
        if (!res.success) throw new Error(res.error || 'Could not record disposal.');
        addMsg('agent', `Confirmed. ${qty} x ${product.name} recorded as ${action === 'exchanged' ? 'Exchanged' : action === 'replaced' ? 'Replaced' : 'Thrown Away'}. Approved by: ${approvedByName}`, undefined, true);
      } else {
        const d = pendingAction.data;
        if ((Number(d.price) || 0) <= 0) { Alert.alert('Selling price required', 'Enter a selling price above 0 before confirming.'); setSaving(false); return; }
        if (duplicateInfo && !allowDuplicate) {
          Alert.alert('Already exists', `"${d.name}" is already in stock (${duplicateInfo.total_stock} units). Tap Confirm again to create a separate entry, or Cancel and add stock in Stock tab.`, [{ text: 'Cancel', style: 'cancel' }, { text: 'Create anyway', onPress: () => setAllowDuplicate(true) }]);
          setSaving(false); return;
        }
        const barcode = d.barcode || await generateUniqueBarcode(orgId);
        const result = await addProduct({
          org_id: orgId, name: d.name.trim(), sku: `SKU-${Date.now()}`, barcode,
          item_size: d.size || '', quantity: Number(d.qty) || 1, category: 'General',
          price: Number(d.price) || 0, cost: Number(d.cost) || 0, safety_stock: 10,
          image_url: null, expiry_date: d.expiryDate ? toISODate(d.expiryDate) : undefined,
          supplier: d.supplier || undefined, batch_no: d.batchNo || undefined,
          receiver_name: pendingReceiverName.trim() || approvedByName,
          receiver_branch: pendingReceiverBranch.trim() || 'Main Warehouse',
          registered_by_name: approvedByName,
          approved_by_name: approvedByName,
        } as any);
        if (!result.success) throw new Error(result.error || 'Could not add product.');
        addMsg('agent', `Confirmed. "${d.name}" has been added to inventory. Approved by: ${approvedByName}`, undefined, true);
      }
      setShowConfirmModal(false); setPendingAction(null); resetApproveState();
    } catch (err: any) { Alert.alert('Action failed', err?.message || 'Please try again.'); }
    setSaving(false);
  };

  const isLink = (data: string) => {
    const d = data.toLowerCase();
    return data.startsWith('http://') || data.startsWith('https://') || data.startsWith('www.') || data.includes('://') || d.includes('qrco.de') || d.includes('qru.') || d.includes('rfc.frl');
  };

  const onBarcodeScanned = (result: any) => {
    if (scannedRef.current) return;
    scannedRef.current = true;
    const data = result?.data || result?.raw || '';
    if (!data) { scannedRef.current = false; return; }
    setShowBarcode(false);
    const cleanData = data.trim();
    if (scanMode === 'website') {
      if (isLink(cleanData)) {
        const url = cleanData.startsWith('www.') ? `https://${cleanData}` : cleanData;
        setScannedLink(url); setShowVerifyModal(true);
        addMsg('user', 'Scanned link');
        addMsg('agent', 'Website link found. Tap Open Website below to visit it.', undefined, true);
      } else { addMsg('agent', 'That is not a website QR code. Scan a website QR code.', undefined, true); }
      setTimeout(() => { scannedRef.current = false; }, 1000);
      return;
    }
    if (isLink(cleanData)) {
      addMsg('agent', 'That is a website link, not a product barcode. Use the top SCAN ME for website links.', undefined, true);
      setTimeout(() => { scannedRef.current = false; }, 1000);
      return;
    }
    addMsg('user', `Barcode: ${cleanData}`);
    (async () => {
      try {
        const session = await getAuthSession();
        const orgId = session?.user?.org_id;
        if (orgId) {
          const all = await getInventory(orgId);
          const prod = all.find((p: any) => String(p.barcode || '') === cleanData || String(p.sku || '').toUpperCase() === cleanData.toUpperCase());
          if (prod) {
            addMsg('agent', `Found in inventory:\n${prod.name}\nSKU: ${prod.sku}\nPrice: ${currencySymbol}${prod.price || 0}\nStock: ${prod.total_stock ?? 'Not available'}\nExpiry: ${prod.expiry_date ? formatDate(prod.expiry_date) : 'Not set'}`, undefined, true);
            setTimeout(() => { scannedRef.current = false; }, 1000);
            return;
          }
        }
      } catch (e) { console.warn('Barcode lookup error:', e); }
      resetApproveState();
      setEditName(`Product ${cleanData.slice(-6)}`); setEditQty('1'); setEditSize('');
      setEditExpiry(''); setEditBatch(''); setEditSupplier(''); setEditPrice('0'); setEditCost('0');
      setLastParsed({ name: `Product ${cleanData.slice(-6)}`, qty: '1', detectedText: `Barcode ${cleanData}`, imageUri: '', barcode: cleanData });
      addMsg('agent', `Barcode ${cleanData} is not in inventory. Review to register:`, undefined, true);
      setShowApproveModal(true);
      setTimeout(() => { scannedRef.current = false; }, 1000);
    })();
  };

  // Review & Approve: validate -> open approval-name popup -> doHandleApproveAndRegister(name)
  const handleApproveAndRegister = async () => {
    if (!editName.trim()) { setNameError(true); Alert.alert('Product name required', 'Enter the product name.'); return; }
    setNameError(false);
    if ((parseFloat(editPrice) || 0) <= 0) { setPriceError(true); Alert.alert('Selling price required', 'Enter a selling price above 0. It cannot be 0.'); return; }
    setPriceError(false);
    if (!editExpiry.trim() && !noExpiry) { setExpiryError(true); Alert.alert('Expiry date required', 'Enter expiry date, or tick "No expiry on label" if the label truly has none.'); return; }
    setExpiryError(false);
    if (duplicateInfo && !allowDuplicate) {
      Alert.alert('Already exists', `"${editName.trim()}" is already in stock (${duplicateInfo.total_stock} units at ${currencySymbol}${duplicateInfo.price}).\n\nTap "Create anyway" then Approve again to create a separate entry, or Cancel and add stock in Stock tab.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'View in Stock', onPress: () => { setShowApproveModal(false); router.push('/inventory' as any); } },
        { text: 'Create anyway', onPress: () => setAllowDuplicate(true) },
      ]);
      return;
    }
    setApprovalName('');
    setShowNameApprovalModal(true);
  };

  const doHandleApproveAndRegister = async (approvedByName: string) => {
    setSaving(true);
    try {
      const session = await getAuthSession();
      const user = (session as any)?.user || null;
      const orgId = user?.org_id;
      if (!orgId || !user) { Alert.alert('Login required', 'Please log in again to register products.'); router.replace('/phone-login'); return; }
      const barcode = lastParsed?.barcode || await generateUniqueBarcode(orgId);
      const rawImages = lastParsed?.images?.length ? lastParsed.images : (lastParsed?.imageUri ? [lastParsed.imageUri] : []);
      const sku = `SKU-${Date.now()}`;
      const images = await uploadProductImagesToStorage(orgId, sku, rawImages);
      const result = await addProduct({
        org_id: orgId, name: editName.trim(), sku, barcode,
        item_size: editSize || '', quantity: parseInt(editQty) || 1, category: 'General',
        price: parseFloat(editPrice) || 0, cost: parseFloat(editCost) || 0, safety_stock: 10,
        image_url: images[0] || null, images, expiry_date: editExpiry ? toISODate(editExpiry) : undefined,
        supplier: editSupplier || undefined, batch_no: editBatch || undefined,
        receiver_name: editReceiverName.trim() || approvedByName,
        receiver_branch: editReceiverBranch.trim() || 'Main Warehouse',
        registered_by_name: approvedByName,
        approved_by_name: approvedByName,
      } as any);
      if (!result.success) throw new Error(result.error || 'Failed to save product');
      addMsg('agent', `Registered "${editName}"${editExpiry ? `, Expiry: ${formatDate(toISODate(editExpiry))}` : ' (no expiry on label)'}. Supplier: ${editSupplier || '-'}. Received by: ${editReceiverName.trim() || approvedByName} (${editReceiverBranch.trim() || 'Main Warehouse'}). Approved by: ${approvedByName}.`, undefined, true);
      setShowNameApprovalModal(false);
      setShowApproveModal(false); setEditName(''); setEditQty('1'); setEditSize(''); setEditExpiry(''); setEditBatch(''); setEditSupplier(''); setEditPrice('0'); setEditCost('0'); setLastParsed(null);
      resetApproveState();
    } catch (err: any) { Alert.alert('Registration failed', err?.message || 'Please try again.'); }
    setSaving(false);
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={90}
    >
      <View
        style={styles.header}
        onTouchStart={() => {
          if (showAgentTipRef.current) dismissAgentTip();
        }}
      >
        <View style={{ flex: 1, minWidth: 0, marginRight: 6 }}>
          <Text style={styles.headerTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>SmartStock Agent</Text>
          <Text style={styles.headerSub} numberOfLines={2}>{scannedLink ? 'Link ready - tap Open Website below' : 'Ask, scan a label, or record a disposal'}</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 4, flexShrink: 0, alignItems: 'center' }}>
          <TouchableOpacity
            onPress={() => (
              voiceState === 'speaking'
                ? interruptAssistant({ autoListen: true })
                : voiceSessionActive
                ? endVoiceSession()
                : listening
                ? startListeningLegacy()
                : startVoiceSession()
            )}
            style={[styles.voicePillBtn, (voiceState === 'speaking' || voiceSessionActive || listening) && styles.voicePillBtnActive]}
          >
            <Ionicons
              name={voiceState === 'speaking' ? 'stop' : voiceSessionActive ? 'radio' : listening ? 'stop-outline' : 'mic-outline'}
              size={13}
              color={(voiceState === 'speaking' || voiceSessionActive || listening) ? '#fff' : '#FDF6E9'}
            />
            <Text style={styles.onText}>
              {voiceState === 'speaking' ? 'Interrupt' : voiceSessionActive ? 'End' : listening ? 'Stop' : 'Voice'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setMuted(m => { const next = !m; if (next) stopSpeaking(); return next; })} style={[styles.headerIconBtn, muted && { opacity: 0.5 }]}><Ionicons name={muted ? 'volume-mute-outline' : 'volume-high-outline'} size={14} color="#FDF6E9" /></TouchableOpacity>
          <TouchableOpacity onPress={() => openMemoryModal('history')} style={styles.headerIconBtn}><Ionicons name="time-outline" size={14} color="#FDF6E9" /></TouchableOpacity>
          <TouchableOpacity onPress={startNewConversation} style={styles.headerIconBtn}><Ionicons name="add-outline" size={16} color="#FDF6E9" /></TouchableOpacity>
          <TouchableOpacity onPress={handleTopScanMe} style={styles.onBadge}>
            <Ionicons name="globe-outline" size={13} color="#FDF6E9" /><Text style={styles.onText}>Scan</Text>
          </TouchableOpacity>
        </View>
      </View>
      {voiceState === 'speaking' ? (
        <View style={styles.voiceBar}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={[styles.voiceDot, { backgroundColor: '#F59E0B' }]} />
            <Text style={styles.voiceStateText} numberOfLines={1}>Speaking...</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <TouchableOpacity
              onPress={() => interruptAssistant({ autoListen: true })}
              style={styles.interruptBtn}
              activeOpacity={0.85}
            >
              <Text style={styles.interruptBtnText}>⏹ Interrupt</Text>
            </TouchableOpacity>
            {voiceSessionActive ? (
              <TouchableOpacity onPress={endVoiceSession} style={[styles.voiceCtrlBtn, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}>
                <Text style={styles.voiceCtrlText}>End</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      ) : voiceState === 'interrupted' ? (
        <View style={styles.voiceBar}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={[styles.voiceDot, { backgroundColor: '#F97316' }]} />
            <Text style={styles.voiceStateText} numberOfLines={1}>Interrupted — I'm listening...</Text>
          </View>
          {listening ? (
            <TouchableOpacity
              onPress={async () => {
                stopSilenceMonitor();
                await cancelRecording();
                listeningRef.current = false;
                setListening(false);
                setVoiceFallbackBanner(null);
                setVoiceStateSafe('idle');
              }}
              style={[styles.voiceCtrlBtn, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}
            >
              <Text style={styles.voiceCtrlText}>Cancel</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : voiceState === 'processing' ? (
        <View style={styles.voiceBar}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <ActivityIndicator size="small" color="#38BDF8" />
            <Text style={styles.voiceStateText}>Processing...</Text>
          </View>
          <TouchableOpacity
            onPress={() => interruptAssistant({ autoListen: false })}
            style={[styles.voiceCtrlBtn, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}
          >
            <Text style={styles.voiceCtrlText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      ) : voiceSessionActive ? (
        <View style={styles.voiceBar}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={[
                styles.voiceDot,
                voiceState === 'listening' && { backgroundColor: vadPaused ? '#F59E0B' : '#10B981' },
                voiceState === 'muted' && { backgroundColor: '#8AA99B' },
                voiceState === 'error' && { backgroundColor: '#EF4444' },
              ]} />
              <Text style={styles.voiceStateText}>
                {voiceState === 'listening' ? (vadPaused ? 'You paused...' : 'Listening...') :
                 voiceState === 'muted' ? 'Mic Muted' :
                 voiceState === 'error' ? (voiceError || 'Connection error') : 'Voice Ready'}
              </Text>
            </View>
            {liveTranscript ? <Text style={styles.liveTranscriptText} numberOfLines={1}>“{liveTranscript}”</Text> : null}
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <TouchableOpacity onPress={toggleVoiceMute} style={[styles.voiceCtrlBtn, voiceMuted && { backgroundColor: '#F59E0B' }]}>
              <Ionicons name={voiceMuted ? 'mic-off-outline' : 'mic-outline'} size={14} color={voiceMuted ? '#0B3B2E' : '#FDF6E9'} />
              <Text style={[styles.voiceCtrlText, voiceMuted && { color: '#0B3B2E' }]}>{voiceMuted ? 'Resume' : 'Mute'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={endVoiceSession} style={[styles.voiceCtrlBtn, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}>
              <Text style={styles.voiceCtrlText}>End</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (listening || voiceFallbackBanner) ? (
        keyboardVisible ? (
          <View style={styles.voicePillCollapsedRow}>
            <TouchableOpacity
              onPress={listening ? startListeningLegacy : startListening}
              style={styles.voicePillCollapsed}
              activeOpacity={0.8}
            >
              <View style={[styles.voiceDot, { backgroundColor: listening ? (vadPaused ? '#F59E0B' : '#10B981') : '#F59E0B' }]} />
              <Text style={styles.voicePillCollapsedText} numberOfLines={1}>
                {holdToTalkActive ? 'Hold to Talk' : vadPaused ? 'You paused...' : listening ? 'Listening... (auto-stop)' : 'Tap-to-talk'}
              </Text>
              <Text style={styles.voicePillCollapsedAction}>{listening ? 'Stop' : 'Record'}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.voiceBar}>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View
                style={[
                  styles.voiceDot,
                  {
                    backgroundColor: holdToTalkActive
                      ? '#F59E0B'
                      : vadPaused
                      ? '#F59E0B'
                      : listening
                      ? (vadSpeechDetected || audioLevel > 0.2 ? '#10B981' : '#EF4444')
                      : '#F59E0B',
                    transform: [{ scale: listening ? 1 + audioLevel * 0.45 : 1 }],
                  },
                ]}
              />
              {listening ? (
                <View style={styles.waveformWrap}>
                  {[0.45, 0.8, 1.0, 0.7, 0.5].map((mult, idx) => (
                    <View
                      key={idx}
                      style={[
                        styles.waveformBar,
                        { height: Math.max(4, Math.round(4 + audioLevel * 14 * mult)) },
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              <Text style={[styles.voiceStateText, { flex: 1 }]} numberOfLines={2}>
                {holdToTalkActive
                  ? 'Listening (Hold to Talk — release to send)'
                  : vadPaused
                  ? 'You paused...'
                  : listening
                  ? 'Listening... (auto-stop when you pause)'
                  : voiceFallbackBanner}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {listening ? (
                <>
                  <TouchableOpacity onPress={startListeningLegacy} style={[styles.voiceCtrlBtn, { backgroundColor: '#F59E0B' }]}>
                    <Text style={[styles.voiceCtrlText, { color: '#0B3B2E' }]}>Stop</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={async () => {
                      stopSilenceMonitor();
                      await cancelRecording();
                      listeningRef.current = false;
                      setListening(false);
                      setVoiceFallbackBanner(null);
                    }}
                    style={[styles.voiceCtrlBtn, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}
                  >
                    <Text style={styles.voiceCtrlText}>Cancel</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <TouchableOpacity onPress={startListeningLegacy} style={[styles.voiceCtrlBtn, { backgroundColor: '#F59E0B' }]}>
                    <Text style={[styles.voiceCtrlText, { color: '#0B3B2E' }]}>Record</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setVoiceFallbackBanner(null)} style={styles.voiceCtrlBtn}>
                    <Text style={styles.voiceCtrlText}>Close</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        )
      ) : null}
      <ScrollView
        ref={chatScrollRef}
        style={styles.chat}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        keyboardShouldPersistTaps="handled"
        onTouchStart={() => {
          if (showAgentTipRef.current) dismissAgentTip();
        }}
      >
        {msgs.map((m, i) => (
          <TouchableOpacity
            key={i}
            onPress={() => m.role === 'agent' && speak(m.text, m.speechText)}
            onLongPress={() => m.role === 'agent' && handleCopyReply(m.text, i)}
            style={[styles.bubble, m.role === 'user' ? styles.userBubble : styles.agentBubble]}
            activeOpacity={0.85}
          >
            {m.usedWebSearch ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6 }}>
                <Ionicons name="globe-outline" size={12} color="#10B981" />
                <Text style={{ color: '#10B981', fontSize: 10, fontWeight: '800' }}>WEB RESEARCHED</Text>
              </View>
            ) : null}
            {m.image ? <Image source={{ uri: m.image }} style={{ width: '100%', height: 160, borderRadius: 10, marginBottom: 8 }} /> : null}
            <Text style={styles.bubbleText} selectable>{m.text}</Text>
            {m.sources && m.sources.length > 0 ? (
              <View style={{ marginTop: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#2A4A3E' }}>
                <Text style={{ color: '#8AA99B', fontSize: 10, fontWeight: '700', marginBottom: 4 }}>Sources:</Text>
                {m.sources.slice(0, 3).map((src, idx) => (
                  <TouchableOpacity key={idx} onPress={() => Linking.openURL(src.url).catch(() => {})}>
                    <Text style={{ color: '#93C5FD', fontSize: 11, textDecorationLine: 'underline', marginBottom: 2 }} numberOfLines={1}>
                      {src.title || src.url}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: m.role === 'agent' ? 'space-between' : 'flex-end', marginTop: 6 }}>
              {m.role === 'agent' ? (
                <TouchableOpacity onPress={() => handleCopyReply(m.text, i)} style={styles.copyBtn} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                  <Ionicons name={copiedIdx === i ? 'checkmark-outline' : 'copy-outline'} size={12} color={copiedIdx === i ? '#10B981' : '#8AA99B'} />
                  <Text style={[styles.copyBtnText, copiedIdx === i && { color: '#10B981' }]}>{copiedIdx === i ? 'Copied' : 'Copy'}</Text>
                </TouchableOpacity>
              ) : null}
              <Text style={{ color: '#8AA99B', fontSize: 10 }}>{m.time}</Text>
            </View>
          </TouchableOpacity>
        ))}
        {(ocrLoading || chatLoading) && <View style={[styles.bubble, styles.agentBubble]}><ActivityIndicator color="#FDF6E9" /><Text style={styles.bubbleText}>{ocrLoading ? 'Reading label...' : 'Thinking...'}</Text></View>}
      </ScrollView>
      {showAgentTip ? (
        <View style={[styles.agentTipWrap, keyboardVisible && { bottom: 108 }]} pointerEvents="box-none">
          <View style={styles.agentTipPill}>
            <Text style={styles.agentTipText} numberOfLines={2}>
              Tap 🎤 to talk. Tap Interrupt to stop me anytime while I'm speaking.
            </Text>
            <TouchableOpacity onPress={dismissAgentTip} style={styles.agentTipGotItBtn} activeOpacity={0.8}>
              <Text style={styles.agentTipGotItText}>Got it</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={dismissAgentTip} style={styles.agentTipCloseBtn} accessibilityLabel="Dismiss tip">
              <Text style={styles.agentTipCloseText}>✕</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.agentTipArrow} />
        </View>
      ) : null}
      <View
        style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#0F241D' }}
        onTouchStart={() => {
          if (showAgentTipRef.current) dismissAgentTip();
        }}
      >
        <TouchableOpacity onPress={() => setForceWebSearch(v => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: forceWebSearch ? '#10B981' : '#1E3A30', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 }}>
          <Ionicons name="globe-outline" size={13} color={forceWebSearch ? '#0B3B2E' : '#FDF6E9'} />
          <Text style={{ color: forceWebSearch ? '#0B3B2E' : '#FDF6E9', fontSize: 11, fontWeight: '700' }}>{forceWebSearch ? 'Web Search: ON' : 'Web Search: Auto'}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => handleSend('What is the current USD to NGN exchange rate today?')} style={{ backgroundColor: '#1E3A30', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 }}>
          <Text style={{ color: '#FDF6E9', fontSize: 11, fontWeight: '600' }}>USD/NGN Rate</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => handleSend('What items expire in the next 7 days?')} style={{ backgroundColor: '#1E3A30', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 }}>
          <Text style={{ color: '#FDF6E9', fontSize: 11, fontWeight: '600' }}>Expiring Soon</Text>
        </TouchableOpacity>
      </View>
      {!keyboardVisible ? (
        <View style={styles.holdToTalkRow}>
          <Pressable
            onPressIn={handleHoldToTalkIn}
            onPressOut={handleHoldToTalkOut}
            style={({ pressed }) => [
              styles.holdToTalkBtn,
              (pressed || holdToTalkActive) && styles.holdToTalkBtnActive,
            ]}
          >
            <Ionicons
              name={holdToTalkActive ? 'radio-button-on' : 'mic'}
              size={16}
              color={holdToTalkActive ? '#0B3B2E' : '#FDF6E9'}
            />
            <Text style={[styles.holdToTalkText, holdToTalkActive && { color: '#0B3B2E' }]}>
              {holdToTalkActive ? 'Release to Send...' : 'Hold to Talk (for noisy road)'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {pendingImage ? (
        <View style={styles.pendingImageBar}>
          <Image source={{ uri: pendingImage.uri }} style={styles.pendingThumb} />
          <Text style={styles.pendingLabel} numberOfLines={1}>Photo attached — ask or tap Send</Text>
          <TouchableOpacity
            onPress={() => {
              const img = pendingImage;
              setPendingImage(null);
              addMsg('user', 'Label photo', img.uri);
              readLabel(img.base64, img.uri, false);
            }}
            style={styles.scanLabelChip}
          >
            <Text style={styles.scanLabelChipText}>Scan Label</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setPendingImage(null)} style={{ padding: 4 }}>
            <Ionicons name="close-circle" size={20} color="#CBD5E1" />
          </TouchableOpacity>
        </View>
      ) : null}
      <View style={[styles.inputBar, keyboardVisible && { paddingBottom: 10 }]}>
        <TouchableOpacity onPress={() => pickImageFromGallery(false)} style={styles.iconBtn}><Ionicons name="image-outline" size={20} color="#FDF6E9" /></TouchableOpacity>
        <TouchableOpacity onPress={() => pickImageFromCamera(false)} style={styles.iconBtn}><Ionicons name="camera-outline" size={20} color="#FDF6E9" /></TouchableOpacity>
        <TouchableOpacity onPress={handleBottomScanMe} style={styles.scanBtn}><Ionicons name="barcode-outline" size={16} color="#0B3B2E" /><Text style={{ color: '#0B3B2E', fontSize: 8, fontWeight: '800' }}>SCAN</Text></TouchableOpacity>
        <TouchableOpacity onPress={startListening} style={[styles.iconBtn, (listening || (voiceSessionActive && !voiceMuted)) && { backgroundColor: '#EF4444' }]}><Ionicons name={(listening || voiceSessionActive) ? 'stop-outline' : 'mic-outline'} size={20} color="#FDF6E9" /></TouchableOpacity>
        <TextInput
          value={input}
          onFocus={() => {
            if (showAgentTipRef.current) dismissAgentTip();
            if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
              interruptAssistant({ autoListen: false });
            }
          }}
          onChangeText={(val) => {
            if (showAgentTipRef.current) dismissAgentTip();
            if (voiceStateRef.current === 'speaking' || isCurrentlySpeaking()) {
              interruptAssistant({ autoListen: false });
            }
            setInput(val);
          }}
          placeholder={pendingImage ? 'Ask about this image or tap Send...' : 'Type a message...'}
          placeholderTextColor="#8AA99B"
          style={styles.input}
          multiline
          submitBehavior="submit"
          onSubmitEditing={() => handleSend()}
          returnKeyType="send"
        />
        <TouchableOpacity onPress={() => handleSend()} style={styles.sendBtn}><Ionicons name="send" size={18} color="#fff" /></TouchableOpacity>
      </View>

      <Modal visible={showVerifyModal} transparent animationType="slide" onRequestClose={() => setShowVerifyModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <View style={{ alignItems: 'center' }}>
              <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="globe-outline" size={28} color="#FDF6E9" /></View>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800', marginTop: 12 }}>Website Link Found</Text>
              <Text style={{ color: '#8AA99B', fontSize: 13, marginTop: 6, textAlign: 'center' }}>Tap below to open it in your browser</Text>
              <Text style={{ color: '#FDF6E9', fontSize: 12, marginTop: 8, textAlign: 'center' }}>{scannedLink}</Text>
              <TouchableOpacity onPress={() => { Linking.openURL(scannedLink); setScannedLink(''); setShowVerifyModal(false); }} style={{ backgroundColor: '#0B3B2E', paddingVertical: 16, width: '100%', borderRadius: 12, marginTop: 18, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 }}>
                <Ionicons name="open-outline" size={18} color="#fff" /><Text style={{ color: '#fff', fontWeight: '800', fontSize: 15 }}>Open Website</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => { setScannedLink(''); setShowVerifyModal(false); }} style={{ backgroundColor: '#1E3A30', paddingVertical: 14, width: '100%', borderRadius: 12, marginTop: 10, alignItems: 'center' }}>
                <Text style={{ color: '#fff', fontWeight: '700' }}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showConfirmModal} transparent animationType="slide" onRequestClose={() => setShowConfirmModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800' }}>Confirm Action</Text>
            <Text style={{ color: '#8AA99B', fontSize: 13, marginTop: 6 }}>Review before saving. This action will be recorded.</Text>
            {duplicateInfo && pendingAction?.kind === 'addProduct' ? (
              <View style={{ backgroundColor: '#7F1D1D', borderRadius: 12, padding: 12, marginTop: 12 }}>
                <Text style={{ color: '#FECACA', fontWeight: '800' }}>⚠️ Already in stock</Text>
                <Text style={{ color: '#FECACA', fontSize: 12, marginTop: 4 }}>{duplicateInfo.name} - {duplicateInfo.total_stock} units at {currencySymbol}{duplicateInfo.price}</Text>
              </View>
            ) : null}
            {pendingAction?.kind === 'recordDisposal' ? (
              <View style={{ backgroundColor: '#1E3A30', borderRadius: 12, padding: 14, marginTop: 14 }}>
                <Text style={{ color: '#FDF6E9', fontWeight: '700' }}>{pendingAction.data.qty} x {pendingAction.data.product?.name}</Text>
                <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 6 }}>Outcome: {pendingAction.data.action === 'exchanged' ? 'Exchanged' : pendingAction.data.action === 'replaced' ? 'Replaced' : 'Thrown Away'}</Text>
                <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 2 }}>Total value: {currencySymbol}{Number(pendingAction.data.total || 0).toLocaleString('en-GB')}</Text>
              </View>
            ) : pendingAction?.kind === 'addProduct' ? (
              <View style={{ backgroundColor: '#1E3A30', borderRadius: 12, padding: 14, marginTop: 14 }}>
                <Text style={{ color: '#FDF6E9', fontWeight: '700' }}>{pendingAction.data.name}</Text>
                <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 6 }}>Quantity: {pendingAction.data.qty || 1}{pendingAction.data.expiryDate ? `  •  Expiry: ${formatDate(toISODate(pendingAction.data.expiryDate))}` : ''}</Text>
                <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 2 }}>Price: {currencySymbol}{pendingAction.data.price}  •  Cost: {currencySymbol}{pendingAction.data.cost}</Text>
              </View>
            ) : null}
            <Text style={styles.label}>Receiver Name (who received from vendor)</Text>
            <TextInput value={pendingReceiverName} onChangeText={setPendingReceiverName} style={styles.editInput} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" />
            <Text style={styles.label}>Receiver Branch</Text>
            <TextInput value={pendingReceiverBranch} onChangeText={setPendingReceiverBranch} style={styles.editInput} placeholder="Main Warehouse" placeholderTextColor="#8AA99B" />
            <Text style={styles.label}>TYPE YOUR FULL NAME TO APPROVE *</Text>
            <TextInput value={pendingApprovalName} onChangeText={setPendingApprovalName} style={styles.editInput} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" autoCapitalize="words" />
            {!pendingApprovalName.trim() ? <Text style={{ color: '#FCA5A5', fontSize: 12, marginTop: 6 }}>You must type your full name. The action will not run without it.</Text> : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
              <TouchableOpacity onPress={() => { setShowConfirmModal(false); setPendingAction(null); resetApproveState(); }} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity onPress={executePendingAction} style={[styles.primaryBtn, { flex: 1, backgroundColor: pendingApprovalName.trim() ? '#0B3B2E' : '#334155' }]} disabled={saving || !pendingApprovalName.trim()}>{saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Confirm</Text>}</TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showApproveModal} transparent animationType="slide" onRequestClose={() => setShowApproveModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800' }}>Review & Approve</Text>
              <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 6 }}>Check the details read from the label, or scan another side before approving.</Text>
              {(lastParsed?.images?.length || lastParsed?.imageUri) ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12 }} contentContainerStyle={{ gap: 8 }}>
                  {(lastParsed?.images?.length ? lastParsed.images : [lastParsed?.imageUri!]).map((imgUri, idx) => (
                    <Image key={`${imgUri}_${idx}`} source={{ uri: imgUri }} style={{ width: 130, height: 130, borderRadius: 10 }} />
                  ))}
                </ScrollView>
              ) : null}
              {(!lastParsed?.images || lastParsed.images.length < 4) && (
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                  <TouchableOpacity onPress={() => pickImageFromCamera(true)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30', paddingVertical: 10, borderWidth: 1, borderColor: '#2A4A3E' }]}>
                    <Text style={{ color: '#FDF6E9', fontSize: 12, fontWeight: '700' }}>+ Snap Back/Expiry Side</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => pickImageFromGallery(true)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30', paddingVertical: 10, borderWidth: 1, borderColor: '#2A4A3E' }]}>
                    <Text style={{ color: '#FDF6E9', fontSize: 12, fontWeight: '700' }}>+ Add Photo</Text>
                  </TouchableOpacity>
                </View>
              )}
              {duplicateInfo ? (
                <View style={{ backgroundColor: '#7F1D1D', borderRadius: 12, padding: 12, marginTop: 12 }}>
                  <Text style={{ color: '#FECACA', fontWeight: '800' }}>⚠️ Already in stock - check before approving</Text>
                  <Text style={{ color: '#FECACA', fontSize: 12, marginTop: 4 }}>{duplicateInfo.name} - {duplicateInfo.total_stock} units at {currencySymbol}{duplicateInfo.price}{duplicateInfo.expiry_date ? `, Exp ${formatDate(duplicateInfo.expiry_date)}` : ''}</Text>
                  <Text style={{ color: '#FECACA', fontSize: 12, marginTop: 4 }}>Price + cost pre-filled from last entry. Tap Approve once to see options, Approve again to force-create.</Text>
                </View>
              ) : null}
              <Text style={styles.label}>Product Name *</Text>
              <TextInput value={editName} onChangeText={(t) => { setEditName(t); if (t.trim()) setNameError(false); }} style={[styles.editInput, nameError ? { borderColor: '#EF4444', borderWidth: 2 } : {}]} placeholder="Product name" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Quantity</Text><TextInput value={editQty} onChangeText={setEditQty} keyboardType="numeric" style={styles.editInput} placeholder="1" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Size (e.g. 100ml, 1L)</Text><TextInput value={editSize} onChangeText={setEditSize} style={styles.editInput} placeholder="e.g. 100ml" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Expiry Date (YYYY-MM-DD)</Text><TextInput value={editExpiry} onChangeText={(t) => { setEditExpiry(t); if (t.trim()) setExpiryError(false); }} style={[styles.editInput, expiryError ? { borderColor: '#EF4444', borderWidth: 2 } : {}]} placeholder="e.g. 2026-11-01" placeholderTextColor="#8AA99B" />
              <TouchableOpacity onPress={() => { setNoExpiry(v => !v); setExpiryError(false); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: noExpiry ? '#FDF6E9' : '#8AA99B', backgroundColor: noExpiry ? '#FDF6E9' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {noExpiry ? <Text style={{ color: '#0B3B2E', fontWeight: '800', fontSize: 14 }}>✓</Text> : null}
                </View>
                <Text style={{ color: '#FDF6E9', fontSize: 13 }}>No expiry on label - save without expiry date</Text>
              </TouchableOpacity>
              {!editExpiry.trim() && !noExpiry ? <Text style={{ color: '#FCA5A5', fontSize: 12, marginTop: 6 }}>Enter expiry date or tick the box above, or Approve will be blocked.</Text> : null}
              <Text style={styles.label}>Batch No</Text><TextInput value={editBatch} onChangeText={setEditBatch} style={styles.editInput} placeholder="e.g. F 0002" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Supplier</Text><TextInput value={editSupplier} onChangeText={setEditSupplier} style={styles.editInput} placeholder="Supplier name" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Receiver Name (who received from vendor)</Text><TextInput value={editReceiverName} onChangeText={setEditReceiverName} style={styles.editInput} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Receiver Branch (branch that received it)</Text><TextInput value={editReceiverBranch} onChangeText={setEditReceiverBranch} style={styles.editInput} placeholder="Main Warehouse" placeholderTextColor="#8AA99B" />
              <Text style={styles.label}>Selling Price *</Text><TextInput value={editPrice} onChangeText={(t) => { setEditPrice(t); if ((parseFloat(t) || 0) > 0) setPriceError(false); }} keyboardType="numeric" style={[styles.editInput, priceError ? { borderColor: '#EF4444', borderWidth: 2 } : {}]} placeholder="0" placeholderTextColor="#8AA99B" />
              {(parseFloat(editPrice) || 0) <= 0 ? <Text style={{ color: '#FCA5A5', fontSize: 12, marginTop: 6 }}>Selling price cannot be 0. Enter price or Approve will be blocked.</Text> : null}
              <Text style={styles.label}>Cost Price</Text><TextInput value={editCost} onChangeText={setEditCost} keyboardType="numeric" style={styles.editInput} placeholder="0" placeholderTextColor="#8AA99B" />
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
                <TouchableOpacity onPress={() => { setShowApproveModal(false); resetApproveState(); }} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity onPress={handleApproveAndRegister} style={[styles.primaryBtn, { flex: 1, backgroundColor: editName.trim() ? '#0B3B2E' : '#334155' }]} disabled={saving}>{saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Approve</Text>}</TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* APPROVAL-NAME POPUP - shown after Review & Approve, before registration */}
      <Modal visible={showNameApprovalModal} transparent animationType="slide" onRequestClose={() => setShowNameApprovalModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modal, { justifyContent: 'flex-start' }]}>
            <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800' }}>Approve Registration</Text>
            <Text style={{ color: '#8AA99B', fontSize: 13, marginTop: 6 }}>{editName.trim()} • Qty {editQty} • Supplier: {editSupplier || '-'} • Batch: {editBatch || '-'} • Received by: {editReceiverName.trim() || '(will use approval name)'} ({editReceiverBranch.trim() || 'Main Warehouse'})</Text>
            <Text style={styles.label}>TYPE YOUR FULL NAME TO APPROVE *</Text>
            <TextInput value={approvalName} onChangeText={setApprovalName} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" style={styles.editInput} autoCapitalize="words" />
            {!approvalName.trim() ? <Text style={{ color: '#FCA5A5', fontSize: 12, marginTop: 6 }}>You must type your full name. Registration will not run without it, and this name will be recorded in history as registered-by + approved-by.</Text> : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
              <TouchableOpacity onPress={() => setShowNameApprovalModal(false)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Back</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => doHandleApproveAndRegister(approvalName.trim())} disabled={!approvalName.trim() || saving} style={[styles.primaryBtn, { flex: 1, backgroundColor: approvalName.trim() ? '#F59E0B' : '#334155' }]}>{saving ? <ActivityIndicator color="#000" /> : <Text style={[styles.primaryText, { color: '#000' }]}>Confirm with Name</Text>}</TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showBarcode} animationType="slide" onRequestClose={() => setShowBarcode(false)}>
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e", "code128", "code39", "qr"] }} onBarcodeScanned={onBarcodeScanned} />
          <View style={{ position: 'absolute', top: 60, left: 0, right: 0, alignItems: 'center' }}><Text style={{ color: '#fff', fontWeight: '700', fontSize: 14, backgroundColor: '#0B3B2E', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 }}>{scanMode === 'website' ? 'Scan website QR' : 'Scan product barcode'}</Text></View>
          <TouchableOpacity onPress={() => setShowBarcode(false)} style={{ position: 'absolute', bottom: 40, alignSelf: 'center', backgroundColor: '#fff', paddingHorizontal: 24, paddingVertical: 14, borderRadius: 24 }}><Text style={{ fontWeight: '800' }}>Close</Text></TouchableOpacity>
        </View>
      </Modal>

      {/* Persistent Conversation History & Saved Memories Modal */}
      <Modal visible={showMemoryModal} transparent animationType="slide" onRequestClose={() => setShowMemoryModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modal, { maxHeight: '88%' }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>Agent Memory & History</Text>
              <TouchableOpacity onPress={() => setShowMemoryModal(false)}>
                <Ionicons name="close-outline" size={24} color="#FDF6E9" />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <TouchableOpacity
                onPress={() => setMemoryTab('history')}
                style={[styles.primaryBtn, { flex: 1, paddingVertical: 9, backgroundColor: memoryTab === 'history' ? '#FDF6E9' : '#1E3A30' }]}
              >
                <Text style={{ color: memoryTab === 'history' ? '#0B3B2E' : '#FDF6E9', fontWeight: '800', fontSize: 12 }}>Conversation History</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setMemoryTab('memories')}
                style={[styles.primaryBtn, { flex: 1, paddingVertical: 9, backgroundColor: memoryTab === 'memories' ? '#FDF6E9' : '#1E3A30' }]}
              >
                <Text style={{ color: memoryTab === 'memories' ? '#0B3B2E' : '#FDF6E9', fontWeight: '800', fontSize: 12 }}>Saved Memories ({memories.length})</Text>
              </TouchableOpacity>
            </View>

            {memoryTab === 'history' ? (
              <>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                  <TextInput
                    value={convSearch}
                    onChangeText={(v) => { setConvSearch(v); refreshMemoryModalData(v); }}
                    placeholder="Search conversations..."
                    placeholderTextColor="#8AA99B"
                    style={[styles.editInput, { flex: 1, marginTop: 0, paddingVertical: 8 }]}
                  />
                  <TouchableOpacity onPress={startNewConversation} style={[styles.primaryBtn, { backgroundColor: '#F59E0B', paddingHorizontal: 14, paddingVertical: 9 }]}>
                    <Text style={{ color: '#0B3B2E', fontWeight: '800', fontSize: 12 }}>+ New</Text>
                  </TouchableOpacity>
                </View>
                {conversationId && (
                  <TouchableOpacity
                    onPress={startNewConversation}
                    style={{ marginBottom: 8, alignSelf: 'flex-start' }}
                  >
                    <Text style={{ color: '#F59E0B', fontSize: 12, fontWeight: '700' }}>Clear Current Chat</Text>
                  </TouchableOpacity>
                )}
                {memoryBusy && <ActivityIndicator color="#FDF6E9" style={{ marginVertical: 8 }} />}
                <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={false}>
                  {conversations.length === 0 ? (
                    <Text style={{ color: '#8AA99B', textAlign: 'center', marginVertical: 24 }}>No saved conversations yet.</Text>
                  ) : (
                    conversations.map((c) => (
                      <View key={c.id} style={{ backgroundColor: '#1E3A30', borderRadius: 10, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: c.id === conversationId ? '#F59E0B' : '#2A4A3E' }}>
                        {renamingConvId === c.id ? (
                          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                            <TextInput value={renameTitle} onChangeText={setRenameTitle} placeholder="New title" placeholderTextColor="#8AA99B" style={[styles.editInput, { flex: 1, marginTop: 0, paddingVertical: 6 }]} />
                            <TouchableOpacity onPress={() => handleRenameConv(c.id)} style={{ backgroundColor: '#10B981', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 }}>
                              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>Save</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <TouchableOpacity onPress={() => selectConversation(c)}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={{ color: '#FDF6E9', fontWeight: '800', fontSize: 14, flex: 1 }} numberOfLines={1}>{c.title || 'Conversation'}</Text>
                              <Text style={{ color: '#8AA99B', fontSize: 10 }}>{c.localOnly ? 'Pending sync' : 'Synced'}</Text>
                            </View>
                            {c.lastMessagePreview ? (
                              <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 3 }} numberOfLines={2}>{c.lastMessagePreview}</Text>
                            ) : null}
                          </TouchableOpacity>
                        )}
                        <View style={{ flexDirection: 'row', gap: 14, marginTop: 8 }}>
                          <TouchableOpacity onPress={() => { setRenamingConvId(c.id); setRenameTitle(c.title || ''); }}>
                            <Text style={{ color: '#38BDF8', fontSize: 11, fontWeight: '700' }}>Rename</Text>
                          </TouchableOpacity>
                          <TouchableOpacity onPress={() => handleDeleteConv(c.id)}>
                            <Text style={{ color: '#FCA5A5', fontSize: 11, fontWeight: '700' }}>Delete</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))
                  )}
                </ScrollView>
              </>
            ) : (
              <>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                  <TextInput
                    value={newMemoryText}
                    onChangeText={setNewMemoryText}
                    placeholder="Add memory or business instruction..."
                    placeholderTextColor="#8AA99B"
                    style={[styles.editInput, { flex: 1, marginTop: 0, paddingVertical: 8 }]}
                  />
                  <TouchableOpacity onPress={handleAddMemory} disabled={memoryBusy} style={[styles.primaryBtn, { backgroundColor: '#10B981', paddingHorizontal: 14, paddingVertical: 9 }]}>
                    <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>Save</Text>
                  </TouchableOpacity>
                </View>
                <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={false}>
                  {memories.length === 0 ? (
                    <Text style={{ color: '#8AA99B', textAlign: 'center', marginVertical: 24 }}>No saved memories yet. Tell Agent "remember ..." or add one above.</Text>
                  ) : (
                    memories.map((m) => (
                      <View key={m.id} style={{ backgroundColor: '#1E3A30', borderRadius: 10, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: '#F59E0B', fontSize: 10, fontWeight: '800', textTransform: 'uppercase' }}>{m.scope} • {m.category}</Text>
                          <Text style={{ color: '#FDF6E9', fontSize: 13, marginTop: 3 }}>{m.content}</Text>
                        </View>
                        <TouchableOpacity onPress={() => handleDeleteMemory(m.id)} style={{ padding: 6 }}>
                          <Ionicons name="trash-outline" size={16} color="#FCA5A5" />
                        </TouchableOpacity>
                      </View>
                    ))
                  )}
                </ScrollView>
              </>
            )}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '800' },
  headerSub: { color: '#8AA99B', fontSize: 11, marginTop: 2, lineHeight: 14 },
  headerIconBtn: { backgroundColor: '#1E3A30', width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  onBadge: { backgroundColor: '#1E3A30', paddingHorizontal: 8, paddingVertical: 6, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: '#2A4A3E', flexShrink: 0 },
  voicePillBtn: { backgroundColor: '#1E3A30', paddingHorizontal: 8, paddingVertical: 6, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: '#2A4A3E', flexShrink: 0 },
  voicePillBtnActive: { backgroundColor: '#EF4444', borderColor: '#EF4444' },
  voiceBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#134E3D', borderBottomWidth: 1, borderBottomColor: '#2A4A3E' },
  voicePillCollapsedRow: { paddingHorizontal: 14, paddingVertical: 4, backgroundColor: '#0F241D', alignItems: 'flex-start' },
  voicePillCollapsed: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#134E3D', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: '#2A4A3E' },
  voicePillCollapsedText: { color: '#FDF6E9', fontSize: 11, fontWeight: '700' },
  voicePillCollapsedAction: { color: '#F59E0B', fontSize: 11, fontWeight: '800', marginLeft: 4 },
  waveformWrap: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 18 },
  waveformBar: { width: 3, borderRadius: 2, backgroundColor: '#10B981' },
  voiceDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#8AA99B' },
  voiceStateText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  liveTranscriptText: { color: '#CBD5E1', fontSize: 11, fontStyle: 'italic', marginTop: 2 },
  voiceCtrlBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#0B3B2E', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  voiceCtrlText: { color: '#FDF6E9', fontSize: 11, fontWeight: '700' },
  interruptBtn: { backgroundColor: '#DC2626', paddingHorizontal: 14, paddingVertical: 7, borderRadius: 14, borderWidth: 1, borderColor: '#FCA5A5' },
  interruptBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  onText: { color: '#FDF6E9', fontSize: 10, fontWeight: '700' },
  chat: { flex: 1 },
  bubble: { padding: 14, borderRadius: 14, marginBottom: 10, maxWidth: '85%' },
  agentBubble: { backgroundColor: '#1E3A30', alignSelf: 'flex-start' },
  userBubble: { backgroundColor: '#0B3B2E', alignSelf: 'flex-end', borderWidth: 1, borderColor: '#2A4A3E' },
  bubbleText: { color: '#FDF6E9', fontSize: 14, lineHeight: 20 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E' },
  copyBtnText: { color: '#8AA99B', fontSize: 10, fontWeight: '700' },
  pendingImageBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#134E3D', borderTopWidth: 1, borderTopColor: '#2A4A3E' },
  pendingThumb: { width: 38, height: 38, borderRadius: 8 },
  pendingLabel: { flex: 1, color: '#FDF6E9', fontSize: 12, fontWeight: '600' },
  scanLabelChip: { backgroundColor: '#FDF6E9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  scanLabelChipText: { color: '#0B3B2E', fontSize: 11, fontWeight: '800' },
  inputBar: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 12, backgroundColor: '#0B3B2E', paddingBottom: 28 },
  holdToTalkRow: { paddingHorizontal: 12, paddingTop: 2, paddingBottom: 6, backgroundColor: '#0F241D' },
  holdToTalkBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#134E3D', borderWidth: 1, borderColor: '#10B981', borderRadius: 20, paddingVertical: 9, paddingHorizontal: 16, minHeight: 40 },
  holdToTalkBtnActive: { backgroundColor: '#F59E0B', borderColor: '#FDE68A' },
  holdToTalkText: { color: '#FDF6E9', fontSize: 13, fontWeight: '800' },
  iconBtn: { backgroundColor: '#1E3A30', width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  scanBtn: { backgroundColor: '#FDF6E9', width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  input: { flex: 1, flexShrink: 1, minWidth: 0, maxHeight: 100, backgroundColor: '#1E3A30', color: '#fff', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20 },
  sendBtn: { backgroundColor: '#1E3A30', width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E', flexShrink: 0 },
  agentTipWrap: { position: 'absolute', bottom: 168, left: 12, right: 12, zIndex: 20, alignItems: 'flex-start' },
  agentTipPill: { maxWidth: '90%', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#10B981', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 6, elevation: 6 },
  agentTipText: { flex: 1, color: '#FFFFFF', fontSize: 12, fontWeight: '600', lineHeight: 16 },
  agentTipGotItBtn: { backgroundColor: '#10B981', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 },
  agentTipGotItText: { color: '#0B3B2E', fontSize: 12, fontWeight: '800' },
  agentTipCloseBtn: { paddingHorizontal: 4, paddingVertical: 4 },
  agentTipCloseText: { color: '#CBD5E1', fontSize: 13, fontWeight: '700' },
  agentTipArrow: { width: 0, height: 0, marginLeft: 148, borderLeftWidth: 7, borderRightWidth: 7, borderTopWidth: 7, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#0B3B2E' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '92%' },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 14, marginBottom: 6, letterSpacing: 0.5 },
  editInput: { backgroundColor: '#1E3A30', color: '#fff', padding: 12, borderRadius: 10 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700', textAlign: 'center' },
});