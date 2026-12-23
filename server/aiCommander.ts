import fs from 'node:fs';
import path from 'node:path';
import type {
  AICommanderActionResult,
  AICommanderResponse,
  AIPersonalityPreset,
  Contact,
  DealStage,
  LeadClassification,
  MediaFile,
  NavSection,
  QuickReplyTemplate,
  Workflow,
  WorkflowNode,
  WorkflowNodeCategory,
  WorkflowNodeType,
} from '../src/types/crm.ts';
import { generateStructuredJSON } from './aiProvider.ts';
import { automationStore } from './automationStore.ts';
import { UPLOADS_DIR, crmStore } from './db.ts';
import { normalizeSmartPhone } from './smartContactParser.ts';
import {
  getWhatsAppPeerInfo,
  isWhatsAppConnected,
  sendWhatsAppAudioMessage,
  sendWhatsAppMediaMessage,
  sendWhatsAppTextMessage,
} from './whatsapp.ts';
import { runWorkflowForContacts } from './workflowEngine.ts';

interface RawAction {
  type: string;
  payload?: Record<string, unknown>;
}

interface CommanderPlan {
  reply: string;
  actions?: RawAction[];
}

function autoLayoutNodes(nodes: WorkflowNode[]): WorkflowNode[] {
  return nodes.map((n, idx) => ({
    ...n,
    id: n.id || `node_${Date.now()}_${idx}`,
    position: n.position ?? { x: 80 + idx * 336, y: 170 },
  }));
}

function sanitizeWorkflowNodes(rawNodes: unknown): WorkflowNode[] {
  if (!Array.isArray(rawNodes)) return [];
  const validTypes = new Set<WorkflowNodeType>([
    'trigger_whatsapp_message',
    'trigger_keyword',
    'trigger_new_contact',
    'condition_keyword',
    'condition_service',
    'condition_consent',
    'condition_has_email',
    'action_delay',
    'action_send_whatsapp',
    'action_send_voice',
    'action_send_media',
    'action_ai_reply',
    'action_classify_contact',
    'action_add_note',
    'action_toggle_ai',
    'action_create_deal',
    'action_schedule_followup',
    'action_assign_agent',
    'action_http_webhook',
  ]);

  const parsed: WorkflowNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i] as Record<string, unknown>;
    const type = String(item?.type || '') as WorkflowNodeType;
    if (!validTypes.has(type)) continue;
    const category: WorkflowNodeCategory = type.startsWith('trigger_')
      ? 'trigger'
      : type.startsWith('condition_')
        ? 'condition'
        : 'action';
    parsed.push({
      id: typeof item.id === 'string' && item.id ? item.id : `node_${Date.now()}_${i}`,
      category,
      type,
      label: typeof item.label === 'string' && item.label ? item.label : type.replace(/_/g, ' '),
      description: typeof item.description === 'string' ? item.description : '',
      position: { x: 80 + parsed.length * 336, y: 170 },
      config: (item.config && typeof item.config === 'object' ? item.config : {}) as WorkflowNode['config'],
    });
  }
  return autoLayoutNodes(parsed);
}

function resolveMediaBuffer(media: MediaFile): Buffer | null {
  const candidates = [
    media.storage_path,
    media.storage_path ? path.join(UPLOADS_DIR, path.basename(media.storage_path)) : '',
    media.file_name ? path.join(UPLOADS_DIR, media.file_name) : '',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p);
  }
  return null;
}

function findBestContact(contacts: Contact[], query: string): Contact | undefined {
  const raw = String(query || '').trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  const digits = raw.replace(/\D/g, '');
  const norm = normalizeSmartPhone(raw, '92');

  // 1. Exact ID or E.164 phone
  const exact = contacts.find(
    (c) =>
      c.id === raw ||
      (norm.valid && c.phone_e164 === norm.e164) ||
      (digits.length >= 7 && c.phone_e164.replace(/\D/g, '').endsWith(digits.slice(-9)))
  );
  if (exact) return exact;

  // 2. Exact name match
  const exactName = contacts.find((c) => c.full_name.toLowerCase() === lower);
  if (exactName) return exactName;

  // 3. Partial name or company match
  return contacts.find(
    (c) =>
      c.full_name.toLowerCase().includes(lower) ||
      c.company.toLowerCase().includes(lower) ||
      lower.includes(c.full_name.toLowerCase())
  );
}

function findBestMedia(
  mediaFiles: MediaFile[],
  query?: string,
  preferAudio = false
): MediaFile | undefined {
  const pool = preferAudio
    ? mediaFiles.filter((m) => m.mime_type.startsWith('audio/'))
    : mediaFiles;
  const searchPool = pool.length > 0 ? pool : mediaFiles;
  if (searchPool.length === 0) return undefined;

  const q = String(query || '').trim().toLowerCase();
  if (!q) return searchPool[0];

  return (
    searchPool.find(
      (m) =>
        m.id === query ||
        m.title.toLowerCase().includes(q) ||
        m.file_name.toLowerCase().includes(q)
    ) || searchPool[0]
  );
}

