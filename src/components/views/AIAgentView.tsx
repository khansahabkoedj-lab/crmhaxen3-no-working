import React, { useEffect, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Save,
  Send,
  Sparkles,
  Cpu,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  PlugZap,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  X,
  Sliders,
  FlaskConical,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Spinner } from '../ui/LoadingState';
import type {
  AIAgentSettings,
  AIPersonalityConfig,
  AIPersonalityPreset,
  AIProviderConfigPublic,
  AIProviderEntryPublic,
  AIProviderType,
} from '../../types/crm';

const TARGET_SERVICES = [
  'Website Development',
  'Mobile App Development',
  'Custom Software Development',
  'Web Applications',
  'Business Automation',
];

const LANGUAGES = [
  'Auto-detect (Customer Language)',
  'English',
  'Urdu',
  'Roman Urdu & English',
  'Arabic',
  'Spanish',
  'French',
  'German',
  'Portuguese',
];

const PROVIDER_PRESETS: Array<{
  id: AIProviderType;
  label: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
}> = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: '',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: ['https:', '', 'openrouter.ai', 'api', 'v1'].join('/'),
    defaultModel: 'openai/gpt-4o-mini',
    suggestedModels: [
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-sonnet',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat',
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: ['https:', '', 'api.openai.com', 'v1'].join('/'),
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: ['https:', '', 'api.groq.com', 'openai', 'v1'].join('/'),
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
  },
  {
    id: 'together',
    label: 'Together AI',
    baseUrl: ['https:', '', 'api.together.xyz', 'v1'].join('/'),
    defaultModel: 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo',
    suggestedModels: [
      'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo',
      'Qwen/Qwen2.5-72B-Instruct-Turbo',
    ],
  },
  {
    id: 'custom',
    label: 'Custom URL',
    baseUrl: '',
    defaultModel: 'custom-model',
    suggestedModels: ['deepseek-chat', 'llama3.1', 'qwen2.5'],
  },
];

const PERSONALITY_PRESETS: Array<{
  id: AIPersonalityPreset;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'consultative_closer',
    title: 'Consultative Sales Closer',
    subtitle: 'Value-first discovery, qualifies budget & timeline, guides toward a booked call.',
  },
  {
    id: 'bilingual_closer',
    title: 'Bilingual (Urdu / Roman Urdu / EN)',
    subtitle: 'Naturally matches Urdu, Roman Urdu, or English depending on how the client writes.',
  },
  {
    id: 'friendly_advisor',
    title: 'Friendly Tech Advisor',
    subtitle: 'Warm, approachable explanations for business owners exploring websites or apps.',
  },
  {
    id: 'executive_director',
    title: 'Executive Solutions Director',
    subtitle: 'Structured, ROI-focused communication for enterprise leads.',
  },
  {
    id: 'concise_support',
    title: 'Concise Fast-Track Support',
    subtitle: 'Crisp 1–2 sentence answers with immediate next steps and zero fluff.',
  },
];

interface AIAgentViewProps {
  onSettingsChanged: () => void;
}

type StudioTab = 'providers' | 'personality' | 'sandbox';

