// services/agentMemoryService.ts
// Offline-first persistent conversation history + long-term memory for SmartStock Agent.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthSession, BACKEND_URL } from './inventoryService';

export type MessageSyncStatus = 'local' | 'pending' | 'synced';

export interface AgentConversationSummary {
  id: string;
  uid?: string;
  org_id?: string;
  title: string;
  summary?: string;
  lastMessagePreview?: string;
  messageCount?: number;
  createdAt: string;
  updatedAt: string;
  localOnly?: boolean;
}

export interface AgentStoredMessage {
  id: string;
  clientId?: string;
  role: 'user' | 'agent';
  text: string;
  speechText?: string;
  image?: string;
  time?: string;
  usedWebSearch?: boolean;
  sources?: Array<{ title: string; url: string }>;
  createdAt: string;
  syncStatus: MessageSyncStatus;
}

export interface AgentMemoryItem {
  id: string;
  uid?: string;
  org_id?: string;
  scope: 'user' | 'org';
  category: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

const convListKey = (uid: string, orgId: string) => `smartstock_agent_convs_${uid}_${orgId}`;
const convMsgsKey = (uid: string, convId: string) => `smartstock_agent_msgs_${uid}_${convId}`;
const memoriesKey = (uid: string, orgId: string) => `smartstock_agent_memories_${uid}_${orgId}`;
const activeConvKey = (uid: string, orgId: string) => `smartstock_agent_active_conv_${uid}_${orgId}`;

async function authedPost(path: string, body: any): Promise<any> {
  const { token } = await getAuthSession();
  if (!token) throw new Error('NO_TOKEN');
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP_${res.status}`);
  return data;
}

async function getUserScope(): Promise<{ uid: string; orgId: string; role: string } | null> {
  const { user } = await getAuthSession();
  const uid = String(user?.uid || '').trim();
  const orgId = String(user?.org_id || '').trim();
  if (!uid || !orgId) return null;
  return { uid, orgId, role: String(user?.role || 'Staff') };
}

export async function getActiveConversationId(): Promise<string | null> {
  const scope = await getUserScope();
  if (!scope) return null;
  return AsyncStorage.getItem(activeConvKey(scope.uid, scope.orgId));
}

export async function setActiveConversationId(convId: string | null): Promise<void> {
  const scope = await getUserScope();
  if (!scope) return;
  if (!convId) {
    await AsyncStorage.removeItem(activeConvKey(scope.uid, scope.orgId));
  } else {
    await AsyncStorage.setItem(activeConvKey(scope.uid, scope.orgId), convId);
  }
}

export async function listConversationsLocal(): Promise<AgentConversationSummary[]> {
  const scope = await getUserScope();
  if (!scope) return [];
  try {
    const raw = await AsyncStorage.getItem(convListKey(scope.uid, scope.orgId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveConversationsLocal(list: AgentConversationSummary[]): Promise<void> {
  const scope = await getUserScope();
  if (!scope) return;
  await AsyncStorage.setItem(convListKey(scope.uid, scope.orgId), JSON.stringify(list.slice(0, 60)));
}

export async function listConversations(search = ''): Promise<AgentConversationSummary[]> {
  const local = await listConversationsLocal();
  try {
    const data = await authedPost('/api/agent/conversations/list', { search });
    const remote: AgentConversationSummary[] = Array.isArray(data?.conversations) ? data.conversations : [];
    if (!search) {
      const mergedMap = new Map<string, AgentConversationSummary>();
      for (const c of local) mergedMap.set(c.id, c);
      for (const c of remote) mergedMap.set(c.id, { ...c, localOnly: false });
      const merged = Array.from(mergedMap.values()).sort((a, b) =>
        String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      );
      await saveConversationsLocal(merged);
      return merged;
    }
    return remote;
  } catch {
    if (!search) return local;
    const q = search.toLowerCase();
    return local.filter((c) => `${c.title || ''} ${c.summary || ''} ${c.lastMessagePreview || ''}`.toLowerCase().includes(q));
  }
}

export async function getConversationMessagesLocal(convId: string): Promise<AgentStoredMessage[]> {
  const scope = await getUserScope();
  if (!scope || !convId) return [];
  try {
    const raw = await AsyncStorage.getItem(convMsgsKey(scope.uid, convId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveConversationMessagesLocal(
  convId: string,
  messages: AgentStoredMessage[],
  title?: string
): Promise<void> {
  const scope = await getUserScope();
  if (!scope || !convId) return;
  await AsyncStorage.setItem(convMsgsKey(scope.uid, convId), JSON.stringify(messages.slice(-200)));
  const list = await listConversationsLocal();
  const idx = list.findIndex((c) => c.id === convId);
  const last = messages[messages.length - 1];
  const now = new Date().toISOString();
  const firstUser = messages.find((m) => m.role === 'user')?.text || '';
  const summary: AgentConversationSummary = {
    id: convId,
    uid: scope.uid,
    org_id: scope.orgId,
    title: title || (idx >= 0 ? list[idx].title : firstUser.slice(0, 60) || 'Conversation'),
    lastMessagePreview: String(last?.text || '').slice(0, 140),
    messageCount: messages.length,
    createdAt: idx >= 0 ? list[idx].createdAt : now,
    updatedAt: now,
    localOnly: messages.some((m) => m.syncStatus !== 'synced'),
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...summary };
  else list.unshift(summary);
  await saveConversationsLocal(list);
}

export async function loadConversationMessages(convId: string): Promise<AgentStoredMessage[]> {
  const local = await getConversationMessagesLocal(convId);
  try {
    const data = await authedPost('/api/agent/conversations/get', { conversationId: convId });
    const remoteMsgs: AgentStoredMessage[] = (Array.isArray(data?.messages) ? data.messages : []).map((m: any) => ({
      id: String(m.id || `m_${Date.now()}`),
      role: m.role === 'assistant' || m.role === 'agent' ? 'agent' : 'user',
      text: String(m.content || m.text || ''),
      usedWebSearch: !!m.usedWebSearch,
      sources: Array.isArray(m.sources) ? m.sources : undefined,
      createdAt: String(m.createdAt || new Date().toISOString()),
      time: m.createdAt ? new Date(m.createdAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: true }) : undefined,
      syncStatus: 'synced' as const,
    }));
    const pendingLocal = local.filter((m) => m.syncStatus !== 'synced');
    const merged = remoteMsgs.length > 0 ? [...remoteMsgs, ...pendingLocal] : local;
    await saveConversationMessagesLocal(convId, merged, data?.conversation?.title);
    return merged;
  } catch {
    return local;
  }
}

export async function syncPendingConversation(convId: string): Promise<boolean> {
  const msgs = await getConversationMessagesLocal(convId);
  const pending = msgs.filter((m) => m.syncStatus !== 'synced');
  if (pending.length === 0) return true;
  try {
    const list = await listConversationsLocal();
    const conv = list.find((c) => c.id === convId);
    await authedPost('/api/agent/conversations/sync', {
      conversationId: convId,
      title: conv?.title,
      messages: pending.map((m) => ({
        clientId: m.clientId || m.id,
        role: m.role === 'agent' ? 'assistant' : 'user',
        content: m.text,
        createdAt: m.createdAt,
      })),
    });
    const updated = msgs.map((m) => ({ ...m, syncStatus: 'synced' as const }));
    await saveConversationMessagesLocal(convId, updated, conv?.title);
    return true;
  } catch {
    return false;
  }
}

export async function syncAllPendingConversations(): Promise<number> {
  const list = await listConversationsLocal();
  let syncedCount = 0;
  for (const c of list) {
    const msgs = await getConversationMessagesLocal(c.id);
    if (msgs.some((m) => m.syncStatus !== 'synced')) {
      const ok = await syncPendingConversation(c.id);
      if (ok) syncedCount++;
    }
  }
  return syncedCount;
}

export async function renameConversation(convId: string, title: string): Promise<boolean> {
  const clean = title.trim().slice(0, 80);
  if (!clean) return false;
  const list = await listConversationsLocal();
  const idx = list.findIndex((c) => c.id === convId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], title: clean, updatedAt: new Date().toISOString() };
    await saveConversationsLocal(list);
  }
  try {
    await authedPost('/api/agent/conversations/rename', { conversationId: convId, title: clean });
    return true;
  } catch {
    return false;
  }
}

export async function deleteConversation(convId: string): Promise<boolean> {
  const scope = await getUserScope();
  if (scope) {
    await AsyncStorage.removeItem(convMsgsKey(scope.uid, convId)).catch(() => {});
  }
  const list = await listConversationsLocal();
  await saveConversationsLocal(list.filter((c) => c.id !== convId));
  try {
    await authedPost('/api/agent/conversations/delete', { conversationId: convId });
    return true;
  } catch {
    return false;
  }
}

export async function listMemoriesLocal(): Promise<AgentMemoryItem[]> {
  const scope = await getUserScope();
  if (!scope) return [];
  try {
    const raw = await AsyncStorage.getItem(memoriesKey(scope.uid, scope.orgId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function listMemories(): Promise<AgentMemoryItem[]> {
  const local = await listMemoriesLocal();
  try {
    const data = await authedPost('/api/agent/memories/list', {});
    const remote: AgentMemoryItem[] = Array.isArray(data?.memories) ? data.memories : [];
    const scope = await getUserScope();
    if (scope) {
      await AsyncStorage.setItem(memoriesKey(scope.uid, scope.orgId), JSON.stringify(remote));
    }
    return remote;
  } catch {
    return local;
  }
}

export async function addMemory(content: string, category = 'note', scopeType: 'user' | 'org' = 'user'): Promise<AgentMemoryItem | null> {
  const data = await authedPost('/api/agent/memories/add', { content, category, scope: scopeType });
  if (data?.memory) {
    const list = await listMemoriesLocal();
    const updated = [data.memory, ...list.filter((m) => m.id !== data.memory.id)];
    const scope = await getUserScope();
    if (scope) await AsyncStorage.setItem(memoriesKey(scope.uid, scope.orgId), JSON.stringify(updated));
    return data.memory;
  }
  return null;
}

export async function deleteMemory(memoryId: string): Promise<boolean> {
  const scope = await getUserScope();
  if (scope) {
    const list = await listMemoriesLocal();
    await AsyncStorage.setItem(
      memoriesKey(scope.uid, scope.orgId),
      JSON.stringify(list.filter((m) => m.id !== memoryId))
    );
  }
  try {
    await authedPost('/api/agent/memories/delete', { memoryId });
    return true;
  } catch {
    return false;
  }
}