async function dispatchDirectTextToContact(
  contact: Contact,
  messageText: string
): Promise<{ ok: boolean; error?: string }> {
  const conv = await crmStore.ensureConversation(contact.id);
  const sendRes = await sendWhatsAppTextMessage({
    toE164: contact.phone_e164,
    body: messageText,
  });

  await crmStore.addMessage({
    conversation_id: conv.id,
    contact_id: contact.id,
    campaign_id: null,
    meta_message_id: sendRes.meta_message_id || null,
    direction: 'outbound',
    sender_type: 'human_admin',
    message_type: 'text',
    body: messageText,
    media_file_id: null,
    media_url: null,
    meta_media_id: null,
    delivery_status: sendRes.ok ? 'sent' : 'failed',
    error_reason: sendRes.error || null,
    classification: null,
    ai_model_used: 'ai-commander',
  });

  return sendRes;
}

export async function generateWorkflowWithAI(instruction: string): Promise<{
  workflow: Workflow;
  provider: string;
  model: string;
}> {
  const mediaFiles = await crmStore.getMediaFiles();
  const audioHint = mediaFiles
    .filter((m) => m.mime_type.startsWith('audio/'))
    .slice(0, 5)
    .map((m) => `${m.id}: ${m.title || m.file_name}`)
    .join(', ');

  const systemInstruction = `You are HAXEN CRM's n8n-style Visual Workflow Architect.
Generate a complete, practical WhatsApp automation workflow as JSON.
Allowed node types ONLY:
- Triggers (put 1 first): trigger_whatsapp_message, trigger_keyword, trigger_new_contact
- Conditions (optional): condition_keyword, condition_service, condition_consent, condition_has_email
- Actions: action_delay, action_send_whatsapp, action_send_voice, action_send_media, action_ai_reply, action_classify_contact, action_add_note, action_toggle_ai, action_create_deal, action_schedule_followup, action_assign_agent, action_http_webhook

Available Audio/Voice files in library: ${audioHint || 'none uploaded yet (leave media_file_id empty to auto-pick latest audio)'}

Config fields per type:
- trigger_new_contact: { category_filter?: string, source_filter?: "any" | "import" | "manual" | "whatsapp" }
- trigger_keyword / condition_keyword: { keywords: string[], match_mode: "any" | "all" | "exact" }
- condition_service: { service_match: string }
- condition_consent: { required_consent: "opted_in" | "pending" | "opted_out" }
- condition_has_email: { require_field: "email" | "company" | "either" }
- action_delay: { delay_seconds: number, random_jitter?: boolean }
- action_send_whatsapp: { message_template: string } (may use {{name}}, {{phone}}, {{service}}, {{category}}, {{company}}, {{notes}}, {{message}})
- action_send_voice: { media_file_id?: string, as_voice_note?: boolean }
- action_send_media: { media_file_id?: string, media_caption?: string }
- action_ai_reply: { ai_prompt: string, fallback_message: string }
- action_classify_contact: { lead_classification: "Interested" | "Wants Website" | "Wants Mobile App" | "Wants Software" | "Wants Pricing" | "Wants More Information" | "Meeting Requested" | "Needs Human Support", service_interest: string, lead_status: "new" | "contacted" | "engaged" | "qualified" | "converted" }
- action_add_note: { note_text: string }
- action_toggle_ai: { ai_enabled: boolean }
- action_create_deal: { deal_title_template: string, deal_value: number, deal_currency: "PKR" | "USD", deal_stage: "new_lead" | "qualified" | "proposal_sent" | "negotiation" }
- action_schedule_followup: { delay_hours: number, followup_message: string }
- action_http_webhook: { webhook_url: string, webhook_method: "POST" | "PUT" }

Return JSON: { "name": string, "description": string, "is_active": true, "stop_on_match": true, "nodes": [...] }.`;

  try {
    const res = await generateStructuredJSON<{
      name: string;
      description: string;
      is_active?: boolean;
      stop_on_match?: boolean;
      nodes: WorkflowNode[];
    }>({
      systemInstruction,
      prompt: `Build a complete n8n-style WhatsApp workflow for this request:\n"${instruction}"`,
    });

    const nodes = sanitizeWorkflowNodes(res.data.nodes);
    if (nodes.length === 0) {
      throw new Error('AI returned no valid workflow nodes.');
    }

    const created = automationStore.createWorkflow({
      name: res.data.name || 'AI Generated Workflow',
      description: res.data.description || instruction,
      is_active: res.data.is_active ?? true,
      stop_on_match: res.data.stop_on_match ?? true,
      nodes,
    });

    return { workflow: created, provider: res.provider, model: res.model };
  } catch {
    const lower = instruction.toLowerCase();
    const isNewContact = /new\s*contact|import|auto\s*outreach|bulk|voice/.test(lower);

    if (isNewContact) {
      const wantsVoice = /voice|audio|ptt/.test(lower);
      const nodes: WorkflowNode[] = [
        {
          id: `n_trig_${Date.now()}`,
          category: 'trigger',
          type: 'trigger_new_contact',
          label: 'New Contact / Import',
          description: 'Fires automatically whenever contacts are added or imported',
          config: { source_filter: 'any', category_filter: '' },
        },
        {
          id: `n_delay_${Date.now() + 1}`,
          category: 'action',
          type: 'action_delay',
          label: 'Smart Delay (5s)',
          description: 'Human-like pacing before sending',
          config: { delay_seconds: 5, random_jitter: true },
        },
        {
          id: `n_msg_${Date.now() + 2}`,
          category: 'action',
          type: 'action_send_whatsapp',
          label: 'Send Welcome Text',
          description: 'Personalized intro message',
          config: {
            message_template:
              'Assalam-o-Alaikum {{name}}! Main HAXEN se baat kar raha hoon. Hum {{category}} businesses ke liye modern Websites, Apps aur WhatsApp Automation banate hain. Kya main aapko quick demo share karoon?',
          },
        },
      ];
      if (wantsVoice) {
        nodes.push({
          id: `n_voice_${Date.now() + 3}`,
          category: 'action',
          type: 'action_send_voice',
          label: 'Send Voice Note',
          description: 'Sends your uploaded voice note as WhatsApp PTT',
          config: { media_file_id: mediaFiles.find((m) => m.mime_type.startsWith('audio/'))?.id || '', as_voice_note: true },
        });
      }
      const created = automationStore.createWorkflow({
        name: wantsVoice ? 'New Import Auto Text + Voice Outreach' : 'New Contact Auto Welcome Flow',
        description: instruction,
        is_active: true,
        stop_on_match: false,
        nodes: autoLayoutNodes(nodes),
      });
      return { workflow: created, provider: 'local-architect', model: 'deterministic-fallback' };
    }

    const isMobile = /mobile|android|ios|flutter|app/.test(lower) && !/web\s*app/.test(lower);
    const isWebApp = /web\s*app|saas|dashboard|crm|software|portal/.test(lower);
    const keywords = isMobile
      ? ['mobile app', 'android', 'ios', 'flutter']
      : isWebApp
        ? ['web app', 'saas', 'dashboard', 'software', 'system']
        : ['website', 'web site', 'landing page', 'ecommerce', 'store'];
    const service = isMobile
      ? 'Mobile App Development'
      : isWebApp
        ? 'Web Applications'
        : 'Website Development';
    const classification: LeadClassification = isMobile
      ? 'Wants Mobile App'
      : isWebApp
        ? 'Wants Software'
        : 'Wants Website';

    const created = automationStore.createWorkflow({
      name: isMobile
        ? 'AI Flow — Mobile App Automation'
        : isWebApp
          ? 'AI Flow — Web App & Software Automation'
          : 'AI Flow — Website Inquiry Automation',
      description: instruction,
      is_active: true,
      stop_on_match: true,
      nodes: autoLayoutNodes([
        {
          id: `n_trig_${Date.now()}`,
          category: 'trigger',
          type: 'trigger_keyword',
          label: 'Keyword Trigger',
          description: `Triggers on ${service} keywords`,
          config: { keywords, match_mode: 'any' },
        },
        {
          id: `n_cls_${Date.now() + 1}`,
          category: 'action',
          type: 'action_classify_contact',
          label: `Classify: ${classification}`,
          description: 'Updates contact interest & stage',
          config: { lead_classification: classification, service_interest: service, lead_status: 'qualified' },
        },
        {
          id: `n_deal_${Date.now() + 2}`,
          category: 'action',
          type: 'action_create_deal',
          label: 'Create Pipeline Deal',
          description: 'Adds qualified deal to Sales Pipeline',
          config: {
            deal_title_template: `{{name}} — ${service}`,
            deal_value: isMobile ? 220000 : isWebApp ? 180000 : 85000,
            deal_currency: 'PKR',
            deal_stage: 'qualified',
          },
        },
        {
          id: `n_ai_${Date.now() + 3}`,
          category: 'action',
          type: 'action_ai_reply',
          label: 'AI Smart WhatsApp Reply',
          description: 'Qualifies scope, budget, and timeline',
          config: {
            ai_prompt: `Customer asked about ${service}. Respond warmly for HAXEN and ask 2 brief qualifying questions about scope and timeline.`,
            fallback_message: `Hi {{name}}, thanks for contacting HAXEN regarding ${service}! Could you share your main requirements and target timeline?`,
          },
        },
        {
          id: `n_fu_${Date.now() + 4}`,
          category: 'action',
          type: 'action_schedule_followup',
          label: '24h Auto Follow-Up',
          description: 'Follows up automatically if no reply',
          config: {
            delay_hours: 24,
            followup_message: `Hi {{name}}, following up on your ${service} inquiry. Would you like a quick demo or estimate?`,
          },
        },
      ]),
    });

    return { workflow: created, provider: 'local-architect', model: 'deterministic-fallback' };
  }
}