export function AIAgentView({ onSettingsChanged }: AIAgentViewProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>('providers');
  const [settings, setSettings] = useState<AIAgentSettings | null>(null);
  const [personality, setPersonality] = useState<AIPersonalityConfig | null>(null);
  const [providerConfig, setProviderConfig] = useState<AIProviderConfigPublic | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [apiKeyInputs, setApiKeyInputs] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [providerTestResult, setProviderTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Sandbox Tester
  const [testCustomerName, setTestCustomerName] = useState('Ahmed Khan');
  const [testMessage, setTestMessage] = useState(
    'Salam, mujhe apne business ke liye ek custom website banwani hai. Pricing aur timeline kya hogi?'
  );
  const [testing, setTesting] = useState(false);
  const [testOutput, setTestOutput] = useState<{
    classification: string;
    reply_text: string;
    detected_service_interest: string;
    requires_human_escalation: boolean;
    reasoning: string;
  } | null>(null);

  useEffect(() => {
    void Promise.all([
      apiFetch<AIAgentSettings>('/api/ai/settings'),
      apiFetch<AIPersonalityConfig>('/api/ai/personality'),
      apiFetch<AIProviderConfigPublic>('/api/ai/provider'),
    ]).then(([aiSet, pers, prov]) => {
      setSettings(aiSet);
      setPersonality(pers);
      setProviderConfig(prov);
      if (prov.providers && prov.providers.length > 0) {
        setSelectedProviderId(prov.providers[0].id);
      }
    });
  }, []);

  function updateProvidersList(updater: (list: AIProviderEntryPublic[]) => AIProviderEntryPublic[]) {
    setProviderConfig((prev) => {
      if (!prev) return prev;
      const nextList = updater(prev.providers || []);
      const primary = nextList.find((p) => p.enabled) || nextList[0];
      return {
        ...prev,
        providers: nextList,
        ...(primary
          ? {
              provider: primary.provider,
              provider_label: primary.provider_label,
              base_url: primary.base_url,
              model: primary.models[0] || prev.model,
            }
          : {}),
      };
    });
  }

  function handleAddProvider() {
    const newId = `prov_${Date.now()}`;
    const preset = PROVIDER_PRESETS[1];
    updateProvidersList((list) => [
      ...list,
      {
        id: newId,
        provider: preset.id,
        provider_label: `${preset.label} #${list.length + 1}`,
        base_url: preset.baseUrl,
        has_api_key: false,
        api_key_last4: '',
        models: [preset.defaultModel],
        enabled: true,
        temperature: 0.4,
        custom_headers: {},
      },
    ]);
    setSelectedProviderId(newId);
  }

  function handleUpdateProvider(id: string, patch: Partial<AIProviderEntryPublic>) {
    updateProvidersList((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }

  function handleRemoveProvider(id: string) {
    updateProvidersList((list) => {
      if (list.length <= 1) return list;
      const next = list.filter((p) => p.id !== id);
      if (selectedProviderId === id && next.length > 0) {
        setSelectedProviderId(next[0].id);
      }
      return next;
    });
  }

  function handleMoveProvider(index: number, delta: -1 | 1) {
    updateProvidersList((list) => {
      const target = index + delta;
      if (target < 0 || target >= list.length) return list;
      const copy = [...list];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  function handleAddModel(providerId: string, rawModel: string) {
    const items = rawModel
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    updateProvidersList((list) =>
      list.map((p) => {
        if (p.id !== providerId) return p;
        return { ...p, models: Array.from(new Set([...p.models, ...items])) };
      })
    );
    setModelDrafts((prev) => ({ ...prev, [providerId]: '' }));
  }

  function handleRemoveModel(providerId: string, model: string) {
    updateProvidersList((list) =>
      list.map((p) => {
        if (p.id !== providerId) return p;
        const remaining = p.models.filter((m) => m !== model);
        return { ...p, models: remaining.length > 0 ? remaining : p.models };
      })
    );
  }

  function handleMoveModel(providerId: string, index: number, delta: -1 | 1) {
    updateProvidersList((list) =>
      list.map((p) => {
        if (p.id !== providerId) return p;
        const target = index + delta;
        if (target < 0 || target >= p.models.length) return p;
        const copy = [...p.models];
        const [item] = copy.splice(index, 1);
        copy.splice(target, 0, item);
        return { ...p, models: copy };
      })
    );
  }

  async function saveAll(patch?: Partial<AIAgentSettings>) {
    if (!settings) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const [updated, updatedPersonality, updatedProvider] = await Promise.all([
        apiFetch<AIAgentSettings>('/api/ai/settings', {
          method: 'PUT',
          body: JSON.stringify(patch ? { ...settings, ...patch } : settings),
        }),
        personality
          ? apiFetch<AIPersonalityConfig>('/api/ai/personality', {
              method: 'PUT',
              body: JSON.stringify(personality),
            })
          : Promise.resolve(null),
        providerConfig
          ? apiFetch<AIProviderConfigPublic>('/api/ai/provider', {
              method: 'PUT',
              body: JSON.stringify({
                providers: (providerConfig.providers || []).map((entry) => {
                  const typedKey = (apiKeyInputs[entry.id] || '').trim();
                  return {
                    id: entry.id,
                    provider: entry.provider,
                    provider_label: entry.provider_label,
                    base_url: entry.base_url,
                    models: entry.models.length > 0 ? entry.models : ['gemini-2.5-flash'],
                    enabled: entry.enabled,
                    temperature: entry.temperature,
                    custom_headers: entry.custom_headers || {},
                    ...(typedKey ? { api_key: typedKey } : {}),
                  };
                }),
              }),
            })
          : Promise.resolve(null),
      ]);
      setSettings(updated);
      if (updatedPersonality) setPersonality(updatedPersonality);
      if (updatedProvider) setProviderConfig(updatedProvider);
      setApiKeyInputs({});
      setNotice('All AI settings saved.');
      onSettingsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestProvider(providerId?: string) {
    setTestingProviderId(providerId || '__ALL__');
    setProviderTestResult(null);
    try {
      await saveAll();
      const res = await apiFetch<{
        ok: boolean;
        provider: string;
        model: string;
        latency_ms: number;
        reply: string;
        failover_attempts?: string[];
      }>('/api/ai/provider/test', {
        method: 'POST',
        body: JSON.stringify(providerId ? { provider_id: providerId } : {}),
      });
      const fallbackNote =
        res.failover_attempts && res.failover_attempts.length > 0
          ? ` (Auto-failover skipped ${res.failover_attempts.length} failed model(s))`
          : '';
      setProviderTestResult({
        ok: true,
        message: `Connected via ${res.provider} (${res.model}) in ${res.latency_ms}ms${fallbackNote} — "${res.reply}"`,
      });
    } catch (err) {
      setProviderTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection test failed.',
      });
    } finally {
      setTestingProviderId(null);
    }
  }

  async function runSandboxTest(e: React.FormEvent) {
    e.preventDefault();
    setTesting(true);
    setError(null);
    try {
      const res = await apiFetch<NonNullable<typeof testOutput>>('/api/ai/test-reply', {
        method: 'POST',
        body: JSON.stringify({
          customer_name: testCustomerName,
          incoming_message: testMessage,
        }),
      });
      setTestOutput(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test failed.');
    } finally {
      setTesting(false);
    }
  }

  function toggleService(service: string) {
    if (!settings) return;
    const exists = settings.target_services.includes(service);
    const next = exists
      ? settings.target_services.filter((s) => s !== service)
      : [...settings.target_services, service];
    setSettings({ ...settings, target_services: next });
  }

  if (!settings) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
        <Spinner className="w-4 h-4 text-emerald-600" />
        <span>Loading AI Agent Studio...</span>
      </div>
    );
  }

  const providersList = providerConfig?.providers || [];
  const selectedProvider =
    providersList.find((p) => p.id === selectedProviderId) || providersList[0] || null;
  const selectedProviderIdx = selectedProvider
    ? providersList.findIndex((p) => p.id === selectedProvider.id)
    : -1;
  const selectedPresetMeta =
    PROVIDER_PRESETS.find((p) => p.id === selectedProvider?.provider) || PROVIDER_PRESETS[0];

  const isRunning = settings.is_active && !settings.is_paused;
  const inputClass =
    'w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-6">
      {/* Compact Top Control Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="flex items-center gap-3">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              isRunning ? 'bg-emerald-500 animate-pulse' : settings.is_paused ? 'bg-amber-500' : 'bg-slate-400'
            }`}
          />
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
              AI Agent &amp; Failover Studio
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {providersList.filter((p) => p.enabled).length} active provider(s) · Primary:{' '}
              <span className="font-mono text-slate-700 dark:text-slate-300">
                {providerConfig?.provider_label} / {providerConfig?.model}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveAll({ is_active: true, is_paused: false })}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              isRunning
                ? 'bg-emerald-600 text-white'
                : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Play className="w-3.5 h-3.5" />
            <span>Start AI</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveAll({ is_active: true, is_paused: true })}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              settings.is_active && settings.is_paused
                ? 'bg-amber-500 text-white'
                : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Pause className="w-3.5 h-3.5" />
            <span>Pause</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveAll({ is_active: false, is_paused: false })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition-colors"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Stop</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveAll()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
          >
            {saving ? <Spinner className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
            <span>{saving ? 'Saving...' : 'Save Changes'}</span>
          </button>
        </div>
      </div>

      {/* Clean 3-Tab Navigation */}
      <div className="flex flex-wrap items-center gap-2">
        {[
          { id: 'providers' as const, label: 'AI Providers & Failover', icon: Cpu },
          { id: 'personality' as const, label: 'Personality & Rules', icon: Sliders },
          { id: 'sandbox' as const, label: 'Live AI Tester', icon: FlaskConical },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
                active
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100/80 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {notice && (
        <div className="px-4 py-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* TAB 1: Clean 2-Column Master-Detail Provider & Failover Manager */}
      {activeTab === 'providers' && providerConfig && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Compact Provider Priority Queue */}
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Failover Priority Queue
              </span>
              <button
                type="button"
                onClick={handleAddProvider}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Provider</span>
              </button>
            </div>

            <div className="space-y-2">
              {providersList.map((entry, idx) => {
                const isSelected = selectedProvider?.id === entry.id;
                return (
                  <div
                    key={entry.id}
                    onClick={() => setSelectedProviderId(entry.id)}
                    className={`p-3 rounded-xl border cursor-pointer transition-all flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-500/8 dark:bg-emerald-500/12 shadow-sm'
                        : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/50 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            entry.enabled ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}
                        />
                        <span className="text-[10px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                          #{idx + 1}
                        </span>
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {entry.provider_label}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate font-mono">
                        {entry.models.length} model{entry.models.length === 1 ? '' : 's'} ·{' '}
                        {entry.has_api_key ? `Key ••••${entry.api_key_last4}` : 'No Key'}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveProvider(idx, -1)}
                        className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30"
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === providersList.length - 1}
                        onClick={() => handleMoveProvider(idx, 1)}
                        className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30"
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={testingProviderId !== null}
              onClick={() => void handleTestProvider()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15 text-xs font-semibold transition-colors"
            >
              {testingProviderId === '__ALL__' ? (
                <Spinner className="w-3.5 h-3.5" />
              ) : (
                <PlugZap className="w-3.5 h-3.5" />
              )}
              <span>
                {testingProviderId === '__ALL__' ? 'Testing Full Chain...' : 'Test Full Failover Chain'}
              </span>
            </button>

            {providerTestResult && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                  providerTestResult.ok
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                    : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                }`}
              >
                {providerTestResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="whitespace-pre-wrap break-words">{providerTestResult.message}</span>
              </div>
            )}
          </div>

          {/* Right Column: Focused Editor for Selected Provider Only */}
          {selectedProvider && (
            <div className="lg:col-span-8 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800/70">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                    {selectedProviderIdx === 0 ? '#1 Primary' : `#${selectedProviderIdx + 1} Backup`}
                  </span>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {selectedProvider.provider_label}
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedProvider.enabled}
                      onChange={(e) =>
                        handleUpdateProvider(selectedProvider.id, { enabled: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-emerald-600 rounded"
                    />
                    <span>Enabled</span>
                  </label>
                  <button
                    type="button"
                    disabled={testingProviderId !== null}
                    onClick={() => void handleTestProvider(selectedProvider.id)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 hover:border-emerald-500/50 transition-colors"
                  >
                    {testingProviderId === selectedProvider.id ? 'Testing...' : 'Test This'}
                  </button>
                  {providersList.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveProvider(selectedProvider.id)}
                      className="p-1.5 rounded-lg border border-red-200/80 dark:border-red-900/60 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
                      title="Delete provider"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Provider Type Pills */}
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {PROVIDER_PRESETS.map((preset) => {
                  const active = selectedProvider.provider === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        handleUpdateProvider(selectedProvider.id, {
                          provider: preset.id,
                          provider_label: preset.label,
                          base_url: preset.baseUrl || selectedProvider.base_url,
                          models:
                            selectedProvider.provider === preset.id &&
                            selectedProvider.models.length > 0
                              ? selectedProvider.models
                              : [preset.defaultModel],
                        })
                      }
                      className={`px-2 py-2 rounded-xl border text-center text-[11px] font-semibold transition-colors ${
                        active
                          ? 'border-emerald-600 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                          : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Provider Name
                  </label>
                  <input
                    type="text"
                    value={selectedProvider.provider_label}
                    onChange={(e) =>
                      handleUpdateProvider(selectedProvider.id, { provider_label: e.target.value })
                    }
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    <span className="inline-flex items-center gap-1">
                      <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                      <span>API Key</span>
                    </span>
                    {selectedProvider.has_api_key && (
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        Saved (••••{selectedProvider.api_key_last4})
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    value={apiKeyInputs[selectedProvider.id] || ''}
                    onChange={(e) =>
                      setApiKeyInputs((prev) => ({
                        ...prev,
                        [selectedProvider.id]: e.target.value,
                      }))
                    }
                    placeholder={
                      selectedProvider.has_api_key
                        ? 'Leave blank to keep saved key'
                        : 'Paste API key here'
                    }
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              {selectedProvider.provider !== 'gemini' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Custom Base URL (OpenAI-Compatible `/v1`)
                  </label>
                  <input
                    type="url"
                    value={selectedProvider.base_url}
                    onChange={(e) =>
                      handleUpdateProvider(selectedProvider.id, { base_url: e.target.value })
                    }
                    placeholder="Enter API Base URL (OpenRouter, Groq, OpenAI, Ollama, DeepSeek...)"
                    className={`${inputClass} font-mono`}
                  />
                </div>
              )}

              {/* Models Failover List */}
              <div className="space-y-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/70">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Models Failover Order
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Model 1 fails → Model 2 → Model 3 → Next Provider
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {selectedProvider.models.map((m, mIdx) => (
                    <div
                      key={`${selectedProvider.id}-${m}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
                    >
                      <span className="font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        {mIdx + 1}.
                      </span>
                      <span className="font-mono text-slate-800 dark:text-slate-200">{m}</span>
                      <button
                        type="button"
                        disabled={mIdx === 0}
                        onClick={() => handleMoveModel(selectedProvider.id, mIdx, -1)}
                        className="text-slate-400 hover:text-slate-700 disabled:opacity-30"
                        title="Higher priority"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={mIdx === selectedProvider.models.length - 1}
                        onClick={() => handleMoveModel(selectedProvider.id, mIdx, 1)}
                        className="text-slate-400 hover:text-slate-700 disabled:opacity-30"
                        title="Lower priority"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      {selectedProvider.models.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveModel(selectedProvider.id, m)}
                          className="text-slate-400 hover:text-red-500"
                          title="Remove"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={modelDrafts[selectedProvider.id] || ''}
                    onChange={(e) =>
                      setModelDrafts((prev) => ({ ...prev, [selectedProvider.id]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddModel(selectedProvider.id, modelDrafts[selectedProvider.id] || '');
                      }
                    }}
                    placeholder="Type model ID(s) separated by comma and press Enter"
                    className={`${inputClass} font-mono flex-1`}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleAddModel(selectedProvider.id, modelDrafts[selectedProvider.id] || '')
                    }
                    className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:opacity-90 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {selectedPresetMeta.suggestedModels.map((m) => {
                    const added = selectedProvider.models.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        disabled={added}
                        onClick={() => handleAddModel(selectedProvider.id, m)}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono transition-colors ${
                          added
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 cursor-default'
                            : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-500/15 hover:text-emerald-700'
                        }`}
                      >
                        {added ? `✓ ${m}` : `+ ${m}`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Personality, Services & Automation Rules (Clean 2-Column Grid) */}
      {activeTab === 'personality' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Persona &amp; Language
              </h3>
            </div>

            {personality && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Persona Name
                    </label>
                    <input
                      type="text"
                      value={personality.persona_name}
                      onChange={(e) =>
                        setPersonality({ ...personality, persona_name: e.target.value })
                      }
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Company Name
                    </label>
                    <input
                      type="text"
                      value={personality.company_name}
                      onChange={(e) =>
                        setPersonality({ ...personality, company_name: e.target.value })
                      }
                      className={inputClass}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Response Language
                  </label>
                  <select
                    value={settings.response_language}
                    onChange={(e) =>
                      setSettings({ ...settings, response_language: e.target.value })
                    }
                    className={inputClass}
                  >
                    {LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Conversation Style
                  </label>
                  <div className="grid grid-cols-1 gap-2">
                    {PERSONALITY_PRESETS.map((p) => {
                      const active = personality.preset === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setPersonality({ ...personality, preset: p.id })}
                          className={`p-2.5 rounded-xl border text-left transition-colors ${
                            active
                              ? 'border-emerald-600 bg-emerald-500/10'
                              : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950 hover:border-slate-300'
                          }`}
                        >
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {p.title}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {p.subtitle}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Scoped Services &amp; Instructions
            </h3>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Target Services (AI only replies when relevant to these)
              </label>
              <div className="flex flex-wrap gap-2">
                {TARGET_SERVICES.map((svc) => {
                  const selected = settings.target_services.includes(svc);
                  return (
                    <button
                      key={svc}
                      type="button"
                      onClick={() => toggleService(svc)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                        selected
                          ? 'bg-emerald-500/12 border-emerald-500/50 text-emerald-700 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {svc}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Custom AI Instructions
              </label>
              <textarea
                rows={4}
                value={settings.custom_instructions}
                onChange={(e) => setSettings({ ...settings, custom_instructions: e.target.value })}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Pricing &amp; Service Guidelines
              </label>
              <textarea
                rows={3}
                value={settings.pricing_guidelines}
                onChange={(e) => setSettings({ ...settings, pricing_guidelines: e.target.value })}
                className={inputClass}
              />
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.auto_reply_enabled}
                  onChange={(e) =>
                    setSettings({ ...settings, auto_reply_enabled: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-emerald-600 rounded"
                />
                <span>Auto-Reply Enabled</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.follow_up_enabled}
                  onChange={(e) =>
                    setSettings({ ...settings, follow_up_enabled: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-emerald-600 rounded"
                />
                <span>Follow-Ups Enabled</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Dedicated Live Sandbox Tester */}
      {activeTab === 'sandbox' && (
        <div className="max-w-2xl p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 space-y-4">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Live AI Reply Sandbox
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Test how your AI failover chain classifies and replies to a customer message before going live.
          </p>

          <form onSubmit={runSandboxTest} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Simulated Customer Name
              </label>
              <input
                type="text"
                value={testCustomerName}
                onChange={(e) => setTestCustomerName(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Simulated WhatsApp Message
              </label>
              <textarea
                rows={3}
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                className={inputClass}
              />
            </div>
            <button
              type="submit"
              disabled={testing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
            >
              {testing ? <Spinner className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
              <span>{testing ? 'Testing Failover AI...' : 'Generate Test Reply'}</span>
            </button>
          </form>

          {testOutput && (
            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-semibold">
                  {testOutput.classification}
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Service: {testOutput.detected_service_interest || 'None'}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-[#d9fdd3] dark:bg-[#005c4b] text-slate-900 dark:text-slate-50 whitespace-pre-wrap leading-relaxed shadow-sm">
                {testOutput.reply_text || '(AI stayed silent — message out of scope)'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {testOutput.reasoning}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
