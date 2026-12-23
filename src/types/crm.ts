export const LEAD_CLASSIFICATIONS = [
  'Interested',
  'Not Interested',
  'Wants Website',
  'Wants Mobile App',
  'Wants Software',
  'Wants Pricing',
  'Wants More Information',
  'Meeting Requested',
  'No Response',
  'Opted Out',
  'Needs Human Support',
] as const;

export type LeadClassification = (typeof LEAD_CLASSIFICATIONS)[number];

export type ConsentStatus = 'opted_in' | 'pending' | 'opted_out';
export type LeadStatus = 'new' | 'contacted' | 'engaged' | 'qualified' | 'converted' | 'closed' | 'opted_out';
export type FollowUpStatus = 'none' | 'scheduled' | 'in_progress' | 'completed' | 'stopped';
export type DeliveryStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';

export type NavSection =
  | 'dashboard'
  | 'workflows'
  | 'pipeline'
  | 'conversations'
  | 'contacts'
  | 'campaigns'
  | 'templates'
  | 'ai-agent'
  | 'whatsapp'
  | 'voice-media'
  | 'tasks'
  | 'analytics'
  | 'settings';

export interface StaffProfile {
  id: string;
  email: string;
  full_name: string;
  role: 'admin' | 'supervisor' | 'agent';
  avatar_url?: string;
  is_active: boolean;
  created_at: string;
}

export interface WhatsAppSettingsPublic {
  id: string;
  has_access_token: boolean;
  token_last4: string;
  phone_number_id: string;
  waba_id: string;
  app_id: string;
  has_app_secret: boolean;
  app_secret_last4: string;
  webhook_verify_token: string;
  webhook_callback_url: string;
  connected_phone_number: string | null;
  verified_name: string | null;
  connection_status: 'connected' | 'disconnected' | 'error' | 'verifying';
  last_verified_at: string | null;
  last_error: string | null;
  updated_at: string;
}

