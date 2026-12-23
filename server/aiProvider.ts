import { GoogleGenAI } from '@google/genai';
import type { AIProviderConfig, AIProviderEntry, AIProviderType } from '../src/types/crm.ts';
import { automationStore } from './automationStore.ts';

export function getDefaultBaseUrl(provider: AIProviderType): string {
  switch (provider) {
    case 'openrouter':
      return ['https:', '', 'openrouter.ai', 'api', 'v1'].join('/');
    case 'openai':
      return ['https:', '', 'api.openai.com', 'v1'].join('/');
    case 'groq':
      return ['https:', '', 'api.groq.com', 'openai', 'v1'].join('/');
    case 'together':
      return ['https:', '', 'api.together.xyz', 'v1'].join('/');
    default:
      return '';
  }
}

export interface FailoverCandidate {
  providerId: string;
  provider: AIProviderType;
  providerLabel: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  customHeaders?: Record<string, string>;
}

/**
 * Builds the ordered cascading failover chain:
 * Provider 1 (Model 1 -> Model 2 -> Model 3...) -> Provider 2 (Model 1 -> Model 2...) -> ...
 */
export function buildFailoverChain(options?: {
  onlyProviderId?: string;
  overrideGeminiModel?: string;
}): FailoverCandidate[] {
  const entries: AIProviderEntry[] = automationStore.getAIProviderEntries();
  const filtered = options?.onlyProviderId
    ? entries.filter((e) => e.id === options.onlyProviderId)
    : entries.filter((e) => e.enabled);

  const candidates: FailoverCandidate[] = [];

  for (const entry of filtered) {
    const apiKey =
      entry.api_key || (entry.provider === 'gemini' ? process.env.GEMINI_API_KEY || '' : '');
    const baseUrl = (entry.base_url || getDefaultBaseUrl(entry.provider)).replace(/\/+$/, '');
    const label = entry.provider_label || entry.provider;

    // Skip providers missing required credentials (custom local servers like Ollama may omit API key)
    if (entry.provider !== 'custom' && !apiKey) continue;
    if (entry.provider !== 'gemini' && !baseUrl) continue;

    const rawModels =
      Array.isArray(entry.models) && entry.models.length > 0
        ? entry.models
        : entry.provider === 'gemini'
          ? [options?.overrideGeminiModel || 'gemini-2.5-flash']
          : ['openai/gpt-4o-mini'];

    for (const rawModel of rawModels) {
      const model = String(rawModel || '').trim();
      if (!model) continue;
      candidates.push({
        providerId: entry.id,
        provider: entry.provider,
        providerLabel: label,
        apiKey,
        baseUrl,
        model,
        temperature: typeof entry.temperature === 'number' ? entry.temperature : 0.4,
        customHeaders: entry.custom_headers,
      });
    }
  }

  return candidates;
}

export function resolveProviderRuntime(overrideModel?: string): {
  config: AIProviderConfig;
  apiKey: string;
  baseUrl: string;
  model: string;
} {
  const config = automationStore.getAIProviderConfig();
  const chain = buildFailoverChain({ overrideGeminiModel: overrideModel });
  if (chain.length > 0) {
    const first = chain[0];
    return {
      config,
      apiKey: first.apiKey,
      baseUrl: first.baseUrl,
      model: first.model,
    };
  }
  const baseUrl = (config.base_url || getDefaultBaseUrl(config.provider)).replace(/\/+$/, '');
  const apiKey = config.api_key || (config.provider === 'gemini' ? process.env.GEMINI_API_KEY || '' : '');
  return {
    config,
    apiKey,
    baseUrl,
    model: config.model || overrideModel || 'gemini-2.5-flash',
  };
}

