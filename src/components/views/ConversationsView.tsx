import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  Sparkles,
  Mic,
  Pause,
  Play,
  CheckCheck,
  Check,
  Clock,
  AlertTriangle,
  Search,
  MessagesSquare,
  User,
  Zap,
  Paperclip,
  Image as ImageIcon,
  Video,
  FileText,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Download,
  RefreshCw,
  Info,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../../lib/api';
import { supabaseClient } from '../../lib/supabase';
import { Spinner } from '../ui/LoadingState';
import type {
  Contact,
  Conversation,
  MediaFile,
  Message,
  QuickReplyTemplate,
  StaffProfile,
} from '../../types/crm';

type ConversationWithContact = Conversation & { contact: Contact };

function ContactAvatar({
  contact,
  size = 'md',
  onClick,
}: {
  contact: Contact;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [contact.avatar_url]);

  const initials = (contact.full_name || contact.phone_e164 || 'C').slice(0, 2).toUpperCase();
  const isOnline =
    contact.presence_status === 'available' ||
    contact.presence_status === 'composing' ||
    contact.presence_status === 'recording';
  const dim =
    size === 'lg' ? 'w-20 h-20 text-xl' : size === 'sm' ? 'w-9 h-9 text-xs' : 'w-10 h-10 text-xs';

  return (
    <div
      onClick={onClick}
      className={`relative rounded-full shrink-0 ${dim} ${onClick ? 'cursor-pointer' : ''}`}
    >
      {contact.avatar_url && !imgFailed ? (
        <img
          src={contact.avatar_url}
          alt={contact.full_name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full rounded-full object-cover border border-black/10 dark:border-white/10"
        />
      ) : (
        <div className="w-full h-full rounded-full bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 font-display font-bold flex items-center justify-center">
          {initials}
        </div>
      )}
      {isOnline && (
        <span
          title="Online"
          className={`absolute bottom-0 right-0 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-950 ${
            size === 'lg' ? 'w-4 h-4' : 'w-2.5 h-2.5'
          }`}
        />
      )}
    </div>
  );
}

export function ConversationsView() {
  const [conversations, setConversations] = useState<ConversationWithContact[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [profiles, setProfiles] = useState<StaffProfile[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>([]);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);

  // Collapsible pane controls for spacious WhatsApp chat
  const [showChatList, setShowChatList] = useState(true);
  const [showProfilePane, setShowProfilePane] = useState(false);

  // Direct media attachment upload (image / video / document / audio)
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [loadingConversations, setLoadingConversations] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [mobilePane, setMobilePane] = useState<'list' | 'thread' | 'profile'>('list');

  const [search, setSearch] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [sending, setSending] = useState(false);
  const [draftingAi, setDraftingAi] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [dpLightboxUrl, setDpLightboxUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const prevMessageCountRef = useRef<number>(0);

  async function loadReferenceData() {
    try {
      const [staff, media, tpls] = await Promise.all([
        apiFetch<StaffProfile[]>('/api/profiles'),
        apiFetch<MediaFile[]>('/api/media'),
        apiFetch<QuickReplyTemplate[]>('/api/templates').catch(() => [] as QuickReplyTemplate[]),
      ]);
      setProfiles(staff);
      setMediaFiles(media);
      setTemplates(tpls);
    } catch {
      // Non-fatal
    }
  }

  async function loadConversations(isInitial = false) {
    if (isInitial) setLoadingConversations(true);
    try {
      const convs = await apiFetch<ConversationWithContact[]>('/api/conversations');
      setConversations(convs);
      if (!selectedId && convs.length > 0) {
        setSelectedId(convs[0].id);
      }
    } finally {
      if (isInitial) setLoadingConversations(false);
    }
  }

  async function loadMessages(convId: string, showLoader = false) {
    if (showLoader) setLoadingMessages(true);
    try {
      const msgs = await apiFetch<Message[]>(`/api/conversations/${convId}/messages`);
      setMessages(msgs);
    } finally {
      if (showLoader) setLoadingMessages(false);
    }
  }

  useEffect(() => {
    void loadConversations(true);
    void loadReferenceData();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    prevMessageCountRef.current = 0;
    void loadMessages(selectedId, true);

    // Mark chat read (sends WhatsApp blue ticks, subscribes to live presence, and syncs DP/Bio)
    setConversations((prev) =>
      prev.map((c) => (c.id === selectedId ? { ...c, unread_count: 0 } : c))
    );
    void apiFetch(`/api/conversations/${selectedId}/read`, { method: 'POST' })
      .then(() => setTimeout(() => void loadConversations(false), 1200))
      .catch(() => {});

    // Fast 4s live refresh for double/blue ticks, typing status & incoming messages
    const timer = setInterval(() => {
      void loadMessages(selectedId, false);
      void loadConversations(false);
    }, 4000);

    // Instant sync when coming back online or returning to the browser tab
    const handleReconnectOrFocus = () => {
      void loadMessages(selectedId, false);
      void loadConversations(false);
    };
    window.addEventListener('online', handleReconnectOrFocus);
    window.addEventListener('focus', handleReconnectOrFocus);

    const channel = supabaseClient
      ? supabaseClient
          .channel(`crm-inbox-${selectedId}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'messages', filter: `conversation_id=eq.${selectedId}` },
            () => {
              void loadMessages(selectedId, false);
              void loadConversations(false);
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'conversations' },
            () => {
              void loadConversations(false);
            }
          )
          .subscribe()
      : null;

    return () => {
      clearInterval(timer);
      window.removeEventListener('online', handleReconnectOrFocus);
      window.removeEventListener('focus', handleReconnectOrFocus);
      if (channel && supabaseClient) {
        void supabaseClient.removeChannel(channel);
      }
    };
  }, [selectedId]);

  useEffect(() => {
    if (messages.length > prevMessageCountRef.current) {
      messagesEndRef.current?.scrollIntoView({
        behavior: prevMessageCountRef.current === 0 ? 'auto' : 'smooth',
      });
    }
    prevMessageCountRef.current = messages.length;
  }, [messages]);

  useEffect(() => {
    return () => {
      if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    };
  }, [pendingPreviewUrl]);

  const selectedConv = conversations.find((c) => c.id === selectedId) || null;

  function triggerFilePicker(accept: string) {
    setShowAttachMenu(false);
    if (!fileInputRef.current) return;
    fileInputRef.current.accept = accept;
    fileInputRef.current.value = '';
    fileInputRef.current.click();
  }

  function handleFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingFile(file);
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
      setPendingPreviewUrl(URL.createObjectURL(file));
    } else {
      setPendingPreviewUrl(null);
    }
  }

  function clearPendingFile() {
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingFile(null);
    setPendingPreviewUrl(null);
  }

  async function handleSendTextOrMedia(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv || sending) return;

    // 1. Direct Media Upload (Image, Video, Document, Audio)
    if (pendingFile) {
      setSending(true);
      setError(null);
      const caption = draftBody.trim();
      const formData = new FormData();
      formData.append('file', pendingFile);
      if (caption) formData.append('caption', caption);

      try {
        const token = getAuthToken();
        const resp = await fetch(`/api/conversations/${selectedConv.id}/send-media`, {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: formData,
        });
        const data = (await resp.json()) as { ok?: boolean; message?: Message; error?: string };
        if (!resp.ok) throw new Error(data.error || 'Failed to send media.');
        clearPendingFile();
        setDraftBody('');
        if (data.message) {
          setMessages((prev) => [...prev, data.message!]);
          setConversations((prev) =>
            prev.map((c) =>
              c.id === selectedConv.id
                ? {
                    ...c,
                    ai_enabled: false,
                    last_message_preview: data.message!.body,
                    last_message_at: data.message!.created_at,
                  }
                : c
            )
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to send file.');
      } finally {
        setSending(false);
      }
      return;
    }

    // 2. Instant Optimistic Text Send (0ms UI latency)
    if (!draftBody.trim()) return;
    const textToSend = draftBody.trim();
    const optimisticId = `opt_${Date.now()}`;
    const nowIso = new Date().toISOString();
    const optimisticMsg: Message = {
      id: optimisticId,
      conversation_id: selectedConv.id,
      contact_id: selectedConv.contact.id,
      campaign_id: null,
      meta_message_id: null,
      direction: 'outbound',
      sender_type: 'human_admin',
      message_type: 'text',
      body: textToSend,
      media_file_id: null,
      media_url: null,
      meta_media_id: null,
      delivery_status: 'queued',
      error_reason: null,
      classification: null,
      ai_model_used: null,
      created_at: nowIso,
    };

    setDraftBody('');
    setError(null);
    setMessages((prev) => [...prev, optimisticMsg]);
    setConversations((prev) =>
      prev.map((c) =>
        c.id === selectedConv.id
          ? { ...c, ai_enabled: false, last_message_preview: textToSend, last_message_at: nowIso }
          : c
      )
    );
    setSending(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: Message }>(
        `/api/conversations/${selectedConv.id}/send`,
        {
          method: 'POST',
          body: JSON.stringify({ message_type: 'text', body: textToSend }),
        }
      );
      if (res.message) {
        setMessages((prev) => prev.map((m) => (m.id === optimisticId ? res.message : m)));
      }
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      setDraftBody(textToSend);
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  }

  async function handleSendAudio() {
    if (!selectedConv || !selectedAudioId || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: Message }>(
        `/api/conversations/${selectedConv.id}/send`,
        {
          method: 'POST',
          body: JSON.stringify({ message_type: 'audio', media_file_id: selectedAudioId }),
        }
      );
      setSelectedAudioId('');
      setShowVoicePicker(false);
      if (res.message) {
        setMessages((prev) => [...prev, res.message]);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === selectedConv.id
              ? {
                  ...c,
                  ai_enabled: false,
                  last_message_preview: res.message.body,
                  last_message_at: res.message.created_at,
                }
              : c
          )
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send voice message.');
    } finally {
      setSending(false);
    }
  }

  async function handleSuggestAi() {
    if (!selectedConv) return;
    setDraftingAi(true);
    setError(null);
    try {
      const res = await apiFetch<{ suggestion: string }>('/api/ai/suggest-reply', {
        method: 'POST',
        body: JSON.stringify({ conversation_id: selectedConv.id }),
      });
      setDraftBody(res.suggestion);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to draft AI reply.');
    } finally {
      setDraftingAi(false);
    }
  }

  async function handleToggleAi() {
    if (!selectedConv) return;
    setTogglingAi(true);
    try {
      await apiFetch(`/api/conversations/${selectedConv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ai_enabled: !selectedConv.ai_enabled }),
      });
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedConv.id ? { ...c, ai_enabled: !c.ai_enabled } : c))
      );
    } finally {
      setTogglingAi(false);
    }
  }

  async function handleAssignAgent(agentId: string) {
    if (!selectedConv) return;
    await apiFetch(`/api/conversations/${selectedConv.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ assigned_agent_id: agentId || null }),
    });
    await loadConversations(false);
  }

  async function handleSyncContactProfile() {
    if (!selectedConv || syncingProfile) return;
    setSyncingProfile(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; contact: Contact }>(
        `/api/contacts/${selectedConv.contact.id}/sync-profile`,
        { method: 'POST' }
      );
      if (res.contact) {
        setConversations((prev) =>
          prev.map((c) => (c.id === selectedConv.id ? { ...c, contact: res.contact } : c))
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync WhatsApp profile.');
    } finally {
      setSyncingProfile(false);
    }
  }

  const filteredConvs = conversations.filter(
    (c) =>
      !search ||
      c.contact.full_name.toLowerCase().includes(search.toLowerCase()) ||
      c.contact.phone_e164.includes(search)
  );

  function renderDeliveryIcon(status: Message['delivery_status']) {
    if (status === 'read') {
      return (
        <span title="Read (Seen)">
          <CheckCheck className="w-3.5 h-3.5 text-[#53bdeb]" />
        </span>
      );
    }
    if (status === 'delivered') {
      return (
        <span title="Delivered">
          <CheckCheck className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300/80" />
        </span>
      );
    }
    if (status === 'sent') {
      return (
        <span title="Sent">
          <Check className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300/80" />
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span title="Failed">
          <AlertTriangle className="w-3.5 h-3.5 text-red-500" />
        </span>
      );
    }
    return (
      <span title="Sending...">
        <Clock className="w-3 h-3 text-slate-400 opacity-75" />
      </span>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-slate-950">
      {/* Hidden File Input for Image / Video / Document / Audio */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={handleFileChosen}
      />

      {/* Mobile Pane Switcher */}
      <div className="lg:hidden flex items-center border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40 shrink-0">
        {[
          { id: 'list' as const, label: 'Chats', icon: MessagesSquare },
          { id: 'thread' as const, label: 'Chat', icon: Send },
          { id: 'profile' as const, label: 'Info', icon: User },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = mobilePane === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMobilePane(tab.id)}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                active
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Flexible Collapsible WhatsApp Web Layout */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Conversation List (Collapsible on Desktop) */}
        <div
          className={`border-r border-slate-200/80 dark:border-slate-800/80 flex flex-col min-h-0 bg-white dark:bg-slate-950 transition-all duration-200 shrink-0 ${
            mobilePane === 'list' ? 'flex w-full lg:w-80' : 'hidden lg:flex'
          } ${showChatList ? 'lg:w-80' : 'lg:w-0 lg:overflow-hidden lg:border-none'}`}
        >
          <div className="p-3 border-b border-slate-200/80 dark:border-slate-800/80 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search or start chat..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors"
              />
            </div>
          </div>

          <div className="flex-1 rp-scroll divide-y divide-slate-100 dark:divide-slate-900">
            {loadingConversations ? (
              Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="p-3.5 space-y-2">
                  <div className="rp-skeleton h-3.5 w-28 rounded" />
                  <div className="rp-skeleton h-2.5 w-44 rounded" />
                </div>
              ))
            ) : filteredConvs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400 text-center">
                No conversations yet.
              </div>
            ) : (
              filteredConvs.map((c) => {
                const active = c.id === selectedId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(c.id);
                      setMobilePane('thread');
                    }}
                    className={`relative w-full text-left px-3.5 py-3 transition-colors flex items-center gap-3 ${
                      active
                        ? 'bg-emerald-500/10 dark:bg-emerald-500/15'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <ContactAvatar contact={c.contact} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {c.contact.full_name}
                        </span>
                        {c.unread_count > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-600 text-white font-mono text-[10px] font-semibold leading-none">
                            {c.unread_count}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {c.last_message_preview || c.contact.phone_e164}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5">
                        <span className="truncate">{c.contact.lead_classification}</span>
                        <span>·</span>
                        <span className={c.ai_enabled ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                          AI {c.ai_enabled ? 'On' : 'Paused'}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Center WhatsApp Chat Canvas */}
        <div
          className={`flex-1 flex flex-col min-w-0 min-h-0 ${
            mobilePane === 'thread' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!selectedConv ? (
            <div className="flex-1 wa-chat-wallpaper flex items-center justify-center p-8 text-xs text-slate-600 dark:text-slate-400">
              <div className="px-5 py-3 rounded-2xl bg-white/90 dark:bg-slate-900/90 shadow-sm border border-slate-200/70 dark:border-slate-800">
                {loadingConversations
                  ? 'Loading WhatsApp chats...'
                  : 'Select a chat to start messaging.'}
              </div>
            </div>
          ) : (
            <>
              {/* WhatsApp Chat Header */}
              <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-[#f0f2f5] dark:bg-[#202c33] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => setShowChatList((v) => !v)}
                    title={showChatList ? 'Hide chat list' : 'Show chat list'}
                    className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-500 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    {showChatList ? (
                      <PanelLeftClose className="w-4 h-4" />
                    ) : (
                      <PanelLeftOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    )}
                  </button>
                  <ContactAvatar
                    contact={selectedConv.contact}
                    size="sm"
                    onClick={() => {
                      if (selectedConv.contact.avatar_url) {
                        setDpLightboxUrl(selectedConv.contact.avatar_url);
                      } else {
                        setShowProfilePane(true);
                      }
                    }}
                  />
                  <div className="min-w-0 cursor-pointer" onClick={() => setShowProfilePane((v) => !v)}>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-50 truncate">
                      {selectedConv.contact.full_name}
                    </div>
                    <div className="text-[11px] truncate">
                      {selectedConv.contact.presence_status === 'composing' ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400 animate-pulse">
                          typing...
                        </span>
                      ) : selectedConv.contact.presence_status === 'recording' ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400 animate-pulse">
                          recording audio...
                        </span>
                      ) : selectedConv.contact.presence_status === 'available' ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          online
                        </span>
                      ) : (
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          {selectedConv.contact.phone_e164} · {selectedConv.contact.lead_classification}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={togglingAi}
                    onClick={() => void handleToggleAi()}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      selectedConv.ai_enabled
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {togglingAi ? (
                      <Spinner className="w-3.5 h-3.5" />
                    ) : selectedConv.ai_enabled ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{selectedConv.ai_enabled ? 'AI Active' : 'AI Paused'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowProfilePane((v) => !v)}
                    title={showProfilePane ? 'Hide contact info' : 'Show contact info'}
                    className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-500 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    {showProfilePane ? (
                      <PanelRightClose className="w-4 h-4" />
                    ) : (
                      <PanelRightOpen className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {error && (
                <div className="mx-4 mt-2 px-3 py-2 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/90 dark:bg-red-950/70 text-xs text-red-700 dark:text-red-300 flex items-center justify-between shrink-0">
                  <span>{error}</span>
                  <button type="button" onClick={() => setError(null)}>
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* WhatsApp Wallpaper Message Feed */}
              <div className="flex-1 rp-scroll wa-chat-wallpaper px-4 sm:px-8 py-4 space-y-2.5">
                {loadingMessages ? (
                  <div className="space-y-3 py-4">
                    {[false, true, false].map((right, i) => (
                      <div key={i} className={`flex ${right ? 'justify-end' : 'justify-start'}`}>
                        <div className="w-60 p-3 rounded-xl bg-white/85 dark:bg-[#202c33]/85 shadow-sm space-y-2">
                          <div className="rp-skeleton h-3 w-full rounded" />
                          <div className="rp-skeleton h-3 w-2/3 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex justify-center py-10">
                    <span className="px-4 py-1.5 rounded-xl bg-white/85 dark:bg-[#182229]/90 text-xs text-slate-600 dark:text-slate-300 shadow-sm">
                      No messages yet with {selectedConv.contact.full_name}
                    </span>
                  </div>
                ) : (
                  <>
                    {messages.map((m) => {
                      const isOutbound = m.direction === 'outbound';
                      return (
                        <div
                          key={m.id}
                          className={`flex wa-msg-in ${isOutbound ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[80%] sm:max-w-[70%] rounded-2xl px-3.5 py-2 text-[13px] space-y-1.5 shadow-sm ${
                              isOutbound
                                ? 'bg-[#d9fdd3] dark:bg-[#005c4b] text-slate-900 dark:text-slate-50 rounded-tr-sm'
                                : 'bg-white dark:bg-[#202c33] text-slate-900 dark:text-slate-100 rounded-tl-sm'
                            }`}
                          >
                            {m.sender_type !== 'customer' && (
                              <div className="text-[10px] font-medium text-emerald-700 dark:text-emerald-300/90">
                                {m.sender_type === 'ai_agent'
                                  ? `AI Agent${m.ai_model_used ? ` · ${m.ai_model_used}` : ''}`
                                  : m.sender_type === 'system_followup'
                                    ? 'Auto Follow-Up'
                                    : 'You'}
                              </div>
                            )}

                            {/* Media Rendering: Image, Video, Audio, Document */}
                            {m.message_type === 'image' && m.media_url ? (
                              <div className="space-y-1.5">
                                <a href={m.media_url} target="_blank" rel="noreferrer">
                                  <img
                                    src={m.media_url}
                                    alt={m.body}
                                    className="rounded-xl max-h-64 w-auto object-cover border border-black/10"
                                  />
                                </a>
                                {m.body && !m.body.startsWith('[Image:') && (
                                  <p className="leading-relaxed whitespace-pre-wrap">{m.body}</p>
                                )}
                              </div>
                            ) : m.message_type === 'video' && m.media_url ? (
                              <div className="space-y-1.5">
                                <video
                                  controls
                                  src={m.media_url}
                                  className="rounded-xl max-h-64 max-w-full bg-black"
                                />
                                {m.body && !m.body.startsWith('[Video:') && (
                                  <p className="leading-relaxed whitespace-pre-wrap">{m.body}</p>
                                )}
                              </div>
                            ) : m.message_type === 'audio' && m.media_url ? (
                              <div className="space-y-1">
                                <audio controls src={m.media_url} className="h-8 max-w-full" />
                                <div className="text-[11px] opacity-80">{m.body}</div>
                              </div>
                            ) : m.message_type === 'document' && m.media_url ? (
                              <a
                                href={m.media_url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-2.5 p-2.5 rounded-xl bg-black/5 dark:bg-black/20 hover:bg-black/10 transition-colors"
                              >
                                <FileText className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <span className="text-xs font-medium truncate flex-1">{m.body}</span>
                                <Download className="w-4 h-4 opacity-70 shrink-0" />
                              </a>
                            ) : (
                              <p className="leading-relaxed whitespace-pre-wrap break-words">
                                {m.body}
                              </p>
                            )}

                            {m.error_reason && (
                              <div className="text-[11px] text-red-700 dark:text-red-200 bg-red-500/15 px-2 py-1 rounded">
                                {m.error_reason}
                              </div>
                            )}

                            <div className="flex items-center justify-end gap-1 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-300/75">
                              <span>
                                {new Date(m.created_at).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                              {isOutbound && renderDeliveryIcon(m.delivery_status)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </>
                )}
              </div>

              {/* WhatsApp Bottom Composer */}
              <div className="px-3.5 py-2.5 bg-[#f0f2f5] dark:bg-[#202c33] border-t border-slate-200/80 dark:border-slate-800/80 space-y-2 shrink-0 relative">
                {/* Pending File Attachment Preview */}
                {pendingFile && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-emerald-500/40 shadow-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {pendingPreviewUrl && pendingFile.type.startsWith('image/') ? (
                        <img
                          src={pendingPreviewUrl}
                          alt="preview"
                          className="w-10 h-10 rounded-lg object-cover shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0">
                          {pendingFile.type.startsWith('video/') ? (
                            <Video className="w-5 h-5" />
                          ) : pendingFile.type.startsWith('audio/') ? (
                            <Mic className="w-5 h-5" />
                          ) : (
                            <FileText className="w-5 h-5" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {pendingFile.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {(pendingFile.size / 1024).toFixed(1)} KB · Add optional caption below and hit Send
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={clearPendingFile}
                      className="p-1 rounded-lg text-slate-400 hover:text-red-500"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Attachment Type Popover */}
                {showAttachMenu && (
                  <div className="flex flex-wrap items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-md">
                    <button
                      type="button"
                      onClick={() => triggerFilePicker('image/*')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-500/10 text-purple-700 dark:text-purple-400 text-xs font-medium hover:bg-purple-500/20"
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>Image</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerFilePicker('video/*')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 text-xs font-medium hover:bg-rose-500/20"
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span>Video</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerFilePicker('.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.txt,.csv')
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-400 text-xs font-medium hover:bg-blue-500/20"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Document</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerFilePicker('audio/*')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs font-medium hover:bg-emerald-500/20"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Voice / Audio</span>
                    </button>
                  </div>
                )}

                {/* Saved Voice Recordings Picker */}
                {showVoicePicker && mediaFiles.length > 0 && (
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <Mic className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <select
                      value={selectedAudioId}
                      onChange={(e) => setSelectedAudioId(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                    >
                      <option value="">Choose saved voice note...</option>
                      {mediaFiles.map((mf) => (
                        <option key={mf.id} value={mf.id}>
                          {mf.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedAudioId || sending}
                      onClick={() => void handleSendAudio()}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
                    >
                      Send Voice
                    </button>
                  </div>
                )}

                {/* Quick Reply Templates */}
                {showTemplates && templates.length > 0 && (
                  <div className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 max-h-40 rp-scroll space-y-1 shadow-md">
                    <div className="flex items-center justify-between px-1 pb-1 text-[10px] font-mono uppercase text-slate-400">
                      <span>Quick Replies</span>
                      <button type="button" onClick={() => setShowTemplates(false)}>
                        Close
                      </button>
                    </div>
                    {templates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          const filled = tpl.body
                            .replace(/\{\{name\}\}/gi, selectedConv.contact.full_name || 'there')
                            .replace(/\{\{company\}\}/gi, selectedConv.contact.company || 'your business')
                            .replace(/\{\{service\}\}/gi, selectedConv.contact.service_interest || 'your project')
                            .replace(/\{\{phone\}\}/gi, selectedConv.contact.phone_e164 || '');
                          setDraftBody(filled);
                          setShowTemplates(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs flex items-center justify-between gap-2"
                      >
                        <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                          {tpl.title}
                        </span>
                        <span className="text-[10px] font-mono text-emerald-600">/{tpl.shortcut}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Main Input Bar */}
                <form onSubmit={handleSendTextOrMedia} className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAttachMenu((v) => !v);
                      setShowTemplates(false);
                      setShowVoicePicker(false);
                    }}
                    title="Attach Image, Video, Document or Audio"
                    className={`p-2 rounded-full transition-colors ${
                      showAttachMenu
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10'
                    }`}
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>

                  {mediaFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowVoicePicker((v) => !v);
                        setShowAttachMenu(false);
                        setShowTemplates(false);
                      }}
                      title="Saved Voice Notes"
                      className={`p-2 rounded-full transition-colors ${
                        showVoicePicker
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10'
                      }`}
                    >
                      <Mic className="w-4 h-4" />
                    </button>
                  )}

                  {templates.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowTemplates((v) => !v);
                        setShowAttachMenu(false);
                        setShowVoicePicker(false);
                      }}
                      title="Quick Replies"
                      className={`p-2 rounded-full transition-colors ${
                        showTemplates
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10'
                      }`}
                    >
                      <Zap className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={draftingAi}
                    onClick={() => void handleSuggestAi()}
                    title="AI Draft Reply"
                    className="p-2 rounded-full text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15 transition-colors disabled:opacity-50"
                  >
                    {draftingAi ? <Spinner className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
                  </button>

                  <input
                    type="text"
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    placeholder={
                      pendingFile
                        ? 'Add a caption (optional) and press Enter...'
                        : 'Type a message...'
                    }
                    className="flex-1 px-4 py-2 text-xs rounded-full border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-[#2a3942] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />

                  <button
                    type="submit"
                    disabled={sending || (!draftBody.trim() && !pendingFile)}
                    className="p-2.5 rounded-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white transition-colors shrink-0 shadow-sm"
                    title="Send"
                  >
                    {sending ? <Spinner className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                  </button>
                </form>
              </div>
            </>
          )}
        </div>

        {/* Right Contact Info Drawer (Collapsible, hidden by default for spacious chat) */}
        <div
          className={`border-l border-slate-200/80 dark:border-slate-800/80 rp-scroll bg-white dark:bg-slate-950 transition-all duration-200 shrink-0 ${
            mobilePane === 'profile' ? 'block w-full lg:w-72 p-4' : 'hidden lg:block'
          } ${showProfilePane ? 'lg:w-72 lg:p-4' : 'lg:w-0 lg:p-0 lg:overflow-hidden lg:border-none'}`}
        >
          {selectedConv && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="font-display text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Contact Info
                </h4>
                <button
                  type="button"
                  onClick={() => setShowProfilePane(false)}
                  className="hidden lg:inline-flex text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Profile Picture & WhatsApp Sync */}
              <div className="flex flex-col items-center text-center gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <ContactAvatar
                  contact={selectedConv.contact}
                  size="lg"
                  onClick={() => {
                    if (selectedConv.contact.avatar_url) {
                      setDpLightboxUrl(selectedConv.contact.avatar_url);
                    }
                  }}
                />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {selectedConv.contact.full_name}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {selectedConv.contact.phone_e164}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={syncingProfile}
                  onClick={() => void handleSyncContactProfile()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingProfile ? 'animate-spin' : ''}`} />
                  <span>{syncingProfile ? 'Syncing...' : 'Sync DP & WhatsApp Info'}</span>
                </button>
              </div>

              <div className="space-y-3 text-xs">
                {selectedConv.contact.whatsapp_about && (
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-0.5">
                      <Info className="w-3 h-3" />
                      <span>WhatsApp About</span>
                    </div>
                    <div className="text-slate-700 dark:text-slate-200 leading-relaxed">
                      {selectedConv.contact.whatsapp_about}
                    </div>
                  </div>
                )}
                {selectedConv.contact.whatsapp_name && selectedConv.contact.whatsapp_name !== selectedConv.contact.full_name && (
                  <div>
                    <div className="text-[11px] text-slate-400">WhatsApp Name</div>
                    <div className="font-medium text-slate-800 dark:text-slate-200">
                      {selectedConv.contact.whatsapp_name}
                    </div>
                  </div>
                )}
                {selectedConv.contact.company && (
                  <div>
                    <div className="text-[11px] text-slate-400">Company</div>
                    <div className="text-slate-800 dark:text-slate-200">
                      {selectedConv.contact.company}
                    </div>
                  </div>
                )}
                {selectedConv.contact.email && (
                  <div>
                    <div className="text-[11px] text-slate-400">Email</div>
                    <div className="text-slate-800 dark:text-slate-200 truncate">
                      {selectedConv.contact.email}
                    </div>
                  </div>
                )}
                <div>
                  <div className="text-[11px] text-slate-400">Service Interest</div>
                  <div className="text-slate-800 dark:text-slate-200">
                    {selectedConv.contact.service_interest}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Classification</div>
                  <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-medium">
                    {selectedConv.contact.lead_classification}
                  </span>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Assigned Staff</label>
                  <select
                    value={selectedConv.assigned_agent_id || ''}
                    onChange={(e) => void handleAssignAgent(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                  >
                    <option value="">Unassigned</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.role})
                      </option>
                    ))}
                  </select>
                </div>
                {selectedConv.contact.notes && (
                  <div>
                    <div className="text-[11px] text-slate-400">Notes</div>
                    <div className="text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                      {selectedConv.contact.notes}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* DP Lightbox Modal */}
      {dpLightboxUrl && (
        <div
          onClick={() => setDpLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-6"
        >
          <div className="relative max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setDpLightboxUrl(null)}
              className="absolute -top-10 right-0 p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={dpLightboxUrl}
              alt="Contact Profile"
              referrerPolicy="no-referrer"
              className="w-full max-h-[75vh] object-contain rounded-2xl shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
}