export interface Contact {
  id: string;
  full_name: string;
  phone_e164: string;
  email: string;
  company: string;
  service_interest: string;
  consent_status: ConsentStatus;
  lead_classification: LeadClassification;
  lead_status: LeadStatus;
  follow_up_status: FollowUpStatus;
  follow_up_attempts: number;
  last_message_text: string | null;
  last_message_at: string | null;
  last_reply_text: string | null;
  last_reply_at: string | null;
  last_customer_inbound_at: string | null;
  assigned_agent_id: string | null;
  ai_paused: boolean;
  notes: string;
  source: string;
  campaign_name?: string | null;
  avatar_url?: string | null;
  whatsapp_about?: string | null;
  whatsapp_name?: string | null;
  presence_status?: 'available' | 'composing' | 'recording' | 'unavailable' | null;
  last_seen_at?: string | null;
  outbound_message_count?: number;
  inbound_message_count?: number;
  total_message_count?: number;
  never_messaged?: boolean;
  in_wa_account?: boolean;
  wa_has_chat?: boolean;
  wa_has_messages?: boolean;
  wa_saved_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface MediaFile {
  id: string;
  title: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  duration_seconds: number | null;
  storage_path: string;
  public_url: string;
  meta_media_id: string | null;
  meta_uploaded_at: string | null;
  is_original_admin_voice: boolean;
  created_at: string;
}

export interface CampaignContactItem {
  id: string;
  campaign_id: string;
  contact_id: string;
  contact_name: string;
  contact_phone: string;
  generated_message: string;
  send_status: 'pending' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped_no_consent';
  meta_message_id: string | null;
  error_message: string | null;
  sent_at: string | null;
}

export interface Campaign {
  id: string;
  name: string;
  description: string;
  objective: string;
  natural_language_prompt: string;
  target_audience: string;
  message_type: 'text' | 'voice' | 'template';
  custom_message_template: string;
  media_file_id: string | null;
  template_name: string;
  template_language: string;
  ai_instructions: string;
  max_contacts: number;
  daily_limit: number;
  follow_up_enabled: boolean;
  follow_up_interval_hours: number;
  max_follow_ups: number;
  scheduled_at: string | null;
  approval_status: 'draft' | 'pending_approval' | 'approved' | 'rejected';
  approved_at: string | null;
  execution_status: 'idle' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled';
  contacts_count: number;
  sent_count: number;
  delivered_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
}

export interface Conversation {
  id: string;
  contact_id: string;
  status: 'open' | 'pending_human' | 'resolved' | 'closed';
  ai_enabled: boolean;
  assigned_agent_id: string | null;
  unread_count: number;
  last_message_preview: string | null;
  last_message_at: string | null;
  window_expires_at: string | null;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  contact_id: string;
  campaign_id: string | null;
  meta_message_id: string | null;
  direction: 'inbound' | 'outbound';
  sender_type: 'customer' | 'ai_agent' | 'human_admin' | 'system_followup';
  message_type: 'text' | 'audio' | 'template' | 'image' | 'video' | 'document';
  body: string;
  media_file_id: string | null;
  media_url: string | null;
  meta_media_id: string | null;
  delivery_status: DeliveryStatus;
  error_reason: string | null;
  classification: LeadClassification | null;
  ai_model_used: string | null;
  created_at: string;
}

export interface AIAgentSettings {
  is_active: boolean;
  is_paused: boolean;
  auto_reply_enabled: boolean;
  model_name: string;
  response_language: string;
  target_services: string[];
  custom_instructions: string;
  pricing_guidelines: string;
  daily_message_limit: number;
  rate_limit_per_minute: number;
  follow_up_enabled: boolean;
  follow_up_interval_hours: number;
  max_follow_up_attempts: number;
  escalate_complex_queries: boolean;
  updated_at: string;
}

export type AIPersonalityPreset =
  | 'consultative_closer'
  | 'friendly_advisor'
  | 'executive_director'
  | 'bilingual_closer'
  | 'concise_support';

export interface AIPersonalityConfig {
  preset: AIPersonalityPreset;
  persona_name: string;
  company_name: string;
  response_length: 'concise' | 'balanced' | 'detailed';
  use_emojis: boolean;
  auto_create_deal_on_interest: boolean;
  ask_qualifying_questions: boolean;
  greeting_style: string;
  updated_at: string;
}

export type AIProviderType = 'gemini' | 'openrouter' | 'openai' | 'groq' | 'together' | 'custom';

export interface AIProviderEntry {
  id: string;
  provider: AIProviderType;
  provider_label: string;
  base_url: string;
  api_key: string;
  models: string[];
  enabled: boolean;
  temperature: number;
  custom_headers?: Record<string, string>;
}

export interface AIProviderEntryPublic {
  id: string;
  provider: AIProviderType;
  provider_label: string;
  base_url: string;
  has_api_key: boolean;
  api_key_last4: string;
  models: string[];
  enabled: boolean;
  temperature: number;
  custom_headers?: Record<string, string>;
}

export interface AIProviderConfig {
  provider: AIProviderType;
  provider_label: string;
  base_url: string;
  api_key: string;
  model: string;
  temperature: number;
  custom_headers?: Record<string, string>;
  providers?: AIProviderEntry[];
  updated_at: string;
}

export interface AIProviderConfigPublic {
  provider: AIProviderType;
  provider_label: string;
  base_url: string;
  has_api_key: boolean;
  api_key_last4: string;
  model: string;
  temperature: number;
  custom_headers?: Record<string, string>;
  providers: AIProviderEntryPublic[];
  updated_at: string;
}

export interface AICommanderActionResult {
  type: string;
  status: 'executed' | 'failed';
  summary: string;
  entity_id?: string;
  navigate_to?: NavSection;
}

export interface AICommanderResponse {
  reply: string;
  actions: AICommanderActionResult[];
  provider_used: string;
  model_used: string;
}

export interface AIInstructionTask {
  id: string;
  task_name: string;
  task_description: string;
  objective: string;
  target_audience: string;
  message_type: 'text' | 'voice';
  custom_message: string;
  media_file_id: string | null;
  contact_ids: string[];
  max_contacts: number;
  follow_up_interval_hours: number;
  max_follow_ups: number;
  scheduled_at: string | null;
  instructions_text: string;
  status: 'draft' | 'pending_approval' | 'approved' | 'executing' | 'completed' | 'paused';
  campaign_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface FollowUpJob {
  id: string;
  contact_id: string;
  contact_name: string;
  contact_phone: string;
  campaign_id: string | null;
  attempt_number: number;
  max_attempts: number;
  scheduled_for: string;
  message_preview: string;
  status: 'scheduled' | 'sent' | 'cancelled' | 'failed' | 'skipped_opted_out' | 'skipped_window_closed';
  requires_template: boolean;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface ActivityLog {
  id: string;
  actor_name: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  severity: 'info' | 'success' | 'warning' | 'error';
  details: Record<string, unknown>;
  created_at: string;
}

export interface DashboardMetrics {
  total_contacts: number;
  total_messages_sent: number;
  successfully_delivered: number;
  failed_messages: number;
  total_replies: number;
  interested_customers: number;
  not_interested_customers: number;
  website_leads: number;
  app_development_leads: number;
  software_development_leads: number;
  no_response: number;
  opted_out_contacts: number;
  classification_breakdown: Array<{ category: LeadClassification; count: number }>;
  daily_series: Array<{ date: string; sent: number; delivered: number; replies: number }>;
}

export interface ImportPreviewRow {
  row_index: number;
  full_name: string;
  phone_raw: string;
  phone_e164: string;
  email: string;
  company: string;
  service_interest: string;
  consent_status: ConsentStatus;
  notes: string;
  is_valid_e164: boolean;
  is_duplicate: boolean;
  duplicate_source?: 'existing_crm' | 'in_file' | null;
  approved: boolean;
  error: string | null;
  confidence?: number;
  extraction_source?: 'ai' | 'heuristic' | 'structured';
  in_wa_account?: boolean;
  wa_has_chat?: boolean;
  wa_has_messages?: boolean;
  wa_saved_name?: string | null;
  registered_on_wa?: boolean | null;
}

export interface SmartImportMeta {
  engine: 'ai' | 'hybrid' | 'heuristic' | 'structured';
  provider_used?: string | null;
  model_used?: string | null;
  ai_fallback_reason?: string | null;
  detected_categories: string[];
  default_country_code: string;
  chunks_processed?: number;
}

// ============================================================================
// HAXEN CRM — n8n-Style Workflow Automation, Sales Pipeline & Templates
// ============================================================================

export type WorkflowNodeCategory = 'trigger' | 'condition' | 'action';

export type WorkflowNodeType =
  | 'trigger_whatsapp_message'
  | 'trigger_keyword'
  | 'trigger_new_contact'
  | 'condition_keyword'
  | 'condition_service'
  | 'condition_consent'
  | 'condition_has_email'
  | 'action_delay'
  | 'action_send_whatsapp'
  | 'action_send_voice'
  | 'action_send_media'
  | 'action_ai_reply'
  | 'action_classify_contact'
  | 'action_add_note'
  | 'action_toggle_ai'
  | 'action_create_deal'
  | 'action_schedule_followup'
  | 'action_assign_agent'
  | 'action_http_webhook';

export interface WorkflowNodeConfig {
  // Triggers & Conditions
  keywords?: string[];
  match_mode?: 'any' | 'all' | 'exact' | 'regex';
  service_match?: string;
  required_consent?: ConsentStatus;
  category_filter?: string;
  source_filter?: 'any' | 'import' | 'manual' | 'whatsapp';
  require_field?: 'email' | 'company' | 'either';

  // Smart Delay / Anti-Ban Wait
  delay_seconds?: number;
  random_jitter?: boolean;

  // Send WhatsApp Text
  message_template?: string;

  // Send Voice Note / Media
  media_file_id?: string;
  media_caption?: string;
  as_voice_note?: boolean;

  // AI Reply / Personalized Outreach
  ai_prompt?: string;
  fallback_message?: string;

  // Classify Contact
  lead_classification?: LeadClassification;
  service_interest?: string;
  lead_status?: LeadStatus;

  // Add Note / Toggle Chat AI
  note_text?: string;
  ai_enabled?: boolean;

  // Create Deal
  deal_title_template?: string;
  deal_value?: number;
  deal_currency?: string;
  deal_stage?: DealStage;

  // Schedule Follow-Up
  delay_hours?: number;
  followup_message?: string;

  // Assign Agent
  agent_id?: string;

  // HTTP Webhook
  webhook_url?: string;
  webhook_method?: 'POST' | 'PUT';
}

export interface WorkflowNode {
  id: string;
  category: WorkflowNodeCategory;
  type: WorkflowNodeType;
  label: string;
  description?: string;
  position?: { x: number; y: number };
  config: WorkflowNodeConfig;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  is_active: boolean;
  stop_on_match: boolean;
  nodes: WorkflowNode[];
  executions_count: number;
  last_executed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowNodeExecutionLog {
  node_id: string;
  node_label: string;
  node_type: WorkflowNodeType;
  status: 'passed' | 'skipped' | 'failed';
  detail: string;
  duration_ms: number;
}

export interface WorkflowRun {
  id: string;
  workflow_id: string;
  workflow_name: string;
  trigger_source:
    | 'whatsapp_inbound'
    | 'test_simulator'
    | 'manual'
    | 'contact_added'
    | 'contact_import'
    | 'bulk_run'
    | 'ai_commander';
  contact_name: string;
  contact_phone: string;
  input_message: string;
  status: 'completed' | 'stopped_condition' | 'failed';
  replied_text: string | null;
  steps: WorkflowNodeExecutionLog[];
  started_at: string;
  duration_ms: number;
}

export const DEAL_STAGES = [
  { id: 'new_lead', label: 'New Lead', probability: 15 },
  { id: 'qualified', label: 'Qualified', probability: 35 },
  { id: 'proposal_sent', label: 'Proposal Sent', probability: 60 },
  { id: 'negotiation', label: 'Negotiation', probability: 80 },
  { id: 'won', label: 'Won', probability: 100 },
  { id: 'lost', label: 'Lost', probability: 0 },
] as const;

export type DealStage = (typeof DEAL_STAGES)[number]['id'];

export interface Deal {
  id: string;
  title: string;
  contact_id: string | null;
  contact_name: string;
  contact_phone: string;
  company: string;
  service_type: string;
  value: number;
  currency: string;
  stage: DealStage;
  probability: number;
  expected_close_date: string | null;
  source: 'manual' | 'workflow' | 'whatsapp';
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface QuickReplyTemplate {
  id: string;
  title: string;
  category: 'Greeting' | 'Website' | 'Web App' | 'Mobile App' | 'Pricing' | 'Follow-Up' | 'General';
  body: string;
  shortcut: string;
  usage_count: number;
  created_at: string;
  updated_at: string;
}