function stripJsonFences(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function callOpenAICompatible(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  prompt: string;
  temperature?: number;
  jsonMode?: boolean;
  customHeaders?: Record<string, string>;
  provider: AIProviderType;
}): Promise<string> {
  if (!params.baseUrl) {
    throw new Error('Custom AI Provider Base URL is required.');
  }
  if (!params.apiKey && params.provider !== 'custom') {
    throw new Error(`API key is not configured for provider "${params.provider}".`);
  }

  const endpoint = params.baseUrl.endsWith('/chat/completions')
    ? params.baseUrl
    : `${params.baseUrl}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(params.customHeaders || {}),
  };
  if (params.apiKey) {
    headers['Authorization'] = `Bearer ${params.apiKey}`;
  }
  if (params.provider === 'openrouter') {
    headers['X-Title'] = headers['X-Title'] || 'HAXEN CRM';
  }

  const body: Record<string, unknown> = {
    model: params.model,
    temperature: params.temperature ?? 0.4,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.prompt },
    ],
  };

  if (params.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const fetchWithTimeout = async (payload: Record<string, unknown>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      return await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await fetchWithTimeout(body);

  // Some custom/open-source endpoints reject response_format: json_object — retry cleanly without it
  if (!res.ok && params.jsonMode && (res.status === 400 || res.status === 422)) {
    delete body.response_format;
    res = await fetchWithTimeout(body);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180) || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };

  if (data.error?.message) {
    throw new Error(data.error.message);
  }

  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('Returned an empty completion.');
  }
  return content;
}

async function runSingleCandidateJSON<T>(
  cand: FailoverCandidate,
  params: {
    systemInstruction: string;
    prompt: string;
    geminiSchema?: Record<string, unknown>;
  }
): Promise<T> {
  if (cand.provider === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey: cand.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const interaction = await withTimeout(
      ai.interactions.create({
        model: cand.model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        store: false,
        response_format: params.geminiSchema
          ? {
              type: 'text',
              mime_type: 'application/json',
              schema: params.geminiSchema,
            }
          : undefined,
      }),
      20_000,
      `Gemini (${cand.model})`
    );
    const raw = interaction.output_text?.trim();
    if (!raw) throw new Error('Gemini returned an empty response.');
    return JSON.parse(stripJsonFences(raw)) as T;
  }

  const raw = await callOpenAICompatible({
    baseUrl: cand.baseUrl,
    apiKey: cand.apiKey,
    model: cand.model,
    systemInstruction: `${params.systemInstruction}\n\nIMPORTANT: Return ONLY valid JSON matching the requested schema. No markdown fences, no commentary.`,
    prompt: params.prompt,
    temperature: cand.temperature,
    jsonMode: true,
    customHeaders: cand.customHeaders,
    provider: cand.provider,
  });
  return JSON.parse(stripJsonFences(raw)) as T;
}

async function runSingleCandidateText(
  cand: FailoverCandidate,
  params: {
    systemInstruction: string;
    prompt: string;
  }
): Promise<string> {
  if (cand.provider === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey: cand.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const interaction = await withTimeout(
      ai.interactions.create({
        model: cand.model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        store: false,
      }),
      20_000,
      `Gemini (${cand.model})`
    );
    const text = interaction.output_text?.trim();
    if (!text) throw new Error('Gemini returned an empty text response.');
    return text;
  }

  return callOpenAICompatible({
    baseUrl: cand.baseUrl,
    apiKey: cand.apiKey,
    model: cand.model,
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    temperature: cand.temperature,
    jsonMode: false,
    customHeaders: cand.customHeaders,
    provider: cand.provider,
  });
}

export async function generateStructuredJSON<T>(params: {
  systemInstruction: string;
  prompt: string;
  geminiSchema?: Record<string, unknown>;
  overrideGeminiModel?: string;
}): Promise<{ data: T; provider: string; model: string; failover_attempts: string[] }> {
  const chain = buildFailoverChain({ overrideGeminiModel: params.overrideGeminiModel });
  if (chain.length === 0) {
    throw new Error(
      'No enabled AI provider with an API key is configured. Add at least one provider & API key in AI Agent settings.'
    );
  }

  const failures: string[] = [];

  for (const cand of chain) {
    try {
      const data = await runSingleCandidateJSON<T>(cand, params);
      return {
        data,
        provider: cand.providerLabel,
        model: cand.model,
        failover_attempts: failures,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown error';
      failures.push(`${cand.providerLabel} [${cand.model}]: ${reason}`);
      console.warn(`[AI Failover] ${cand.providerLabel} (${cand.model}) failed -> trying next:`, reason);
    }
  }

  throw new Error(`All configured AI providers/models failed:\n${failures.join(' | ')}`);
}

export async function generatePlainText(params: {
  systemInstruction: string;
  prompt: string;
  overrideGeminiModel?: string;
  onlyProviderId?: string;
}): Promise<{ text: string; provider: string; model: string; failover_attempts: string[] }> {
  const chain = buildFailoverChain({
    onlyProviderId: params.onlyProviderId,
    overrideGeminiModel: params.overrideGeminiModel,
  });
  if (chain.length === 0) {
    throw new Error(
      'No enabled AI provider with an API key is configured. Add at least one provider & API key in AI Agent settings.'
    );
  }

  const failures: string[] = [];

  for (const cand of chain) {
    try {
      const text = await runSingleCandidateText(cand, params);
      return {
        text,
        provider: cand.providerLabel,
        model: cand.model,
        failover_attempts: failures,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown error';
      failures.push(`${cand.providerLabel} [${cand.model}]: ${reason}`);
      console.warn(`[AI Failover] ${cand.providerLabel} (${cand.model}) failed -> trying next:`, reason);
    }
  }

  throw new Error(`All configured AI providers/models failed:\n${failures.join(' | ')}`);
}

export async function testAIProviderConnection(providerId?: string): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  latency_ms: number;
  reply: string;
  failover_attempts: string[];
}> {
  const start = Date.now();
  const res = await generatePlainText({
    onlyProviderId: providerId,
    systemInstruction:
      'You are HAXEN CRM diagnostic responder. Reply in 1 short sentence confirming connection is live.',
    prompt: 'Ping from HAXEN CRM. Confirm you are online.',
  });
  return {
    ok: true,
    provider: res.provider,
    model: res.model,
    latency_ms: Date.now() - start,
    reply: res.text,
    failover_attempts: res.failover_attempts,
  };
}
