import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Sparkles,
  X,
  Send,
  CheckCircle2,
  XCircle,
  ArrowUpRight,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { Spinner } from './ui/LoadingState';
import type { AICommanderActionResult, AICommanderResponse, NavSection } from '../types/crm';

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: AICommanderActionResult[];
  meta?: string;
}

interface AICommanderProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection) => void;
  onCrmMutated: () => void;
}

const QUICK_COMMANDS = [
  'Build a New Contact Import workflow: wait 5s, send welcome WhatsApp text + voice note',
  'Give me a live summary of my CRM contacts, categories, workflows, and WhatsApp status',
  'Run my active New Contact workflow on all opted-in contacts with 6s delay',
  'Send a polite intro WhatsApp message to my latest contact',
];

const WELCOME_MSG: ChatItem = {
  id: 'welcome',
  role: 'assistant',
  content:
    'HAXEN AI Commander is live with full CRM & WhatsApp control. Roman Urdu, Urdu ya English mein command dein:\n• Kisi bhi contact ya number par WhatsApp text / voice note / media bhejein\n• Category ke sab contacts ko staggered outreach bhejein\n• New Contact Import workflows (Text + Voice + Delay + AI) banayein ya run karein\n• Contacts, Deals, Templates aur AI Settings control karein',
};

export function AICommander({ open, onClose, onNavigate, onCrmMutated }: AICommanderProps) {
  const [messages, setMessages] = useState<ChatItem[]>([WELCOME_MSG]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 120);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  async function submitCommand(promptText: string) {
    const clean = promptText.trim();
    if (!clean || running) return;
    setInput('');
    const userMsg: ChatItem = { id: `u_${Date.now()}`, role: 'user', content: clean };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setRunning(true);

    try {
      const res = await apiFetch<AICommanderResponse>('/api/ai/command', {
        method: 'POST',
        body: JSON.stringify({
          prompt: clean,
          history: nextHistory
            .filter((m) => m.id !== 'welcome')
            .slice(-6)
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          actions: res.actions,
          meta: `${res.provider_used} · ${res.model_used}`,
        },
      ]);

      if (res.actions && res.actions.some((a) => a.status === 'executed')) {
        onCrmMutated();
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          content: err instanceof Error ? err.message : 'Failed to execute AI command.',
        },
      ]);
    } finally {
      setRunning(false);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[2px]"
          />
          <motion.aside
            initial={{ x: 460 }}
            animate={{ x: 0 }}
            exit={{ x: 460 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="relative z-10 w-full max-w-lg h-full bg-white dark:bg-slate-950 border-l border-slate-200/90 dark:border-slate-800 shadow-2xl flex flex-col"
          >
            {/* Header */}
            <div className="h-14 px-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3 shrink-0 bg-gradient-to-r from-emerald-500/5 via-transparent to-transparent">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center ring-1 ring-emerald-500/20">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <div className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50 flex items-center gap-2">
                    <span>HAXEN AI Commander</span>
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                      Ctrl+K
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Live WhatsApp Send · Voice Notes · Workflows · CRM Control
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1">
                {messages.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setMessages([WELCOME_MSG])}
                    title="Clear conversation"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Messages */}
            <div className="flex-1 rp-scroll p-4 space-y-3.5 bg-slate-50/50 dark:bg-slate-950">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed border shadow-2xs ${
                      m.role === 'user'
                        ? 'bg-emerald-600 text-white border-emerald-600 rounded-br-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-200/80 dark:border-slate-800 rounded-bl-sm'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.content}</p>
                    {m.meta && (
                      <div className="mt-1.5 text-[10px] font-mono text-slate-400 flex items-center gap-1">
                        <Zap className="w-2.5 h-2.5 text-emerald-500" />
                        <span>{m.meta}</span>
                      </div>
                    )}
                  </div>

                  {m.actions && m.actions.length > 0 && (
                    <div className="mt-2 w-full max-w-[92%] space-y-1.5">
                      {m.actions.map((act, idx) => (
                        <div
                          key={`${m.id}_act_${idx}`}
                          className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-[11px] ${
                            act.status === 'executed'
                              ? 'border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20'
                              : 'border-red-200/80 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/20'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {act.status === 'executed' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                            )}
                            <span className="text-slate-700 dark:text-slate-200 break-words">
                              {act.summary}
                            </span>
                          </div>
                          {act.navigate_to && act.status === 'executed' && (
                            <button
                              type="button"
                              onClick={() => {
                                onNavigate(act.navigate_to!);
                                onClose();
                              }}
                              className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-medium hover:underline shrink-0"
                            >
                              <span>Open</span>
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}

              {running && (
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
                  <Spinner className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Executing live CRM command...</span>
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {/* Quick Command Chips */}
            {messages.length <= 2 && (
              <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-slate-800/70 bg-white dark:bg-slate-950 space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <Terminal className="w-3 h-3" />
                  <span>Quick Actions</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5">
                  {QUICK_COMMANDS.map((cmd) => (
                    <button
                      key={cmd}
                      type="button"
                      disabled={running}
                      onClick={() => void submitCommand(cmd)}
                      className="text-left px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 hover:border-emerald-500/60 hover:text-emerald-700 dark:hover:text-emerald-400 text-[11px] text-slate-600 dark:text-slate-300 transition-colors"
                    >
                      {cmd}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitCommand(input);
              }}
              className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-950 flex items-center gap-2 shrink-0"
            >
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="e.g. Bilal ko salaam bhejo, ya Pharmacy leads ko voice note..."
                className="flex-1 px-3.5 py-2.5 text-xs rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={running || !input.trim()}
                className="inline-flex items-center justify-center p-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition-colors"
              >
                {running ? <Spinner className="w-4 h-4" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