export async function runAICommander(params: {
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  actorName: string;
}): Promise<AICommanderResponse> {
  const [contacts, mediaFiles, aiSettings, metrics] = await Promise.all([
    crmStore.getContacts(),
    crmStore.getMediaFiles(),
    crmStore.getAIAgentSettings(),
    crmStore.getDashboardMetrics(),
  ]);
  const workflows = automationStore.getWorkflows();
  const deals = automationStore.getDeals();
  const templates = automationStore.getTemplates();
  const personality = automationStore.getAIPersonality();
  const waConnected = isWhatsAppConnected();
  const msgCounts = await crmStore.getContactMessageCounts();
  const isUnmessaged = (c: Contact) => {
    const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
    return counts.outbound === 0 && !c.last_message_at;
  };
  const unmessagedCount = contacts.filter((c) => c.consent_status !== 'opted_out' && isUnmessaged(c)).length;

  const categories = Array.from(new Set(contacts.map((c) => c.service_interest).filter(Boolean)));

  const crmSnapshot = {
    whatsapp_connected: waConnected,
    total_contacts: contacts.length,
    unmessaged_contacts_count: unmessagedCount,
    categories,
    contacts_directory: contacts.slice(0, 45).map((c) => ({
      id: c.id,
      name: c.full_name,
      phone: c.phone_e164,
      category: c.service_interest,
      company: c.company,
      classification: c.lead_classification,
      never_messaged: isUnmessaged(c),
    })),
    media_library: mediaFiles.slice(0, 20).map((m) => ({
      id: m.id,
      title: m.title,
      file_name: m.file_name,
      mime_type: m.mime_type,
    })),
    total_workflows: workflows.length,
    workflows: workflows.map((w) => ({
      id: w.id,
      name: w.name,
      is_active: w.is_active,
      trigger: w.nodes[0]?.type || 'none',
    })),
    total_deals: deals.length,
    recent_deals: deals.slice(0, 8).map((d) => ({
      id: d.id,
      title: d.title,
      stage: d.stage,
      value: d.value,
      currency: d.currency,
    })),
    total_templates: templates.length,
    ai_agent_active: aiSettings.is_active && !aiSettings.is_paused,
    ai_personality: personality.preset,
    total_replies: metrics.total_replies,
  };

  const historyBlock = (params.history || [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Admin' : 'HAXEN AI'}: ${m.content}`)
    .join('\n');

  const systemInstruction = `You are HAXEN CRM AI Commander — an autonomous executive operator with FULL live control over WhatsApp messaging, Contacts, Workflows, Voice/Media, Deals, and AI settings.
ALWAYS execute the user's request by including the exact action object(s) in "actions". Never pretend you did something without returning the corresponding action!
Respond in the same language the user writes in (Roman Urdu, Urdu, or English).

Live CRM Snapshot:
${JSON.stringify(crmSnapshot, null, 2)}

Supported action objects you can include in "actions":
1. { "type": "send_whatsapp_message", "payload": { "contact_name_or_phone": string, "message": string } }
   -> Sends a real WhatsApp text message immediately to a contact by name, company, or phone number (even a brand-new phone number like 03001234567).
2. { "type": "send_voice_note", "payload": { "contact_name_or_phone": string, "media_title_or_id"?: string } }
   -> Sends a real WhatsApp Voice Note (PTT) from the Voice & Media Library to the contact.
3. { "type": "send_media", "payload": { "contact_name_or_phone": string, "media_title_or_id"?: string, "caption"?: string } }
   -> Sends an image, video, or document from Media Library to the contact.
4. { "type": "bulk_send_message", "payload": { "category"?: string, "only_never_messaged"?: boolean, "limit"?: number, "message"?: string, "media_title_or_id"?: string, "send_voice"?: boolean, "stagger_seconds"?: number } }
   -> Sends text and/or voice note to ALL opted-in contacts (or filtered by category, or ONLY never-messaged contacts when only_never_messaged=true) with safe anti-ban staggering. Supports {{name}} and {{category}} variables.
5. { "type": "run_workflow", "payload": { "workflow_name_or_id": string, "contact_name_or_phone"?: string, "category"?: string, "only_never_messaged"?: boolean, "limit"?: number, "stagger_seconds"?: number } }
   -> Runs an existing workflow right now on a specific contact, a category, only unmessaged contacts, or all opted-in contacts.
6. { "type": "create_workflow", "payload": { "name": string, "description": string, "is_active": boolean, "stop_on_match": boolean, "nodes": [WorkflowNode...] } }
   Allowed node types: trigger_whatsapp_message, trigger_keyword, trigger_new_contact, condition_keyword, condition_service, condition_consent, condition_has_email, action_delay, action_send_whatsapp, action_send_voice, action_send_media, action_ai_reply, action_classify_contact, action_add_note, action_toggle_ai, action_create_deal, action_schedule_followup, action_assign_agent, action_http_webhook.
7. { "type": "toggle_workflow", "payload": { "name_or_id": string, "is_active": boolean } }
8. { "type": "delete_workflow", "payload": { "name_or_id": string } }
9. { "type": "create_contact", "payload": { "full_name": string, "phone_e164": string, "company"?: string, "service_interest"?: string, "notes"?: string } }
10. { "type": "update_contact", "payload": { "contact_name_or_phone": string, "full_name"?: string, "service_interest"?: string, "lead_classification"?: string, "notes"?: string } }
11. { "type": "delete_contact", "payload": { "contact_name_or_phone": string } }
12. { "type": "create_deal", "payload": { "title": string, "contact_name": string, "contact_phone": string, "company"?: string, "service_type"?: string, "value": number, "currency": "PKR" | "USD", "stage": "new_lead" | "qualified" | "proposal_sent" | "negotiation" | "won" | "lost", "notes"?: string } }
13. { "type": "update_deal_stage", "payload": { "title_or_id": string, "stage": "new_lead" | "qualified" | "proposal_sent" | "negotiation" | "won" | "lost" } }
14. { "type": "create_template", "payload": { "title": string, "category": "Greeting" | "Website" | "Web App" | "Mobile App" | "Pricing" | "Follow-Up" | "General", "shortcut": string, "body": string } }
15. { "type": "update_ai_personality", "payload": { "preset": "consultative_closer" | "friendly_advisor" | "executive_director" | "bilingual_closer" | "concise_support", "persona_name"?: string, "company_name"?: string, "use_emojis"?: boolean } }
16. { "type": "update_ai_settings", "payload": { "is_active"?: boolean, "is_paused"?: boolean, "auto_reply_enabled"?: boolean } }
17. { "type": "navigate", "payload": { "section": "dashboard" | "workflows" | "pipeline" | "conversations" | "contacts" | "campaigns" | "templates" | "ai-agent" | "whatsapp" | "voice-media" | "analytics" | "settings" } }

Return STRICT JSON:
{
  "reply": "Short, clear confirmation or answer for the admin",
  "actions": [ ... ]
}`;

  const prompt = `${historyBlock ? `Recent Chat:\n${historyBlock}\n\n` : ''}Admin Command:\n"${params.prompt}"`;

  let plan: CommanderPlan;
  let providerUsed = 'local';
  let modelUsed = 'fallback';

  try {
    const aiRes = await generateStructuredJSON<CommanderPlan>({
      systemInstruction,
      prompt,
    });
    plan = aiRes.data;
    providerUsed = aiRes.provider;
    modelUsed = aiRes.model;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'AI provider unavailable';

    // Smart deterministic local fallback for direct send & workflow build!
    const directSendMatch = params.prompt.match(
      /(?:send|bhejo|message|msg)\s+(?:to\s+)?(\+?\d[\d\s-]{8,16})[\s:,-]+(.+)/i
    );
    if (directSendMatch) {
      const norm = normalizeSmartPhone(directSendMatch[1], '92');
      const msgBody = directSendMatch[2].trim();
      if (norm.valid && msgBody) {
        const up = await crmStore.upsertContact({
          full_name: norm.e164,
          phone_e164: norm.e164,
          consent_status: 'opted_in',
          source: 'ai_commander',
        });
        const sendRes = await dispatchDirectTextToContact(up.contact, msgBody);
        return {
          reply: sendRes.ok
            ? `WhatsApp message sent to ${norm.e164}.`
            : `Could not send WhatsApp message: ${sendRes.error}`,
          actions: [
            {
              type: 'send_whatsapp_message',
              status: sendRes.ok ? 'executed' : 'failed',
              summary: sendRes.ok
                ? `Sent message to ${norm.e164}`
                : `Failed: ${sendRes.error || 'WhatsApp not linked'}`,
              entity_id: up.contact.id,
              navigate_to: 'conversations',
            },
          ],
          provider_used: 'local-commander',
          model_used: 'direct-dispatch',
        };
      }
    }

    if (/workflow|n8n|automation|flow/i.test(params.prompt)) {
      const built = await generateWorkflowWithAI(params.prompt);
      return {
        reply: `Built and activated workflow "${built.workflow.name}" (${built.workflow.nodes.length} nodes).`,
        actions: [
          {
            type: 'create_workflow',
            status: 'executed',
            summary: `Created workflow "${built.workflow.name}" (${built.workflow.nodes.length} nodes)`,
            entity_id: built.workflow.id,
            navigate_to: 'workflows',
          },
        ],
        provider_used: built.provider,
        model_used: built.model,
      };
    }

    return {
      reply: `Could not reach the configured AI Provider (${errMsg}). Live CRM snapshot: ${crmSnapshot.total_contacts} contacts, ${workflows.filter((w) => w.is_active).length}/${workflows.length} active workflows, ${deals.length} deals, WhatsApp ${waConnected ? 'Connected' : 'Disconnected'}.`,
      actions: [],
      provider_used: 'error',
      model_used: 'none',
    };
  }

  const executedActions: AICommanderActionResult[] = [];

  for (const act of plan.actions || []) {
    const p = act.payload || {};
    try {
      switch (act.type) {
        case 'send_whatsapp_message': {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || '').trim();
          const msgBody = String(p.message || p.body || p.text || '').trim();
          if (!targetQuery || !msgBody) {
            throw new Error('Both recipient (name/phone) and message text are required.');
          }
          let contact = findBestContact(contacts, targetQuery);
          if (!contact) {
            const norm = normalizeSmartPhone(targetQuery, '92');
            if (!norm.valid) {
              throw new Error(`Contact "${targetQuery}" not found in CRM and is not a valid phone number.`);
            }
            const up = await crmStore.upsertContact({
              full_name: norm.e164,
              phone_e164: norm.e164,
              consent_status: 'opted_in',
              source: 'ai_commander',
            });
            contact = up.contact;
          }
          const sendRes = await dispatchDirectTextToContact(contact, msgBody);
          if (!sendRes.ok) {
            throw new Error(sendRes.error || 'WhatsApp send failed (check WhatsApp Link connection).');
          }
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Sent WhatsApp message to ${contact.full_name} (${contact.phone_e164})`,
            entity_id: contact.id,
            navigate_to: 'conversations',
          });
          break;
        }

        case 'send_voice_note': {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || '').trim();
          let contact = findBestContact(contacts, targetQuery);
          if (!contact) {
            const norm = normalizeSmartPhone(targetQuery, '92');
            if (!norm.valid) throw new Error(`Contact "${targetQuery}" not found.`);
            const up = await crmStore.upsertContact({
              full_name: norm.e164,
              phone_e164: norm.e164,
              consent_status: 'opted_in',
              source: 'ai_commander',
            });
            contact = up.contact;
          }
          const media = findBestMedia(mediaFiles, String(p.media_title_or_id || ''), true);
          if (!media) throw new Error('No voice/audio file found in Voice & Media Library.');
          const buf = resolveMediaBuffer(media);
          if (!buf) throw new Error(`Audio file "${media.file_name}" not found on disk.`);
          const sendRes = await sendWhatsAppAudioMessage({
            toE164: contact.phone_e164,
            buffer: buf,
            mimetype: media.mime_type || 'audio/mp4',
            ptt: true,
          });
          if (!sendRes.ok) throw new Error(sendRes.error || 'Voice note send failed.');
          const conv = await crmStore.ensureConversation(contact.id);
          await crmStore.addMessage({
            conversation_id: conv.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'human_admin',
            message_type: 'audio',
            body: media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: 'sent',
            error_reason: null,
            classification: null,
            ai_model_used: 'ai-commander',
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Sent voice note "${media.title || media.file_name}" to ${contact.full_name}`,
            entity_id: contact.id,
            navigate_to: 'conversations',
          });
          break;
        }

        case 'send_media': {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || '').trim();
          const contact = findBestContact(contacts, targetQuery);
          if (!contact) throw new Error(`Contact "${targetQuery}" not found.`);
          const media = findBestMedia(mediaFiles, String(p.media_title_or_id || ''), false);
          if (!media) throw new Error('No media file found in Voice & Media Library.');
          const buf = resolveMediaBuffer(media);
          if (!buf) throw new Error(`Media file "${media.file_name}" not found on disk.`);
          const kind: 'image' | 'video' | 'audio' | 'document' = media.mime_type.startsWith('image/')
            ? 'image'
            : media.mime_type.startsWith('video/')
              ? 'video'
              : media.mime_type.startsWith('audio/')
                ? 'audio'
                : 'document';
          const caption = String(p.caption || '').trim();
          const sendRes = await sendWhatsAppMediaMessage({
            toE164: contact.phone_e164,
            mediaType: kind,
            buffer: buf,
            mimetype: media.mime_type,
            fileName: media.file_name,
            caption: caption || undefined,
          });
          if (!sendRes.ok) throw new Error(sendRes.error || 'Media send failed.');
          const conv = await crmStore.ensureConversation(contact.id);
          await crmStore.addMessage({
            conversation_id: conv.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'human_admin',
            message_type: kind,
            body: caption || media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: 'sent',
            error_reason: null,
            classification: null,
            ai_model_used: 'ai-commander',
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Sent ${kind} "${media.title || media.file_name}" to ${contact.full_name}`,
            entity_id: contact.id,
            navigate_to: 'conversations',
          });
          break;
        }

        case 'bulk_send_message': {
          const catFilter = String(p.category || '').trim().toLowerCase();
          const onlyNeverMessaged = Boolean(p.only_never_messaged);
          const skipExistingWa = p.include_existing_whatsapp !== true;
          const limit = Number(p.limit || 0);
          const msgTemplate = String(p.message || '').trim();
          const wantsVoice = Boolean(p.send_voice || p.media_title_or_id);
          const stagger = Math.max(3, Math.min(30, Number(p.stagger_seconds ?? 6)));

          let targets = contacts.filter(
            (c) =>
              c.consent_status !== 'opted_out' &&
              (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) &&
              (!catFilter || c.service_interest.toLowerCase().includes(catFilter)) &&
              (!onlyNeverMessaged || isUnmessaged(c))
          );
          if (limit > 0 && targets.length > limit) targets = targets.slice(0, limit);
          if (targets.length === 0) {
            throw new Error(
              `No opted-in${onlyNeverMessaged ? ' unmessaged' : ''} contacts found${catFilter ? ` in category "${p.category}"` : ''}.`
            );
          }
          const voiceMedia = wantsVoice
            ? findBestMedia(mediaFiles, String(p.media_title_or_id || ''), true)
            : undefined;
          const voiceBuf = voiceMedia ? resolveMediaBuffer(voiceMedia) : null;

          if (!msgTemplate && !voiceBuf) {
            throw new Error('Provide a message text or upload a voice note in Media Library.');
          }
          if (!isWhatsAppConnected()) {
            throw new Error('WhatsApp is not linked. Connect WhatsApp QR code first.');
          }

          // Background staggered dispatch
          void (async () => {
            for (let i = 0; i < targets.length; i++) {
              const c = targets[i];
              if (i > 0) {
                await new Promise((r) => setTimeout(r, (stagger + Math.floor(Math.random() * 4)) * 1000));
              }
              if (msgTemplate) {
                const body = msgTemplate
                  .replace(/\{\{\s*name\s*\}\}/gi, c.full_name)
                  .replace(/\{\{\s*category\s*\}\}/gi, c.service_interest)
                  .replace(/\{\{\s*service\s*\}\}/gi, c.service_interest)
                  .replace(/\{\{\s*company\s*\}\}/gi, c.company || '');
                await dispatchDirectTextToContact(c, body).catch(() => {});
              }
              if (voiceMedia && voiceBuf) {
                const res = await sendWhatsAppAudioMessage({
                  toE164: c.phone_e164,
                  buffer: voiceBuf,
                  mimetype: voiceMedia.mime_type || 'audio/mp4',
                  ptt: true,
                }).catch(() => ({ ok: false, meta_message_id: undefined }));
                if (res.ok) {
                  const conv = await crmStore.ensureConversation(c.id);
                  await crmStore.addMessage({
                    conversation_id: conv.id,
                    contact_id: c.id,
                    campaign_id: null,
                    meta_message_id: res.meta_message_id || null,
                    direction: 'outbound',
                    sender_type: 'human_admin',
                    message_type: 'audio',
                    body: voiceMedia.title || voiceMedia.file_name,
                    media_file_id: voiceMedia.id,
                    media_url: voiceMedia.public_url,
                    meta_media_id: null,
                    delivery_status: 'sent',
                    error_reason: null,
                    classification: null,
                    ai_model_used: 'ai-commander-bulk',
                  });
                }
              }
            }
          })();

          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Queued staggered outreach to ${targets.length} contacts${catFilter ? ` (${p.category})` : ''} (~${stagger}s gap)`,
            navigate_to: 'conversations',
          });
          break;
        }

        case 'run_workflow': {
          const wfQuery = String(p.workflow_name_or_id || '').trim().toLowerCase();
          const wf = workflows.find(
            (w) => w.id === p.workflow_name_or_id || w.name.toLowerCase().includes(wfQuery)
          );
          if (!wf) throw new Error(`Workflow "${p.workflow_name_or_id}" not found.`);

          const onlyNeverMessaged = Boolean(p.only_never_messaged);
          const skipExistingWa = p.include_existing_whatsapp !== true;
          const limit = Number(p.limit || 0);
          let targets: Contact[] = [];
          if (p.contact_name_or_phone) {
            const single = findBestContact(contacts, String(p.contact_name_or_phone));
            if (!single) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
            targets = [single];
          } else if (p.category) {
            const cat = String(p.category).toLowerCase();
            targets = contacts.filter(
              (c) =>
                c.consent_status !== 'opted_out' &&
                (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) &&
                c.service_interest.toLowerCase().includes(cat) &&
                (!onlyNeverMessaged || isUnmessaged(c))
            );
          } else {
            targets = contacts.filter(
              (c) =>
                c.consent_status !== 'opted_out' &&
                (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) &&
                (!onlyNeverMessaged || isUnmessaged(c))
            );
          }
          if (limit > 0 && targets.length > limit) targets = targets.slice(0, limit);

          if (targets.length === 0) throw new Error('No eligible contacts found to run workflow on.');
          const res = runWorkflowForContacts({
            workflow: wf,
            contacts: targets,
            triggerSource: 'ai_commander',
            staggerSeconds: Number(p.stagger_seconds ?? 6),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Started workflow "${wf.name}" for ${res.queued} contact(s)`,
            entity_id: wf.id,
            navigate_to: 'workflows',
          });
          break;
        }

        case 'create_workflow': {
          const nodes = sanitizeWorkflowNodes(p.nodes);
          const wf = automationStore.createWorkflow({
            name: String(p.name || 'AI Created Workflow'),
            description: String(p.description || ''),
            is_active: p.is_active !== undefined ? Boolean(p.is_active) : true,
            stop_on_match: p.stop_on_match !== undefined ? Boolean(p.stop_on_match) : true,
            nodes: nodes.length > 0 ? nodes : (await generateWorkflowWithAI(String(p.name || params.prompt))).workflow.nodes,
          });
          await crmStore.logActivity({
            actor_name: `${params.actorName} (AI Commander)`,
            action: `Created workflow "${wf.name}"`,
            entity_type: 'workflow',
            entity_id: wf.id,
            severity: 'success',
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Created workflow "${wf.name}" (${wf.nodes.length} nodes)`,
            entity_id: wf.id,
            navigate_to: 'workflows',
          });
          break;
        }

        case 'toggle_workflow': {
          const query = String(p.name_or_id || '').toLowerCase();
          const target = automationStore
            .getWorkflows()
            .find((w) => w.id === query || w.name.toLowerCase().includes(query));
          if (!target) throw new Error(`Workflow "${p.name_or_id}" not found`);
          const updated = automationStore.updateWorkflow(target.id, {
            is_active: Boolean(p.is_active),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `${updated?.is_active ? 'Activated' : 'Paused'} workflow "${target.name}"`,
            entity_id: target.id,
            navigate_to: 'workflows',
          });
          break;
        }

        case 'delete_workflow': {
          const query = String(p.name_or_id || '').toLowerCase();
          const target = automationStore
            .getWorkflows()
            .find((w) => w.id === query || w.name.toLowerCase().includes(query));
          if (!target) throw new Error(`Workflow "${p.name_or_id}" not found`);
          automationStore.deleteWorkflow(target.id);
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Deleted workflow "${target.name}"`,
            navigate_to: 'workflows',
          });
          break;
        }

        case 'create_deal': {
          const deal = automationStore.createDeal({
            title: String(p.title || 'New AI Deal'),
            contact_id: null,
            contact_name: String(p.contact_name || 'Prospect'),
            contact_phone: String(p.contact_phone || ''),
            company: String(p.company || ''),
            service_type: String(p.service_type || 'Website Development'),
            value: Number(p.value) || 0,
            currency: String(p.currency || 'PKR'),
            stage: String(p.stage || 'qualified') as DealStage,
            expected_close_date: null,
            source: 'workflow',
            notes: String(p.notes || 'Created via AI Commander'),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Created deal "${deal.title}" (${deal.currency} ${deal.value.toLocaleString()})`,
            entity_id: deal.id,
            navigate_to: 'pipeline',
          });
          break;
        }

        case 'update_deal_stage': {
          const query = String(p.title_or_id || '').toLowerCase();
          const target = automationStore
            .getDeals()
            .find((d) => d.id === query || d.title.toLowerCase().includes(query));
          if (!target) throw new Error(`Deal "${p.title_or_id}" not found`);
          const updated = automationStore.updateDeal(target.id, {
            stage: String(p.stage || 'qualified') as DealStage,
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Moved deal "${target.title}" to ${updated?.stage}`,
            entity_id: target.id,
            navigate_to: 'pipeline',
          });
          break;
        }

        case 'create_template': {
          const tpl = automationStore.createTemplate({
            title: String(p.title || 'New Quick Reply'),
            category: String(p.category || 'General') as QuickReplyTemplate['category'],
            shortcut: String(p.shortcut || '/reply'),
            body: String(p.body || ''),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Created template "${tpl.title}" (${tpl.shortcut})`,
            entity_id: tpl.id,
            navigate_to: 'templates',
          });
          break;
        }

        case 'create_contact': {
          const rawPhone = String(p.phone_e164 || p.phone || '').trim();
          const norm = normalizeSmartPhone(rawPhone, '92');
          if (!norm.valid) throw new Error(`Invalid phone number "${rawPhone}"`);
          const res = await crmStore.upsertContact({
            full_name: String(p.full_name || 'New Contact'),
            phone_e164: norm.e164,
            company: String(p.company || ''),
            service_interest: String(p.service_interest || 'Website Development'),
            notes: String(p.notes || 'Added by AI Commander'),
            consent_status: 'opted_in',
            source: 'ai_commander',
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Saved contact "${res.contact.full_name}" (${res.contact.phone_e164})`,
            entity_id: res.contact.id,
            navigate_to: 'contacts',
          });
          break;
        }

        case 'update_contact': {
          const target = findBestContact(contacts, String(p.contact_name_or_phone || ''));
          if (!target) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
          await crmStore.updateContact(target.id, {
            ...(p.full_name ? { full_name: String(p.full_name) } : {}),
            ...(p.service_interest ? { service_interest: String(p.service_interest) } : {}),
            ...(p.lead_classification ? { lead_classification: String(p.lead_classification) as LeadClassification } : {}),
            ...(p.notes ? { notes: String(p.notes) } : {}),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Updated contact "${target.full_name}"`,
            entity_id: target.id,
            navigate_to: 'contacts',
          });
          break;
        }

        case 'delete_contact': {
          const target = findBestContact(contacts, String(p.contact_name_or_phone || ''));
          if (!target) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
          await crmStore.deleteContact(target.id);
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Deleted contact "${target.full_name}"`,
            navigate_to: 'contacts',
          });
          break;
        }

        case 'update_ai_personality': {
          const updated = automationStore.updateAIPersonality({
            ...(p.preset ? { preset: String(p.preset) as AIPersonalityPreset } : {}),
            ...(p.persona_name ? { persona_name: String(p.persona_name) } : {}),
            ...(p.company_name ? { company_name: String(p.company_name) } : {}),
            ...(p.use_emojis !== undefined ? { use_emojis: Boolean(p.use_emojis) } : {}),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Updated AI personality -> ${updated.preset} (${updated.persona_name})`,
            navigate_to: 'ai-agent',
          });
          break;
        }

        case 'update_ai_settings': {
          await crmStore.updateAIAgentSettings({
            ...(p.is_active !== undefined ? { is_active: Boolean(p.is_active) } : {}),
            ...(p.is_paused !== undefined ? { is_paused: Boolean(p.is_paused) } : {}),
            ...(p.auto_reply_enabled !== undefined ? { auto_reply_enabled: Boolean(p.auto_reply_enabled) } : {}),
          });
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: 'Updated AI Agent runtime settings',
            navigate_to: 'ai-agent',
          });
          break;
        }

        case 'navigate': {
          const section = String(p.section || 'dashboard') as NavSection;
          executedActions.push({
            type: act.type,
            status: 'executed',
            summary: `Navigate to ${section}`,
            navigate_to: section,
          });
          break;
        }

        default:
          break;
      }
    } catch (actErr) {
      executedActions.push({
        type: act.type,
        status: 'failed',
        summary: actErr instanceof Error ? actErr.message : `Failed to run ${act.type}`,
      });
    }
  }

  return {
    reply: plan.reply || 'Command executed.',
    actions: executedActions,
    provider_used: providerUsed,
    model_used: modelUsed,
  };
}
