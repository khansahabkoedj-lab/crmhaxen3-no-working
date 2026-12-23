import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEAL_STAGES,
  type AIPersonalityConfig,
  type AIProviderConfig,
  type AIProviderConfigPublic,
  type AIProviderEntry,
  type AIProviderEntryPublic,
  type Deal,
  type DealStage,
  type QuickReplyTemplate,
  type Workflow,
  type WorkflowRun,
} from '../src/types/crm.ts';

interface ExtensionStoreData {
  workflows: Workflow[];
  workflowRuns: WorkflowRun[];
  deals: Deal[];
  templates: QuickReplyTemplate[];
  aiPersonality: AIPersonalityConfig;
  aiProvider: AIProviderConfig;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'haxen-crm-extensions.json');

function nowIso(): string {
  return new Date().toISOString();
}

function getStageProbability(stage: DealStage): number {
  const found = DEAL_STAGES.find((s) => s.id === stage);
  return found ? found.probability : 20;
}

function createDefaultStore(): ExtensionStoreData {
  const ts = nowIso();
  return {
    aiPersonality: {
      preset: 'consultative_closer',
      persona_name: 'HAXEN Solutions Advisor',
      company_name: 'HAXEN',
      response_length: 'concise',
      use_emojis: false,
      auto_create_deal_on_interest: true,
      ask_qualifying_questions: true,
      greeting_style: 'Warm, confident, and direct',
      updated_at: ts,
    },
    aiProvider: {
      provider: 'gemini',
      provider_label: 'Google Gemini',
      base_url: '',
      api_key: '',
      model: 'gemini-4-hydrogen',
      temperature: 0.4,
      custom_headers: {},
      updated_at: ts,
    },
    workflows: [
      {
        id: 'wf_website_inquiry',
        name: 'Website Inquiry Auto-Responder & Deal Qualifier',
        description:
          'Triggers when a WhatsApp customer asks for a website, landing page, or online store. Classifies lead, creates a pipeline deal, replies immediately, and schedules a 24h follow-up.',
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: 'n_web_trigger',
            category: 'trigger',
            type: 'trigger_keyword',
            label: 'WhatsApp Keyword Trigger',
            description: 'Matches website, landing page, portfolio, or ecommerce messages',
            config: {
              keywords: ['website', 'web site', 'landing page', 'ecommerce', 'store', 'portfolio', 'site'],
              match_mode: 'any',
            },
          },
          {
            id: 'n_web_classify',
            category: 'action',
            type: 'action_classify_contact',
            label: 'Tag as Website Lead',
            description: 'Updates contact classification and service interest in CRM',
            config: {
              lead_classification: 'Wants Website',
              service_interest: 'Website Development',
              lead_status: 'qualified',
            },
          },
          {
            id: 'n_web_deal',
            category: 'action',
            type: 'action_create_deal',
            label: 'Create Website Deal',
            description: 'Automatically adds opportunity to Sales Pipeline',
            config: {
              deal_title_template: '{{name}} — Website Project',
              deal_value: 85000,
              deal_currency: 'PKR',
              deal_stage: 'qualified',
            },
          },
          {
            id: 'n_web_reply',
            category: 'action',
            type: 'action_send_whatsapp',
            label: 'Send Website Response',
            description: 'Replies with tailored discovery questions on WhatsApp',
            config: {
              message_template:
                'Hi {{name}}, thanks for reaching out to HAXEN! We design fast, mobile-first custom websites built for conversions. Could you share your business type and whether you need a business site, portfolio, or e-commerce store?',
            },
          },
          {
            id: 'n_web_followup',
            category: 'action',
            type: 'action_schedule_followup',
            label: 'Schedule 24h Follow-Up',
            description: 'Queues a polite follow-up if the lead does not reply',
            config: {
              delay_hours: 24,
              followup_message:
                'Hi {{name}}, just checking in regarding your website project. Would you like us to share a quick demo or rough timeline?',
            },
          },
        ],
      },
      {
        id: 'wf_webapp_software',
        name: 'Web App & Custom Software Router',
        description:
          'Triggers when a customer asks about a web app, SaaS platform, CRM, dashboard, or custom software. Classifies lead, opens a pipeline deal, and drafts an intelligent AI reply.',
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: 'n_app_trigger',
            category: 'trigger',
            type: 'trigger_keyword',
            label: 'Web App / Software Trigger',
            description: 'Matches web app, SaaS, dashboard, portal, CRM, or automation',
            config: {
              keywords: ['web app', 'webapp', 'saas', 'software', 'crm', 'dashboard', 'portal', 'automation', 'system'],
              match_mode: 'any',
            },
          },
          {
            id: 'n_app_classify',
            category: 'action',
            type: 'action_classify_contact',
            label: 'Tag as Software Lead',
            description: 'Sets CRM lead classification to Wants Software',
            config: {
              lead_classification: 'Wants Software',
              service_interest: 'Web Applications',
              lead_status: 'qualified',
            },
          },
          {
            id: 'n_app_deal',
            category: 'action',
            type: 'action_create_deal',
            label: 'Create Web App Deal',
            description: 'Adds high-value software opportunity to Sales Pipeline',
            config: {
              deal_title_template: '{{name}} — Web App / Software',
              deal_value: 180000,
              deal_currency: 'PKR',
              deal_stage: 'qualified',
            },
          },
          {
            id: 'n_app_ai',
            category: 'action',
            type: 'action_ai_reply',
            label: 'AI Technical Discovery Reply',
            description: 'Uses Gemini AI to answer and ask 2 sharp scoping questions',
            config: {
              ai_prompt:
                'The customer is asking about a web application or custom software. Acknowledge their exact need, briefly confirm HAXEN builds full-stack web apps and automation systems, and ask 2 short questions about their core features and timeline.',
              fallback_message:
                'Hi {{name}}, thanks for messaging HAXEN! We specialize in custom web applications, dashboards, and business automation. What are the 2-3 main features you need in your system?',
            },
          },
        ],
      },
      {
        id: 'wf_mobile_app',
        name: 'Mobile App Development Qualifier',
        description:
          'Triggers on Android, iOS, Flutter, or mobile app inquiries. Qualifies the lead, creates a pipeline opportunity, and responds instantly.',
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: 'n_mob_trigger',
            category: 'trigger',
            type: 'trigger_keyword',
            label: 'Mobile App Keyword Trigger',
            description: 'Matches mobile app, android, ios, flutter, or play store',
            config: {
              keywords: ['mobile app', 'android', 'ios', 'flutter', 'iphone app', 'play store'],
              match_mode: 'any',
            },
          },
          {
            id: 'n_mob_classify',
            category: 'action',
            type: 'action_classify_contact',
            label: 'Tag as Mobile App Lead',
            description: 'Updates contact to Wants Mobile App',
            config: {
              lead_classification: 'Wants Mobile App',
              service_interest: 'Mobile App Development',
              lead_status: 'qualified',
            },
          },
          {
            id: 'n_mob_deal',
            category: 'action',
            type: 'action_create_deal',
            label: 'Create Mobile App Deal',
            description: 'Adds Mobile App deal to Pipeline',
            config: {
              deal_title_template: '{{name}} — Mobile App',
              deal_value: 220000,
              deal_currency: 'PKR',
              deal_stage: 'qualified',
            },
          },
          {
            id: 'n_mob_reply',
            category: 'action',
            type: 'action_send_whatsapp',
            label: 'Send Mobile App Reply',
            description: 'Sends instant mobile app qualification message',
            config: {
              message_template:
                'Hi {{name}}, great to hear from you! We build high-performance Android & iOS mobile apps at HAXEN. Are you targeting Android, iOS, or both, and do you have a rough feature list ready?',
            },
          },
        ],
      },
      {
        id: 'wf_general_welcome',
        name: 'General Greeting & Smart AI Triage',
        description:
          'Fallback automation for greetings (Hi, Hello, Salam) or general messages that do not match a specific service keyword.',
        is_active: false,
        stop_on_match: false,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: 'n_gen_trigger',
            category: 'trigger',
            type: 'trigger_whatsapp_message',
            label: 'Any Inbound WhatsApp Message',
            description: 'Runs on any incoming customer message',
            config: {},
          },
          {
            id: 'n_gen_cond',
            category: 'condition',
            type: 'condition_consent',
            label: 'Verify Opted-In Consent',
            description: 'Ensures contact has not opted out',
            config: {
              required_consent: 'opted_in',
            },
          },
          {
            id: 'n_gen_ai',
            category: 'action',
            type: 'action_ai_reply',
            label: 'Smart AI Triage Reply',
            description: 'Greets customer and identifies whether they need a Website, Web App, or Mobile App',
            config: {
              ai_prompt:
                'Greet the customer warmly on behalf of HAXEN and politely ask how we can help—whether they are looking for a Website, Web Application, Mobile App, or Business Automation.',
              fallback_message:
                'Assalam-o-Alaikum {{name}}! Welcome to HAXEN. How can we help you today—are you looking for a Website, Web App, Mobile App, or Custom Software?',
            },
          },
        ],
      },
    ],
    workflowRuns: [],
    deals: [],
    templates: [
      {
        id: 'tpl_greeting',
        title: 'Warm Business Greeting',
        category: 'Greeting',
        shortcut: '/hi',
        body: 'Assalam-o-Alaikum {{name}}! Thanks for contacting HAXEN. How can we help you today—are you looking for a Website, Web App, Mobile App, or Automation system?',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
      {
        id: 'tpl_website',
        title: 'Website Discovery Questions',
        category: 'Website',
        shortcut: '/website',
        body: 'Hi {{name}}, we build fast, modern custom websites tailored to your brand. To share the best recommendation, could you tell us: 1) Your business niche, 2) Approximate pages/features needed, and 3) Your target launch timeline?',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
      {
        id: 'tpl_webapp',
        title: 'Web App / SaaS Scoping',
        category: 'Web App',
        shortcut: '/webapp',
        body: 'Hi {{name}}, we develop full-stack web applications, CRMs, and custom dashboards. Could you share the core workflow you want to automate and how many users or staff members will use the system?',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
      {
        id: 'tpl_mobile',
        title: 'Mobile App Discovery',
        category: 'Mobile App',
        shortcut: '/mobile',
        body: 'Hi {{name}}, we build cross-platform Android & iOS mobile apps. Are you planning to launch on Play Store, App Store, or both, and do you already have designs or a feature list?',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
      {
        id: 'tpl_pricing',
        title: 'Pricing & Consultation Call',
        category: 'Pricing',
        shortcut: '/price',
        body: 'Hi {{name}}, pricing depends on exact features and integrations so you never overpay for what you do not need. Share 3-4 key requirements here—or let us know a quick 10-minute slot—and we will send a clear breakdown.',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
      {
        id: 'tpl_followup',
        title: 'Polite 24h Follow-Up',
        category: 'Follow-Up',
        shortcut: '/followup',
        body: 'Hi {{name}}, just following up on your {{service}} inquiry. Would you like us to prepare a quick visual preview or timeline estimate for you?',
        usage_count: 0,
        created_at: ts,
        updated_at: ts,
      },
    ],
  };
}

class AutomationStore {
  private data: ExtensionStoreData;

  constructor() {
    this.data = this.load();
  }

  private load(): ExtensionStoreData {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as Partial<ExtensionStoreData>;
        const defaults = createDefaultStore();
        return {
          workflows: Array.isArray(parsed.workflows) ? parsed.workflows : defaults.workflows,
          workflowRuns: Array.isArray(parsed.workflowRuns) ? parsed.workflowRuns : [],
          deals: Array.isArray(parsed.deals) ? parsed.deals : [],
          templates: Array.isArray(parsed.templates) ? parsed.templates : defaults.templates,
          aiPersonality: parsed.aiPersonality
            ? { ...defaults.aiPersonality, ...parsed.aiPersonality }
            : defaults.aiPersonality,
          aiProvider: parsed.aiProvider
            ? { ...defaults.aiProvider, ...parsed.aiProvider }
            : defaults.aiProvider,
        };
      }
    } catch {
      // Fallback to clean defaults on corrupt JSON
    }
    const fresh = createDefaultStore();
    this.save(fresh);
    return fresh;
  }

  private save(nextData?: ExtensionStoreData): void {
    const target = nextData || this.data;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(target, null, 2), 'utf8');
      fs.renameSync(tmp, STORE_PATH);
    } catch {
      // Non-fatal in read-only environments
    }
  }

  // --- Workflows ---
  getWorkflows(): Workflow[] {
    return this.data.workflows;
  }

  getWorkflowById(id: string): Workflow | undefined {
    return this.data.workflows.find((w) => w.id === id);
  }

  createWorkflow(input: Omit<Workflow, 'id' | 'executions_count' | 'last_executed_at' | 'created_at' | 'updated_at'>): Workflow {
    const ts = nowIso();
    const wf: Workflow = {
      ...input,
      id: `wf_${crypto.randomBytes(6).toString('hex')}`,
      executions_count: 0,
      last_executed_at: null,
      created_at: ts,
      updated_at: ts,
    };
    this.data.workflows.unshift(wf);
    this.save();
    return wf;
  }

  updateWorkflow(id: string, patch: Partial<Workflow>): Workflow | null {
    const idx = this.data.workflows.findIndex((w) => w.id === id);
    if (idx === -1) return null;
    this.data.workflows[idx] = {
      ...this.data.workflows[idx],
      ...patch,
      id,
      updated_at: nowIso(),
    };
    this.save();
    return this.data.workflows[idx];
  }

  deleteWorkflow(id: string): boolean {
    const before = this.data.workflows.length;
    this.data.workflows = this.data.workflows.filter((w) => w.id !== id);
    if (this.data.workflows.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  recordWorkflowRun(run: WorkflowRun): void {
    this.data.workflowRuns.unshift(run);
    if (this.data.workflowRuns.length > 100) {
      this.data.workflowRuns = this.data.workflowRuns.slice(0, 100);
    }
    const wf = this.data.workflows.find((w) => w.id === run.workflow_id);
    if (wf && run.status === 'completed') {
      wf.executions_count = (wf.executions_count || 0) + 1;
      wf.last_executed_at = run.started_at;
    }
    this.save();
  }

  getWorkflowRuns(workflowId?: string): WorkflowRun[] {
    if (!workflowId) return this.data.workflowRuns;
    return this.data.workflowRuns.filter((r) => r.workflow_id === workflowId);
  }

  // --- Sales Pipeline Deals ---
  getDeals(): Deal[] {
    return this.data.deals;
  }

  createDeal(input: Omit<Deal, 'id' | 'probability' | 'created_at' | 'updated_at'> & { probability?: number }): Deal {
    const ts = nowIso();
    const deal: Deal = {
      ...input,
      id: `deal_${crypto.randomBytes(6).toString('hex')}`,
      probability: input.probability ?? getStageProbability(input.stage),
      created_at: ts,
      updated_at: ts,
    };
    this.data.deals.unshift(deal);
    this.save();
    return deal;
  }

  updateDeal(id: string, patch: Partial<Deal>): Deal | null {
    const idx = this.data.deals.findIndex((d) => d.id === id);
    if (idx === -1) return null;
    const current = this.data.deals[idx];
    const nextStage = patch.stage ?? current.stage;
    const nextProb =
      patch.probability !== undefined
        ? patch.probability
        : patch.stage && patch.stage !== current.stage
          ? getStageProbability(nextStage)
          : current.probability;
    this.data.deals[idx] = {
      ...current,
      ...patch,
      id,
      stage: nextStage,
      probability: nextProb,
      updated_at: nowIso(),
    };
    this.save();
    return this.data.deals[idx];
  }

  deleteDeal(id: string): boolean {
    const before = this.data.deals.length;
    this.data.deals = this.data.deals.filter((d) => d.id !== id);
    if (this.data.deals.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  // --- Quick Reply Templates ---
  getTemplates(): QuickReplyTemplate[] {
    return this.data.templates;
  }

  createTemplate(input: Omit<QuickReplyTemplate, 'id' | 'usage_count' | 'created_at' | 'updated_at'>): QuickReplyTemplate {
    const ts = nowIso();
    const tpl: QuickReplyTemplate = {
      ...input,
      id: `tpl_${crypto.randomBytes(6).toString('hex')}`,
      usage_count: 0,
      created_at: ts,
      updated_at: ts,
    };
    this.data.templates.unshift(tpl);
    this.save();
    return tpl;
  }

  updateTemplate(id: string, patch: Partial<QuickReplyTemplate>): QuickReplyTemplate | null {
    const idx = this.data.templates.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    this.data.templates[idx] = {
      ...this.data.templates[idx],
      ...patch,
      id,
      updated_at: nowIso(),
    };
    this.save();
    return this.data.templates[idx];
  }

  deleteTemplate(id: string): boolean {
    const before = this.data.templates.length;
    this.data.templates = this.data.templates.filter((t) => t.id !== id);
    if (this.data.templates.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  // --- AI Personality ---
  getAIPersonality(): AIPersonalityConfig {
    return this.data.aiPersonality;
  }

  updateAIPersonality(patch: Partial<AIPersonalityConfig>): AIPersonalityConfig {
    this.data.aiPersonality = {
      ...this.data.aiPersonality,
      ...patch,
      updated_at: nowIso(),
    };
    this.save();
    return this.data.aiPersonality;
  }

  // --- AI Provider & Multi-Provider Failover Pool ---
  private normalizeProviderEntries(p: AIProviderConfig): AIProviderEntry[] {
    if (Array.isArray(p.providers) && p.providers.length > 0) {
      return p.providers.map((entry, idx) => ({
        id: entry.id || `prov_${idx + 1}`,
        provider: entry.provider || 'gemini',
        provider_label: entry.provider_label || entry.provider || 'AI Provider',
        base_url: entry.base_url || '',
        api_key: entry.api_key || '',
        models: Array.isArray(entry.models)
          ? entry.models.map((m) => String(m).trim()).filter(Boolean)
          : [],
        enabled: entry.enabled !== false,
        temperature: typeof entry.temperature === 'number' ? entry.temperature : 0.4,
        custom_headers: entry.custom_headers || {},
      }));
    }
    return [
      {
        id: 'prov_primary',
        provider: p.provider || 'gemini',
        provider_label: p.provider_label || 'Google Gemini',
        base_url: p.base_url || '',
        api_key: p.api_key || '',
        models: p.model ? [p.model] : ['gemini-2.5-flash', 'gemini-2.0-flash'],
        enabled: true,
        temperature: typeof p.temperature === 'number' ? p.temperature : 0.4,
        custom_headers: p.custom_headers || {},
      },
    ];
  }

  getAIProviderEntries(): AIProviderEntry[] {
    return this.normalizeProviderEntries(this.data.aiProvider);
  }

  getAIProviderConfig(): AIProviderConfig {
    const entries = this.normalizeProviderEntries(this.data.aiProvider);
    return {
      ...this.data.aiProvider,
      providers: entries,
    };
  }

  getAIProviderPublic(): AIProviderConfigPublic {
    const p = this.data.aiProvider;
    const entries = this.normalizeProviderEntries(p);
    const primary = entries.find((e) => e.enabled) || entries[0];
    const effectiveKey =
      primary.api_key || (primary.provider === 'gemini' ? process.env.GEMINI_API_KEY || '' : '');

    const publicEntries: AIProviderEntryPublic[] = entries.map((e) => {
      const effKey = e.api_key || (e.provider === 'gemini' ? process.env.GEMINI_API_KEY || '' : '');
      return {
        id: e.id,
        provider: e.provider,
        provider_label: e.provider_label,
        base_url: e.base_url,
        has_api_key: Boolean(effKey),
        api_key_last4: effKey.length >= 4 ? effKey.slice(-4) : '',
        models: e.models,
        enabled: e.enabled,
        temperature: e.temperature,
        custom_headers: e.custom_headers || {},
      };
    });

    return {
      provider: primary.provider,
      provider_label: primary.provider_label,
      base_url: primary.base_url,
      has_api_key: Boolean(effectiveKey),
      api_key_last4: effectiveKey.length >= 4 ? effectiveKey.slice(-4) : '',
      model: primary.models[0] || p.model || 'gemini-2.5-flash',
      temperature: primary.temperature,
      custom_headers: primary.custom_headers || {},
      providers: publicEntries,
      updated_at: p.updated_at,
    };
  }

  updateAIProviderConfig(
    patch: Omit<Partial<AIProviderConfig>, 'providers'> & {
      providers?: Array<Partial<AIProviderEntry> & { id?: string }>;
    }
  ): AIProviderConfigPublic {
    const current = this.data.aiProvider;
    const existingEntries = this.normalizeProviderEntries(current);

    let nextEntries: AIProviderEntry[] = existingEntries;

    if (Array.isArray(patch.providers) && patch.providers.length > 0) {
      const existingById = new Map(existingEntries.map((e) => [e.id, e]));
      nextEntries = patch.providers.map((item, idx) => {
        const id = (item.id || '').trim() || `prov_${crypto.randomBytes(4).toString('hex')}`;
        const prev = existingById.get(id);
        const rawKey = item.api_key;
        const nextKey =
          rawKey !== undefined && rawKey.trim() !== ''
            ? rawKey === '__CLEAR__'
              ? ''
              : rawKey.trim()
            : prev?.api_key || '';
        const models = Array.isArray(item.models)
          ? Array.from(new Set(item.models.map((m) => String(m).trim()).filter(Boolean)))
          : prev?.models || [];
        return {
          id,
          provider: item.provider || prev?.provider || 'gemini',
          provider_label: (item.provider_label || prev?.provider_label || `Provider ${idx + 1}`).trim(),
          base_url: (item.base_url ?? prev?.base_url ?? '').trim(),
          api_key: nextKey,
          models: models.length > 0 ? models : ['gemini-2.5-flash'],
          enabled: item.enabled !== undefined ? item.enabled : prev ? prev.enabled : true,
          temperature:
            typeof item.temperature === 'number'
              ? item.temperature
              : prev?.temperature ?? 0.4,
          custom_headers: item.custom_headers ?? prev?.custom_headers ?? {},
        };
      });
    } else {
      // Legacy single-provider patch: update the first provider entry
      const primary = existingEntries[0];
      const nextKey =
        patch.api_key !== undefined && patch.api_key.trim() !== ''
          ? patch.api_key === '__CLEAR__'
            ? ''
            : patch.api_key.trim()
          : primary.api_key;
      const updatedPrimary: AIProviderEntry = {
        ...primary,
        provider: patch.provider ?? primary.provider,
        provider_label: patch.provider_label ?? primary.provider_label,
        base_url: patch.base_url ?? primary.base_url,
        api_key: nextKey,
        models: patch.model
          ? [patch.model.trim(), ...primary.models.filter((m) => m !== patch.model?.trim())]
          : primary.models,
        temperature: patch.temperature ?? primary.temperature,
        custom_headers: patch.custom_headers ?? primary.custom_headers,
      };
      nextEntries = [updatedPrimary, ...existingEntries.slice(1)];
    }

    const activePrimary = nextEntries.find((e) => e.enabled) || nextEntries[0];
    this.data.aiProvider = {
      ...current,
      provider: activePrimary.provider,
      provider_label: activePrimary.provider_label,
      base_url: activePrimary.base_url,
      api_key: activePrimary.api_key,
      model: activePrimary.models[0] || current.model,
      temperature: activePrimary.temperature,
      custom_headers: activePrimary.custom_headers || {},
      providers: nextEntries,
      updated_at: nowIso(),
    };
    this.save();
    return this.getAIProviderPublic();
  }
}

export const automationStore = new AutomationStore();
