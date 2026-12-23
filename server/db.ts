import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  AIAgentSettings,
  AIInstructionTask,
  ActivityLog,
  Campaign,
  CampaignContactItem,
  ConsentStatus,
  Contact,
  Conversation,
  DashboardMetrics,
  FollowUpJob,
  LeadClassification,
  MediaFile,
  Message,
  StaffProfile,
  WhatsAppSettingsPublic,
} from '../src/types/crm.ts';
import { LEAD_CLASSIFICATIONS } from '../src/types/crm.ts';
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from './crypto.ts';

export const UPLOADS_DIR = path.resolve(process.cwd(), '.data', 'uploads');
const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'crm-store.json');
const WA_PROFILES_PATH = path.join(DATA_DIR, 'wa-profiles.json');

interface WhatsAppProfileMeta {
  avatar_url?: string | null;
  whatsapp_about?: string | null;
  whatsapp_name?: string | null;
  last_fetched_at?: string | null;
}

interface PresenceEntry {
  status: 'available' | 'composing' | 'recording' | 'unavailable';
  last_seen_at: string | null;
  updated_at: number;
}

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export function getSupabaseUrl(): string {
  return (
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ''
  ).trim();
}

export function getSupabasePublishableKey(): string {
  return (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    getSupabaseUrl() &&
      (getSupabasePublishableKey() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  );
}

export function isSupabaseAdminConfigured(): boolean {
  return Boolean(getSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

let supabaseAdminClient: SupabaseClient | null = null;
export function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseAdminConfigured()) return null;
  if (!supabaseAdminClient) {
    supabaseAdminClient = createClient(
      getSupabaseUrl(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return supabaseAdminClient;
}

export function getSupabaseAuthClient(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const key = getSupabasePublishableKey() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function checkSupabaseConnection(): Promise<{
  supabase_url: string;
  url_configured: boolean;
  publishable_key_configured: boolean;
  service_role_configured: boolean;
  supabase_connected: boolean;
  schema_ready: boolean;
  status_message: string;
}> {
  const url = getSupabaseUrl();
  const pubKey = getSupabasePublishableKey();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!url || (!pubKey && !serviceKey)) {
    return {
      supabase_url: '',
      url_configured: Boolean(url),
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: 'Supabase URL and key are not configured.',
    };
  }

  try {
    const client = createClient(url, serviceKey || pubKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await client.from('contacts').select('id').limit(1);
    if (!error) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: true,
        status_message: serviceKey
          ? 'Connected to Supabase PostgreSQL, Auth, and Storage.'
          : 'Reachable via publishable key. Add SUPABASE_SERVICE_ROLE_KEY in Secrets for full backend sync.',
      };
    }
    const missingTable =
      error.code === '42P01' ||
      error.message.includes('schema cache') ||
      error.message.includes('does not exist');
    if (missingTable) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: false,
        status_message:
          'Supabase project reached, but CRM tables are missing. Run 001_initial_schema.sql in Supabase SQL Editor.',
      };
    }
    if (
      error.code === '42501' ||
      error.message.toLowerCase().includes('permission') ||
      error.message.toLowerCase().includes('rls')
    ) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: true,
        status_message:
          'Supabase schema ready (RLS active). Add SUPABASE_SERVICE_ROLE_KEY in Secrets for server-side writes.',
      };
    }
    return {
      supabase_url: url,
      url_configured: true,
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: error.message,
    };
  } catch (err) {
    return {
      supabase_url: url,
      url_configured: true,
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: err instanceof Error ? err.message : 'Unable to reach Supabase.',
    };
  }
}

// ============================================================================
// DEFAULT SETTINGS TEMPLATES
// ============================================================================

function nowIso(): string {
  return new Date().toISOString();
}

function defaultAIAgentSettings(): AIAgentSettings {
  return {
    is_active: true,
    is_paused: false,
    auto_reply_enabled: true,
    model_name: 'gemini-4-hydrogen',
    response_language: 'English',
    target_services: [
      'Website Development',
      'Mobile App Development',
      'Custom Software Development',
      'Web Applications',
      'Business Automation',
    ],
    custom_instructions:
      'Greet customers warmly, qualify whether they need a website, mobile application, custom software, web application, or business automation, ask concise clarifying questions about timeline and goals, and escalate complex enterprise scoping to a human specialist.',
    pricing_guidelines:
      'Share only verified pricing ranges provided by the administrator. If a client requests a custom quote, ask for their core feature requirements and offer to book a scoping call with our engineering team.',
    daily_message_limit: 250,
    rate_limit_per_minute: 20,
    follow_up_enabled: true,
    follow_up_interval_hours: 24,
    max_follow_up_attempts: 3,
    escalate_complex_queries: true,
    updated_at: nowIso(),
  };
}

interface InternalWhatsAppSettings {
  id: string;
  encrypted_access_token: string;
  token_last4: string;
  phone_number_id: string;
  waba_id: string;
  app_id: string;
  encrypted_app_secret: string;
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

function defaultWhatsAppSettings(): InternalWhatsAppSettings {
  const defaultVerifyToken =
    process.env.META_WEBHOOK_VERIFY_TOKEN || crypto.randomBytes(16).toString('hex');
  const envAccessToken = process.env.META_ACCESS_TOKEN || '';
  const envAppSecret = process.env.META_APP_SECRET || '';
  const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');

  return {
    id: crypto.randomUUID(),
    encrypted_access_token: envAccessToken ? encryptSecret(envAccessToken) : '',
    token_last4: envAccessToken ? envAccessToken.slice(-4) : '',
    phone_number_id: process.env.META_PHONE_NUMBER_ID || '',
    waba_id: process.env.META_WABA_ID || '',
    app_id: process.env.META_APP_ID || '',
    encrypted_app_secret: envAppSecret ? encryptSecret(envAppSecret) : '',
    app_secret_last4: envAppSecret ? envAppSecret.slice(-4) : '',
    webhook_verify_token: defaultVerifyToken,
    webhook_callback_url: appUrl ? `${appUrl}/api/webhooks/whatsapp` : '/api/webhooks/whatsapp',
    connected_phone_number: null,
    verified_name: null,
    connection_status: 'disconnected',
    last_verified_at: null,
    last_error: null,
    updated_at: nowIso(),
  };
}

// ============================================================================
// LOCAL FALLBACK STATE (ONLY WHEN SUPABASE_SERVICE_ROLE_KEY IS UNSET)
// ============================================================================

interface LocalStoreState {
  admin_credential: {
    email: string;
    full_name: string;
    password_hash: string;
    role: 'admin';
    created_at: string;
  } | null;
  profiles: StaffProfile[];
  whatsapp_settings: InternalWhatsAppSettings;
  ai_agent_settings: AIAgentSettings;
  contacts: Contact[];
  campaigns: Campaign[];
  campaign_contacts: CampaignContactItem[];
  conversations: Conversation[];
  messages: Message[];
  media_files: MediaFile[];
  ai_instructions: AIInstructionTask[];
  follow_ups: FollowUpJob[];
  activity_logs: ActivityLog[];
  webhook_event_keys: string[];
}

function createInitialLocalState(): LocalStoreState {
  return {
    admin_credential: null,
    profiles: [
      {
        id: 'agent-director-1',
        email: 'operations@relaypulse.io',
        full_name: 'Elena Vance',
        role: 'admin',
        avatar_url: '/src/assets/images/avatar_admin_director_1797607383669.jpg',
        is_active: true,
        created_at: nowIso(),
      },
      {
        id: 'agent-specialist-2',
        email: 'solutions@relaypulse.io',
        full_name: 'Clara Sterling',
        role: 'agent',
        avatar_url: '/src/assets/images/avatar_support_specialist_1797607383150.jpg',
        is_active: true,
        created_at: nowIso(),
      },
    ],
    whatsapp_settings: defaultWhatsAppSettings(),
    ai_agent_settings: defaultAIAgentSettings(),
    contacts: [],
    campaigns: [],
    campaign_contacts: [],
    conversations: [],
    messages: [],
    media_files: [],
    ai_instructions: [],
    follow_ups: [],
    activity_logs: [],
    webhook_event_keys: [],
  };
}

class CRMRepository {
  private localState: LocalStoreState;
  private taskContactIdsCache = new Map<string, string[]>();
  private readCache = new Map<string, { value: unknown; expiresAt: number }>();
  private waProfiles: Record<string, WhatsAppProfileMeta> = {};
  private presenceMap = new Map<string, PresenceEntry>();

  constructor() {
    ensureDirs();
    if (fs.existsSync(STORE_PATH)) {
      try {
        this.localState = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as LocalStoreState;
      } catch {
        this.localState = createInitialLocalState();
      }
    } else {
      this.localState = createInitialLocalState();
    }
    if (fs.existsSync(WA_PROFILES_PATH)) {
      try {
        this.waProfiles = JSON.parse(fs.readFileSync(WA_PROFILES_PATH, 'utf8')) as Record<string, WhatsAppProfileMeta>;
      } catch {
        this.waProfiles = {};
      }
    }
  }

  private normalizePhoneKey(phone: string): string {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits ? `+${digits}` : phone;
  }

  private saveWaProfiles() {
    try {
      ensureDirs();
      const tmp = `${WA_PROFILES_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.waProfiles, null, 2), 'utf8');
      fs.renameSync(tmp, WA_PROFILES_PATH);
    } catch {
      // Non-fatal sidecar save error
    }
  }

  getContactWhatsAppProfile(phoneE164: string): WhatsAppProfileMeta | undefined {
    return this.waProfiles[this.normalizePhoneKey(phoneE164)];
  }

  async setContactWhatsAppProfile(
    phoneE164: string,
    patch: Partial<WhatsAppProfileMeta>
  ): Promise<void> {
    const key = this.normalizePhoneKey(phoneE164);
    const current = this.waProfiles[key] || {};
    const next: WhatsAppProfileMeta = {
      ...current,
      ...(patch.avatar_url !== undefined ? { avatar_url: patch.avatar_url } : {}),
      ...(patch.whatsapp_about !== undefined ? { whatsapp_about: patch.whatsapp_about } : {}),
      ...(patch.whatsapp_name !== undefined ? { whatsapp_name: patch.whatsapp_name } : {}),
      last_fetched_at: patch.last_fetched_at ?? nowIso(),
    };
    this.waProfiles[key] = next;
    this.saveWaProfiles();
    this.invalidateCache('conversations');

    // If contact currently only has a raw phone number as full_name, upgrade it to their real WhatsApp name
    const cleanName = patch.whatsapp_name?.trim();
    if (cleanName && !/^[+\d\s()-]+$/.test(cleanName)) {
      try {
        const sb = this.sb;
        if (sb) {
          const { data: existing } = await sb
            .from('contacts')
            .select('id,full_name')
            .eq('phone_e164', key)
            .maybeSingle();
          if (existing && (!existing.full_name || /^[+\d\s()-]+$/.test(existing.full_name))) {
            await sb.from('contacts').update({ full_name: cleanName }).eq('id', existing.id);
          }
        } else {
          const c = this.localState.contacts.find((x) => this.normalizePhoneKey(x.phone_e164) === key);
          if (c && (!c.full_name || /^[+\d\s()-]+$/.test(c.full_name))) {
            c.full_name = cleanName;
            this.saveLocal();
          }
        }
      } catch {
        // Non-fatal name sync
      }
    }
  }

  setContactPresence(
    phoneE164: string,
    status: 'available' | 'composing' | 'recording' | 'unavailable',
    lastSeenAt?: string | null
  ) {
    const key = this.normalizePhoneKey(phoneE164);
    const prev = this.presenceMap.get(key);
    this.presenceMap.set(key, {
      status,
      last_seen_at: lastSeenAt ?? prev?.last_seen_at ?? (status === 'unavailable' ? nowIso() : null),
      updated_at: Date.now(),
    });
    this.invalidateCache('conversations');
  }

  private enrichContact(contact: Contact): Contact {
    const key = this.normalizePhoneKey(contact.phone_e164);
    const meta = this.waProfiles[key];
    const pres = this.presenceMap.get(key);
    // Expire composing/recording indicators after 25s if no pause event arrived
    let liveStatus = pres?.status ?? null;
    if (pres && (pres.status === 'composing' || pres.status === 'recording') && Date.now() - pres.updated_at > 25_000) {
      liveStatus = 'available';
    }
    const resolvedName =
      contact.full_name && !/^[+\d\s()-]+$/.test(contact.full_name)
        ? contact.full_name
        : meta?.whatsapp_name || contact.full_name || contact.phone_e164;
    return {
      ...contact,
      full_name: resolvedName,
      email: contact.email || '',
      company: contact.company || '',
      notes: contact.notes || '',
      avatar_url: meta?.avatar_url ?? contact.avatar_url ?? null,
      whatsapp_about: meta?.whatsapp_about ?? contact.whatsapp_about ?? null,
      whatsapp_name: meta?.whatsapp_name ?? contact.whatsapp_name ?? null,
      presence_status: liveStatus,
      last_seen_at: pres?.last_seen_at ?? contact.last_seen_at ?? null,
    };
  }

  private getCached<T>(key: string): T | undefined {
    const hit = this.readCache.get(key);
    if (!hit) return undefined;
    if (Date.now() > hit.expiresAt) {
      this.readCache.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  private setCached<T>(key: string, value: T, ttlMs: number): T {
    this.readCache.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }

  private invalidateCache(...prefixes: string[]) {
    for (const key of this.readCache.keys()) {
      if (prefixes.some((p) => key === p || key.startsWith(p))) {
        this.readCache.delete(key);
      }
    }
  }

  private saveLocal() {
    ensureDirs();
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.localState, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  }

  private get sb(): SupabaseClient | null {
    return getSupabaseAdmin();
  }

  // --- Auth & Profiles ---
  async getAuthStatus(): Promise<{
    configured: boolean;
    usesEnvPasscode: boolean;
    authProvider: 'supabase' | 'local';
    supabaseConnected: boolean;
    serviceRoleConfigured: boolean;
    adminEmail: string | null;
  }> {
    const hasEnv = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const sb = this.sb;
    const supaConfigured = isSupabaseConfigured();
    if (sb) {
      try {
        const { data: profiles } = await sb
          .from('profiles')
          .select('email,role')
          .eq('role', 'admin')
          .limit(1);
        if (profiles && profiles.length > 0) {
          return {
            configured: true,
            usesEnvPasscode: hasEnv,
            authProvider: 'supabase',
            supabaseConnected: true,
            serviceRoleConfigured: true,
            adminEmail: profiles[0].email,
          };
        }
        const { data: usersData } = await sb.auth.admin.listUsers({ page: 1, perPage: 1 });
        if (usersData?.users && usersData.users.length > 0) {
          return {
            configured: true,
            usesEnvPasscode: hasEnv,
            authProvider: 'supabase',
            supabaseConnected: true,
            serviceRoleConfigured: true,
            adminEmail: usersData.users[0].email || null,
          };
        }
        return {
          configured: hasEnv,
          usesEnvPasscode: hasEnv,
          authProvider: 'supabase',
          supabaseConnected: true,
          serviceRoleConfigured: true,
          adminEmail: null,
        };
      } catch {
        return {
          configured: hasEnv,
          usesEnvPasscode: hasEnv,
          authProvider: 'supabase',
          supabaseConnected: true,
          serviceRoleConfigured: true,
          adminEmail: null,
        };
      }
    }

    return {
      configured: hasEnv || Boolean(this.localState.admin_credential),
      usesEnvPasscode: hasEnv,
      authProvider: supaConfigured ? 'supabase' : 'local',
      supabaseConnected: supaConfigured,
      serviceRoleConfigured: false,
      adminEmail: this.localState.admin_credential?.email ?? null,
    };
  }

  async claimAdmin(
    email: string,
    fullName: string,
    password: string
  ): Promise<{ user: StaffProfile; supabaseAccessToken?: string }> {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim() || 'Administrator';
    const sb = this.sb;

    if (sb) {
      const { data: existingUsers } = await sb.auth.admin.listUsers({ page: 1, perPage: 5 });
      if (existingUsers?.users && existingUsers.users.length > 0) {
        throw new Error('An administrator account already exists in Supabase Auth. Please sign in.');
      }

      const { data: created, error } = await sb.auth.admin.createUser({
        email: cleanEmail,
        password,
        email_confirm: true,
        user_metadata: { full_name: cleanName },
      });
      if (error || !created.user) {
        throw new Error(error?.message || 'Failed to create Supabase administrator user.');
      }

      const profile: StaffProfile = {
        id: created.user.id,
        email: cleanEmail,
        full_name: cleanName,
        role: 'admin',
        avatar_url: '/src/assets/images/avatar_admin_director_1797607383669.jpg',
        is_active: true,
        created_at: nowIso(),
      };

      const { error: profErr } = await sb.from('profiles').upsert({
        id: profile.id,
        email: profile.email,
        full_name: profile.full_name,
        role: profile.role,
        avatar_url: profile.avatar_url,
        is_active: true,
      });
      if (profErr) {
        throw new Error(`Created auth user, but profile insert failed: ${profErr.message}`);
      }

      const authClient = getSupabaseAuthClient();
      let accessToken: string | undefined;
      if (authClient) {
        const { data: signInData } = await authClient.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        accessToken = signInData?.session?.access_token;
      }

      await this.logActivity({
        actor_name: cleanName,
        action: 'Created Supabase administrator account',
        entity_type: 'auth',
        severity: 'success',
      });

      return { user: profile, supabaseAccessToken: accessToken };
    }

    if (process.env.ADMIN_PASSCODE?.trim()) {
      throw new Error('Admin passcode is managed via environment configuration.');
    }
    if (this.localState.admin_credential) {
      throw new Error('Admin account has already been claimed.');
    }
    this.localState.admin_credential = {
      email: cleanEmail,
      full_name: cleanName,
      password_hash: hashPassword(password),
      role: 'admin',
      created_at: nowIso(),
    };
    const existing = this.localState.profiles.find((p) => p.role === 'admin');
    if (existing) {
      existing.email = cleanEmail;
      existing.full_name = cleanName;
    }
    this.saveLocal();
    return { user: this.localState.profiles[0] };
  }

  async verifyAdminLogin(
    email: string,
    password: string
  ): Promise<{ user: StaffProfile; supabaseAccessToken?: string } | null> {
    const cleanEmail = email.trim().toLowerCase();
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    // 1. Try real Supabase Auth whenever Supabase URL & key are configured
    const authClient = getSupabaseAuthClient();
    if (authClient) {
      const { data, error } = await authClient.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (!error && data.user && data.session) {
        const sb = this.sb;
        let profile: StaffProfile = {
          id: data.user.id,
          email: data.user.email || cleanEmail,
          full_name:
            String(data.user.user_metadata?.full_name || '') ||
            (data.user.email ? data.user.email.split('@')[0] : 'Administrator'),
          role: 'admin',
          avatar_url: '/src/assets/images/avatar_admin_director_1797607383669.jpg',
          is_active: true,
          created_at: data.user.created_at || nowIso(),
        };

        if (sb) {
          const { data: existingProf } = await sb
            .from('profiles')
            .select('*')
            .eq('id', data.user.id)
            .maybeSingle();

          if (existingProf) {
            if (!existingProf.is_active) return null;
            profile = existingProf as StaffProfile;
          } else {
            await sb.from('profiles').upsert({
              id: profile.id,
              email: profile.email,
              full_name: profile.full_name,
              role: 'admin',
              avatar_url: profile.avatar_url,
              is_active: true,
            });
          }
        }
        return { user: profile, supabaseAccessToken: data.session.access_token };
      }
    }

    // 2. Fallback to explicit ADMIN_PASSCODE if set in Secrets
    if (envPasscode) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPasscode);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const profiles = await this.getProfiles();
        const admin = profiles.find((p) => p.role === 'admin') || profiles[0] || {
          id: 'env-admin',
          email: cleanEmail || 'admin@relaypulse.io',
          full_name: 'Administrator',
          role: 'admin' as const,
          is_active: true,
          created_at: nowIso(),
        };
        return { user: { ...admin, email: cleanEmail || admin.email } };
      }
      return null;
    }

    // Never fall back to local credential when Supabase Auth is configured
    if (isSupabaseConfigured()) {
      return null;
    }

    const cred = this.localState.admin_credential;
    if (!cred) return null;
    if (cleanEmail !== cred.email) return null;
    if (!verifyPassword(password, cred.password_hash)) return null;
    const found = this.localState.profiles.find((p) => p.email === cred.email) || {
      id: 'admin-1',
      email: cred.email,
      full_name: cred.full_name,
      role: 'admin' as const,
      is_active: true,
      created_at: cred.created_at,
    };
    return { user: found };
  }

  async verifySupabaseBearerToken(token: string): Promise<StaffProfile | null> {
    const authClient = getSupabaseAuthClient();
    if (!authClient) return null;
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data.user) return null;

    const sb = this.sb;
    if (sb) {
      const { data: prof } = await sb
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .maybeSingle();
      if (prof) {
        if (!prof.is_active) return null;
        return prof as StaffProfile;
      }
    }

    return {
      id: data.user.id,
      email: data.user.email || '',
      full_name:
        String(data.user.user_metadata?.full_name || '') ||
        (data.user.email ? data.user.email.split('@')[0] : 'Administrator'),
      role: 'admin',
      is_active: true,
      created_at: data.user.created_at || nowIso(),
    };
  }

  async getProfiles(): Promise<StaffProfile[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('profiles').select('*').order('created_at', { ascending: true });
      return (data || []) as StaffProfile[];
    }
    return this.localState.profiles;
  }

  async addStaffProfile(input: {
    email: string;
    full_name: string;
    role: 'admin' | 'supervisor' | 'agent';
    password?: string;
  }): Promise<StaffProfile> {
    const cleanEmail = input.email.trim().toLowerCase();
    const cleanName = input.full_name.trim();
    const sb = this.sb;
    if (sb) {
      const tempPass = input.password || crypto.randomBytes(16).toString('hex');
      const { data: created, error } = await sb.auth.admin.createUser({
        email: cleanEmail,
        password: tempPass,
        email_confirm: true,
        user_metadata: { full_name: cleanName },
      });
      if (error || !created.user) {
        throw new Error(error?.message || 'Failed to create Supabase user.');
      }
      const { data: prof, error: profErr } = await sb
        .from('profiles')
        .upsert({
          id: created.user.id,
          email: cleanEmail,
          full_name: cleanName,
          role: input.role,
          avatar_url: '/src/assets/images/avatar_support_specialist_1797607383150.jpg',
          is_active: true,
        })
        .select()
        .single();
      if (profErr) throw new Error(profErr.message);
      return prof as StaffProfile;
    }

    const profile: StaffProfile = {
      id: crypto.randomUUID(),
      email: cleanEmail,
      full_name: cleanName,
      role: input.role,
      avatar_url: '/src/assets/images/avatar_support_specialist_1797607383150.jpg',
      is_active: true,
      created_at: nowIso(),
    };
    this.localState.profiles.push(profile);
    this.saveLocal();
    return profile;
  }

  // --- Activity Logs ---
  async logActivity(params: {
    actor_name: string;
    action: string;
    entity_type: string;
    entity_id?: string | null;
    severity?: 'info' | 'success' | 'warning' | 'error';
    details?: Record<string, unknown>;
  }): Promise<ActivityLog> {
    const entry: ActivityLog = {
      id: crypto.randomUUID(),
      actor_name: params.actor_name,
      action: params.action,
      entity_type: params.entity_type,
      entity_id: params.entity_id ?? null,
      severity: params.severity ?? 'info',
      details: params.details ?? {},
      created_at: nowIso(),
    };
    const sb = this.sb;
    if (sb) {
      await sb.from('activity_logs').insert({
        id: entry.id,
        actor_name: entry.actor_name,
        action: entry.action,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id,
        severity: entry.severity,
        details: entry.details,
      });
      return entry;
    }
    this.localState.activity_logs.unshift(entry);
    if (this.localState.activity_logs.length > 500) {
      this.localState.activity_logs = this.localState.activity_logs.slice(0, 500);
    }
    this.saveLocal();
    return entry;
  }

  async getActivityLogs(): Promise<ActivityLog[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('activity_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);
      return (data || []) as ActivityLog[];
    }
    return this.localState.activity_logs;
  }

  // --- WhatsApp Settings ---
  private async getInternalWhatsAppSettings(): Promise<InternalWhatsAppSettings> {
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb
        .from('whatsapp_settings')
        .select('*')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error) {
        throw new Error(`Unable to read WhatsApp settings from Supabase: ${error.message}`);
      }
      if (data) return data as InternalWhatsAppSettings;
      const initial = defaultWhatsAppSettings();
      const { data: inserted, error: insError } = await sb
        .from('whatsapp_settings')
        .insert({
          id: initial.id,
          encrypted_access_token: initial.encrypted_access_token,
          token_last4: initial.token_last4,
          phone_number_id: initial.phone_number_id,
          waba_id: initial.waba_id,
          app_id: initial.app_id,
          encrypted_app_secret: initial.encrypted_app_secret,
          app_secret_last4: initial.app_secret_last4,
          webhook_verify_token: initial.webhook_verify_token,
          webhook_callback_url: initial.webhook_callback_url,
          connection_status: initial.connection_status,
        })
        .select()
        .single();
      if (insError) {
        throw new Error(`Unable to initialize WhatsApp settings in Supabase: ${insError.message}`);
      }
      return inserted as InternalWhatsAppSettings;
    }
    return this.localState.whatsapp_settings;
  }

  async getWhatsAppSettingsPublic(reqBaseUrl?: string): Promise<WhatsAppSettingsPublic> {
    const s = await this.getInternalWhatsAppSettings();
    const baseUrl = (process.env.APP_URL || reqBaseUrl || '').replace(/\/$/, '');
    const callbackUrl = baseUrl ? `${baseUrl}/api/webhooks/whatsapp` : s.webhook_callback_url;
    const decryptedToken = decryptSecret(s.encrypted_access_token) || process.env.META_ACCESS_TOKEN || '';
    const decryptedSecret = decryptSecret(s.encrypted_app_secret) || process.env.META_APP_SECRET || '';
    return {
      id: s.id,
      has_access_token: Boolean(decryptedToken),
      token_last4:
        decryptedToken
          ? s.token_last4 || decryptedToken.slice(-4)
          : '',
      phone_number_id: s.phone_number_id || '',
      waba_id: s.waba_id || '',
      app_id: s.app_id || '',
      has_app_secret: Boolean(decryptedSecret),
      app_secret_last4:
        decryptedSecret
          ? s.app_secret_last4 || decryptedSecret.slice(-4)
          : '',
      webhook_verify_token: s.webhook_verify_token || '',
      webhook_callback_url: callbackUrl,
      connected_phone_number: s.connected_phone_number,
      verified_name: s.verified_name,
      connection_status: s.connection_status,
      last_verified_at: s.last_verified_at,
      last_error: s.last_error,
      updated_at: s.updated_at,
    };
  }

  async getDecryptedMetaCredentials() {
    const s = await this.getInternalWhatsAppSettings();
    return {
      accessToken: decryptSecret(s.encrypted_access_token) || process.env.META_ACCESS_TOKEN || '',
      phoneNumberId: s.phone_number_id || process.env.META_PHONE_NUMBER_ID || '',
      wabaId: s.waba_id || process.env.META_WABA_ID || '',
      appId: s.app_id || process.env.META_APP_ID || '',
      appSecret: decryptSecret(s.encrypted_app_secret) || process.env.META_APP_SECRET || '',
      webhookVerifyToken: s.webhook_verify_token || process.env.META_WEBHOOK_VERIFY_TOKEN || '',
    };
  }

  async updateWhatsAppSettings(patch: {
    access_token?: string;
    phone_number_id?: string;
    waba_id?: string;
    app_id?: string;
    app_secret?: string;
    webhook_verify_token?: string;
    webhook_callback_url?: string;
    connected_phone_number?: string | null;
    verified_name?: string | null;
    connection_status?: 'connected' | 'disconnected' | 'error' | 'verifying';
    last_verified_at?: string | null;
    last_error?: string | null;
  }) {
    const current = await this.getInternalWhatsAppSettings();
    const updates: Record<string, unknown> = {};
    if (patch.access_token?.trim()) {
      const clean = patch.access_token.trim();
      updates.encrypted_access_token = encryptSecret(clean);
      updates.token_last4 = clean.slice(-4);
    }
    if (patch.app_secret?.trim()) {
      const clean = patch.app_secret.trim();
      updates.encrypted_app_secret = encryptSecret(clean);
      updates.app_secret_last4 = clean.slice(-4);
    }
    if (patch.phone_number_id !== undefined) updates.phone_number_id = patch.phone_number_id.trim();
    if (patch.waba_id !== undefined) updates.waba_id = patch.waba_id.trim();
    if (patch.app_id !== undefined) updates.app_id = patch.app_id.trim();
    if (patch.webhook_verify_token !== undefined)
      updates.webhook_verify_token = patch.webhook_verify_token.trim();
    if (patch.webhook_callback_url !== undefined)
      updates.webhook_callback_url = patch.webhook_callback_url.trim();
    if (patch.connected_phone_number !== undefined)
      updates.connected_phone_number = patch.connected_phone_number;
    if (patch.verified_name !== undefined) updates.verified_name = patch.verified_name;
    if (patch.connection_status !== undefined) updates.connection_status = patch.connection_status;
    if (patch.last_verified_at !== undefined) updates.last_verified_at = patch.last_verified_at;
    if (patch.last_error !== undefined) updates.last_error = patch.last_error;

    const sb = this.sb;
    if (sb) {
      const { error } = await sb
        .from('whatsapp_settings')
        .update(updates)
        .eq('id', current.id);
      if (error) {
        throw new Error(`Failed to save WhatsApp settings in Supabase: ${error.message}`);
      }
      return;
    }
    Object.assign(this.localState.whatsapp_settings, updates, { updated_at: nowIso() });
    this.saveLocal();
  }

  // --- AI Agent Settings ---
  async getAIAgentSettings(): Promise<AIAgentSettings> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('ai_agent_settings').select('*').limit(1).maybeSingle();
      if (data) return data as AIAgentSettings;
      const initial = defaultAIAgentSettings();
      const { data: inserted } = await sb
        .from('ai_agent_settings')
        .insert({
          is_active: initial.is_active,
          is_paused: initial.is_paused,
          auto_reply_enabled: initial.auto_reply_enabled,
          model_name: initial.model_name,
          response_language: initial.response_language,
          target_services: initial.target_services,
          custom_instructions: initial.custom_instructions,
          pricing_guidelines: initial.pricing_guidelines,
          daily_message_limit: initial.daily_message_limit,
          rate_limit_per_minute: initial.rate_limit_per_minute,
          follow_up_enabled: initial.follow_up_enabled,
          follow_up_interval_hours: initial.follow_up_interval_hours,
          max_follow_up_attempts: initial.max_follow_up_attempts,
          escalate_complex_queries: initial.escalate_complex_queries,
        })
        .select()
        .single();
      return (inserted as AIAgentSettings) || initial;
    }
    return this.localState.ai_agent_settings;
  }

  async updateAIAgentSettings(patch: Partial<AIAgentSettings>): Promise<AIAgentSettings> {
    const sb = this.sb;
    if (sb) {
      const { data: row } = await sb.from('ai_agent_settings').select('id').limit(1).maybeSingle();
      const allowed = {
        is_active: patch.is_active,
        is_paused: patch.is_paused,
        auto_reply_enabled: patch.auto_reply_enabled,
        model_name: patch.model_name,
        response_language: patch.response_language,
        target_services: patch.target_services,
        custom_instructions: patch.custom_instructions,
        pricing_guidelines: patch.pricing_guidelines,
        daily_message_limit: patch.daily_message_limit,
        rate_limit_per_minute: patch.rate_limit_per_minute,
        follow_up_enabled: patch.follow_up_enabled,
        follow_up_interval_hours: patch.follow_up_interval_hours,
        max_follow_up_attempts: patch.max_follow_up_attempts,
        escalate_complex_queries: patch.escalate_complex_queries,
      };
      const cleanPatch = Object.fromEntries(
        Object.entries(allowed).filter(([, v]) => v !== undefined)
      );
      if (row?.id) {
        const { data: updated, error } = await sb
          .from('ai_agent_settings')
          .update(cleanPatch)
          .eq('id', row.id)
          .select()
          .single();
        if (error) throw new Error(error.message);
        return updated as AIAgentSettings;
      }
      const initial = { ...defaultAIAgentSettings(), ...cleanPatch };
      const { data: inserted } = await sb
        .from('ai_agent_settings')
        .insert(initial)
        .select()
        .single();
      return (inserted as AIAgentSettings) || initial;
    }

    this.localState.ai_agent_settings = {
      ...this.localState.ai_agent_settings,
      ...patch,
      updated_at: nowIso(),
    };
    this.saveLocal();
    return this.localState.ai_agent_settings;
  }

  // --- Contacts ---
  async getContacts(): Promise<Contact[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('contacts')
        .select('*')
        .order('updated_at', { ascending: false });
      return ((data || []) as Contact[]).map((c) => this.enrichContact(c));
    }
    return [...this.localState.contacts]
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((c) => this.enrichContact(c));
  }

  async getContactById(id: string): Promise<Contact | undefined> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('contacts').select('*').eq('id', id).maybeSingle();
      return data ? this.enrichContact(data as Contact) : undefined;
    }
    const found = this.localState.contacts.find((c) => c.id === id);
    return found ? this.enrichContact(found) : undefined;
  }

  async upsertContact(input: {
    full_name: string;
    phone_e164: string;
    email?: string;
    company?: string;
    service_interest?: string;
    consent_status?: ConsentStatus;
    notes?: string;
    source?: string;
    lead_classification?: LeadClassification;
  }): Promise<{ contact: Contact; created: boolean }> {
    const sb = this.sb;
    if (sb) {
      const { data: existing } = await sb
        .from('contacts')
        .select('*')
        .eq('phone_e164', input.phone_e164)
        .maybeSingle();

      if (existing) {
        const updateFields: Record<string, unknown> = {
          full_name: input.full_name || existing.full_name,
        };
        if (input.email !== undefined) updateFields.email = input.email;
        if (input.company !== undefined) updateFields.company = input.company;
        if (input.service_interest) updateFields.service_interest = input.service_interest;
        if (input.consent_status) updateFields.consent_status = input.consent_status;
        if (input.notes !== undefined) updateFields.notes = input.notes;
        if (input.lead_classification) updateFields.lead_classification = input.lead_classification;

        const { data: updated, error } = await sb
          .from('contacts')
          .update(updateFields)
          .eq('id', existing.id)
          .select()
          .single();
        if (error) throw new Error(error.message);
        await this.ensureConversation(existing.id);
        return { contact: updated as Contact, created: false };
      }

      const { data: inserted, error } = await sb
        .from('contacts')
        .insert({
          full_name: input.full_name || input.phone_e164,
          phone_e164: input.phone_e164,
          email: input.email || '',
          company: input.company || '',
          service_interest: input.service_interest || 'General Inquiry',
          consent_status: input.consent_status || 'pending',
          lead_classification: input.lead_classification || 'No Response',
          lead_status: input.consent_status === 'opted_out' ? 'opted_out' : 'new',
          follow_up_status: 'none',
          follow_up_attempts: 0,
          notes: input.notes || '',
          source: input.source || 'manual',
        })
        .select()
        .single();
      if (error) throw new Error(error.message);

      await sb.from('contact_consents').insert({
        contact_id: inserted.id,
        status: inserted.consent_status,
        channel: 'whatsapp',
        source: input.source || 'manual',
      });
      await this.ensureConversation(inserted.id);
      return { contact: inserted as Contact, created: true };
    }

    const existing = this.localState.contacts.find((c) => c.phone_e164 === input.phone_e164);
    const ts = nowIso();
    if (existing) {
      existing.full_name = input.full_name || existing.full_name;
      if (input.email !== undefined) existing.email = input.email;
      if (input.company !== undefined) existing.company = input.company;
      if (input.service_interest) existing.service_interest = input.service_interest;
      if (input.consent_status) existing.consent_status = input.consent_status;
      if (input.notes !== undefined) existing.notes = input.notes;
      if (input.lead_classification) existing.lead_classification = input.lead_classification;
      existing.updated_at = ts;
      this.saveLocal();
      return { contact: existing, created: false };
    }

    const createdContact: Contact = {
      id: crypto.randomUUID(),
      full_name: input.full_name || input.phone_e164,
      phone_e164: input.phone_e164,
      email: input.email || '',
      company: input.company || '',
      service_interest: input.service_interest || 'General Inquiry',
      consent_status: input.consent_status || 'pending',
      lead_classification: input.lead_classification || 'No Response',
      lead_status: input.consent_status === 'opted_out' ? 'opted_out' : 'new',
      follow_up_status: 'none',
      follow_up_attempts: 0,
      last_message_text: null,
      last_message_at: null,
      last_reply_text: null,
      last_reply_at: null,
      last_customer_inbound_at: null,
      assigned_agent_id: null,
      ai_paused: false,
      notes: input.notes || '',
      source: input.source || 'manual',
      campaign_name: null,
      created_at: ts,
      updated_at: ts,
    };
    this.localState.contacts.push(createdContact);
    await this.ensureConversation(createdContact.id);
    this.saveLocal();
    return { contact: createdContact, created: true };
  }

  async updateContact(id: string, patch: Partial<Contact>): Promise<Contact | null> {
    this.invalidateCache('conversations');
    const clean: Record<string, unknown> = { ...patch };
    delete clean.campaign_name;
    delete clean.id;
    delete clean.avatar_url;
    delete clean.whatsapp_about;
    delete clean.whatsapp_name;
    delete clean.presence_status;
    delete clean.last_seen_at;
    if (patch.consent_status === 'opted_out') {
      clean.lead_classification = 'Opted Out';
      clean.lead_status = 'opted_out';
      clean.follow_up_status = 'stopped';
      await this.cancelPendingFollowUps(id, 'skipped_opted_out');
    }

    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb
        .from('contacts')
        .update(clean)
        .eq('id', id)
        .select()
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (patch.consent_status && data) {
        await sb.from('contact_consents').insert({
          contact_id: id,
          status: patch.consent_status,
          channel: 'whatsapp',
          source: 'crm_update',
        });
      }
      return (data as Contact) || null;
    }

    const c = this.localState.contacts.find((x) => x.id === id);
    if (!c) return null;
    Object.assign(c, clean, { updated_at: nowIso() });
    this.saveLocal();
    return c;
  }

  async deleteContact(id: string): Promise<boolean> {
    const sb = this.sb;
    if (sb) {
      const { error } = await sb.from('contacts').delete().eq('id', id);
      return !error;
    }
    const idx = this.localState.contacts.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    this.localState.contacts.splice(idx, 1);
    this.localState.conversations = this.localState.conversations.filter((conv) => conv.contact_id !== id);
    this.localState.messages = this.localState.messages.filter((m) => m.contact_id !== id);
    this.localState.follow_ups = this.localState.follow_ups.filter((f) => f.contact_id !== id);
    this.saveLocal();
    return true;
  }

  // --- Conversations & Messages ---
  async ensureConversation(contactId: string): Promise<Conversation> {
    const sb = this.sb;
    if (sb) {
      const { data: existing } = await sb
        .from('conversations')
        .select('*')
        .eq('contact_id', contactId)
        .maybeSingle();
      if (existing) return existing as Conversation;

      const { data: inserted, error } = await sb
        .from('conversations')
        .insert({ contact_id: contactId, status: 'open', ai_enabled: true })
        .select()
        .single();
      if (error) throw new Error(error.message);
      return inserted as Conversation;
    }

    let conv = this.localState.conversations.find((c) => c.contact_id === contactId);
    if (!conv) {
      conv = {
        id: crypto.randomUUID(),
        contact_id: contactId,
        status: 'open',
        ai_enabled: true,
        assigned_agent_id: null,
        unread_count: 0,
        last_message_preview: null,
        last_message_at: null,
        window_expires_at: null,
        updated_at: nowIso(),
      };
      this.localState.conversations.push(conv);
      this.saveLocal();
    }
    return conv;
  }

  async getConversationsWithDetails(): Promise<Array<Conversation & { contact: Contact }>> {
    const cached = this.getCached<Array<Conversation & { contact: Contact }>>('conversations');
    if (cached) return cached;

    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('conversations')
        .select('*, contacts(*)')
        .order('last_message_at', { ascending: false, nullsFirst: false });
      const rows = ((data || []) as Array<Conversation & { contacts: Contact | null }>)
        .filter((row) => Boolean(row.contacts))
        .map((row) => {
          const { contacts, ...conv } = row;
          return {
            ...(conv as Conversation),
            contact: this.enrichContact(contacts!),
          };
        });
      return this.setCached('conversations', rows, 4_000);
    }

    const localRows = this.localState.conversations
      .map((conv) => {
        const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
        if (!contact) return null;
        return { ...conv, contact: this.enrichContact(contact) };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => (b.last_message_at || b.updated_at).localeCompare(a.last_message_at || a.updated_at));
    return this.setCached('conversations', localRows, 4_000);
  }

  async getConversationByIdWithContact(
    conversationId: string
  ): Promise<(Conversation & { contact: Contact }) | null> {
    const cached = this.getCached<Array<Conversation & { contact: Contact }>>('conversations');
    if (cached) {
      const hit = cached.find((c) => c.id === conversationId);
      if (hit) return hit;
    }

    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('conversations')
        .select('*, contacts(*)')
        .eq('id', conversationId)
        .maybeSingle();
      if (!data) return null;
      const row = data as Conversation & { contacts: Contact | null };
      if (!row.contacts) return null;
      const { contacts, ...conv } = row;
      return { ...(conv as Conversation), contact: this.enrichContact(contacts) };
    }

    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
    if (!contact) return null;
    return { ...conv, contact: this.enrichContact(contact) };
  }

  async updateConversation(
    conversationId: string,
    patch: Partial<Conversation>
  ): Promise<Conversation | null> {
    this.invalidateCache('conversations', 'dashboard_metrics');
    const sb = this.sb;
    if (sb) {
      const { data: updated } = await sb
        .from('conversations')
        .update(patch)
        .eq('id', conversationId)
        .select()
        .maybeSingle();
      if (updated) {
        const sideUpdates: PromiseLike<unknown>[] = [];
        if (patch.ai_enabled !== undefined) {
          sideUpdates.push(
            sb
              .from('contacts')
              .update({ ai_paused: !patch.ai_enabled })
              .eq('id', updated.contact_id)
          );
        }
        if (patch.assigned_agent_id !== undefined) {
          sideUpdates.push(
            sb
              .from('contacts')
              .update({ assigned_agent_id: patch.assigned_agent_id })
              .eq('id', updated.contact_id)
          );
        }
        if (sideUpdates.length > 0) await Promise.all(sideUpdates);
      }
      return (updated as Conversation) || null;
    }

    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    Object.assign(conv, patch, { updated_at: nowIso() });
    const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
    if (contact) {
      if (patch.ai_enabled !== undefined) contact.ai_paused = !patch.ai_enabled;
      if (patch.assigned_agent_id !== undefined) contact.assigned_agent_id = patch.assigned_agent_id;
    }
    this.saveLocal();
    return conv;
  }

  async getMessagesForConversation(conversationId: string): Promise<Message[]> {
    const cacheKey = `messages:${conversationId}`;
    const cached = this.getCached<Message[]>(cacheKey);
    if (cached) return cached;

    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true });
      return this.setCached(cacheKey, (data || []) as Message[], 3_000);
    }
    const localMsgs = this.localState.messages
      .filter((m) => m.conversation_id === conversationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return this.setCached(cacheKey, localMsgs, 3_000);
  }

  async hasMessageByMetaId(metaMessageId: string): Promise<boolean> {
    if (!metaMessageId) return false;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('messages')
        .select('id')
        .eq('meta_message_id', metaMessageId)
        .limit(1)
        .maybeSingle();
      return Boolean(data?.id);
    }
    return this.localState.messages.some((m) => m.meta_message_id === metaMessageId);
  }

  async markConversationRead(conversationId: string): Promise<void> {
    this.invalidateCache('conversations');
    const sb = this.sb;
    if (sb) {
      await sb.from('conversations').update({ unread_count: 0 }).eq('id', conversationId);
      return;
    }
    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (conv && conv.unread_count !== 0) {
      conv.unread_count = 0;
      this.saveLocal();
    }
  }

  async getContactMessageCounts(): Promise<
    Record<string, { outbound: number; inbound: number; total: number }>
  > {
    const cacheKey = 'contact_message_counts';
    const cached = this.getCached<Record<string, { outbound: number; inbound: number; total: number }>>(cacheKey);
    if (cached) return cached;

    const counts: Record<string, { outbound: number; inbound: number; total: number }> = {};
    const tally = (contactId: string, direction: string) => {
      if (!contactId) return;
      if (!counts[contactId]) counts[contactId] = { outbound: 0, inbound: 0, total: 0 };
      counts[contactId].total += 1;
      if (direction === 'outbound') counts[contactId].outbound += 1;
      else counts[contactId].inbound += 1;
    };

    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('messages').select('contact_id, direction');
      for (const row of (data || []) as Array<{ contact_id: string; direction: string }>) {
        tally(row.contact_id, row.direction);
      }
      return this.setCached(cacheKey, counts, 3_000);
    }

    for (const m of this.localState.messages) {
      tally(m.contact_id, m.direction);
    }
    return this.setCached(cacheKey, counts, 3_000);
  }

  async addMessage(
    input: Omit<Message, 'id' | 'created_at'> & {
      created_at?: string;
      skip_unread_increment?: boolean;
    }
  ): Promise<Message> {
    this.invalidateCache('conversations', `messages:${input.conversation_id}`, 'dashboard_metrics', 'contact_message_counts');
    const sb = this.sb;
    const ts = input.created_at || nowIso();
    if (sb) {
      const { data: msg, error } = await sb
        .from('messages')
        .insert({
          conversation_id: input.conversation_id,
          contact_id: input.contact_id,
          campaign_id: input.campaign_id,
          meta_message_id: input.meta_message_id,
          direction: input.direction,
          sender_type: input.sender_type,
          message_type: input.message_type,
          body: input.body,
          media_file_id: input.media_file_id,
          media_url: input.media_url,
          meta_media_id: input.meta_media_id,
          delivery_status: input.delivery_status,
          error_reason: input.error_reason,
          classification: input.classification,
          ai_model_used: input.ai_model_used,
          ...(input.created_at ? { created_at: input.created_at } : {}),
        })
        .select()
        .single();
      if (error) throw new Error(error.message);

      // Update conversation preview and contact timestamps in parallel without blocking API response
      void (async () => {
        try {
          const [{ data: conv }, contact] = await Promise.all([
            sb.from('conversations').select('unread_count,last_message_at').eq('id', input.conversation_id).maybeSingle(),
            this.getContactById(input.contact_id),
          ]);
          const isNewer =
            !conv?.last_message_at ||
            new Date(msg.created_at).getTime() >= new Date(conv.last_message_at).getTime();
          const convUpdate: Record<string, unknown> = {};
          if (isNewer) {
            convUpdate.last_message_preview = input.body || `[${input.message_type}]`;
            convUpdate.last_message_at = msg.created_at;
          }
          if (input.direction === 'inbound' && !input.skip_unread_increment) {
            convUpdate.unread_count = (conv?.unread_count || 0) + 1;
            convUpdate.window_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          }
          const tasks: PromiseLike<unknown>[] = [];
          if (Object.keys(convUpdate).length > 0) {
            tasks.push(sb.from('conversations').update(convUpdate).eq('id', input.conversation_id));
          }
          if (contact) {
            if (input.direction === 'outbound') {
              tasks.push(
                sb
                  .from('contacts')
                  .update({
                    last_message_text: input.body,
                    last_message_at: msg.created_at,
                    ...(contact.lead_status === 'new' ? { lead_status: 'contacted' } : {}),
                  })
                  .eq('id', contact.id)
              );
            } else {
              tasks.push(
                sb
                  .from('contacts')
                  .update({
                    last_reply_text: input.body,
                    last_reply_at: msg.created_at,
                    last_customer_inbound_at: msg.created_at,
                    ...(contact.lead_status === 'new' || contact.lead_status === 'contacted'
                      ? { lead_status: 'engaged' }
                      : {}),
                  })
                  .eq('id', contact.id)
              );
            }
          }
          await Promise.all(tasks);
          this.invalidateCache('conversations', 'dashboard_metrics');
        } catch {
          // Non-fatal metadata sync
        }
      })();

      return msg as Message;
    }

    const { skip_unread_increment, ...msgFields } = input;
    const msg: Message = { ...msgFields, id: crypto.randomUUID(), created_at: ts };
    this.localState.messages.push(msg);
    const conv = await this.ensureConversation(input.contact_id);
    const isNewer = !conv.last_message_at || ts >= conv.last_message_at;
    if (isNewer) {
      conv.last_message_preview = input.body || `[${input.message_type}]`;
      conv.last_message_at = ts;
    }
    conv.updated_at = nowIso();
    if (input.direction === 'inbound' && !skip_unread_increment) {
      conv.unread_count += 1;
      conv.window_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    }
    const contact = this.localState.contacts.find((c) => c.id === input.contact_id);
    if (contact) {
      if (input.direction === 'outbound') {
        contact.last_message_text = input.body;
        contact.last_message_at = ts;
        if (contact.lead_status === 'new') contact.lead_status = 'contacted';
      } else {
        contact.last_reply_text = input.body;
        contact.last_reply_at = ts;
        contact.last_customer_inbound_at = ts;
        if (contact.lead_status === 'new' || contact.lead_status === 'contacted') {
          contact.lead_status = 'engaged';
        }
      }
      contact.updated_at = ts;
    }
    this.saveLocal();
    return msg;
  }

  async updateMessageClassification(messageId: string, classification: LeadClassification) {
    const sb = this.sb;
    if (sb) {
      await sb.from('messages').update({ classification }).eq('id', messageId);
      return;
    }
    const msg = this.localState.messages.find((m) => m.id === messageId);
    if (msg) {
      msg.classification = classification;
      this.saveLocal();
    }
  }

  async updateMessageStatusByMetaId(
    metaMessageId: string,
    status: Message['delivery_status'],
    errorReason?: string
  ) {
    if (!metaMessageId) return;
    const rank: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4, received: 1 };
    this.invalidateCache('messages:', 'conversations', 'dashboard_metrics');
    const sb = this.sb;
    if (sb) {
      const { data: existing } = await sb
        .from('messages')
        .select('id,delivery_status')
        .eq('meta_message_id', metaMessageId)
        .maybeSingle();
      if (existing && status !== 'failed' && (rank[existing.delivery_status] ?? 0) >= (rank[status] ?? 0)) {
        return;
      }
      await sb
        .from('messages')
        .update({ delivery_status: status, ...(errorReason ? { error_reason: errorReason } : {}) })
        .eq('meta_message_id', metaMessageId);
      if (['sent', 'delivered', 'read', 'failed'].includes(status)) {
        await sb
          .from('campaign_contacts')
          .update({ send_status: status, ...(errorReason ? { error_message: errorReason } : {}) })
          .eq('meta_message_id', metaMessageId);
      }
      return;
    }

    const msg = this.localState.messages.find((m) => m.meta_message_id === metaMessageId);
    if (msg) {
      if (status === 'failed' || (rank[status] ?? 0) > (rank[msg.delivery_status] ?? 0)) {
        msg.delivery_status = status;
      }
      if (errorReason) msg.error_reason = errorReason;
    }
    const cc = this.localState.campaign_contacts.find((item) => item.meta_message_id === metaMessageId);
    if (cc && (status === 'sent' || status === 'delivered' || status === 'read' || status === 'failed')) {
      cc.send_status = status;
      if (errorReason) cc.error_message = errorReason;
      this.recomputeLocalCampaignCounters(cc.campaign_id);
    }
    this.saveLocal();
  }

  // --- Media Files ---
  async getMediaFiles(): Promise<MediaFile[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('media_files')
        .select('*')
        .order('created_at', { ascending: false });
      return (data || []) as MediaFile[];
    }
    return [...this.localState.media_files].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getMediaFileById(id: string): Promise<MediaFile | undefined> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('media_files').select('*').eq('id', id).maybeSingle();
      return (data as MediaFile) || undefined;
    }
    return this.localState.media_files.find((m) => m.id === id);
  }

  async addMediaFile(file: Omit<MediaFile, 'id' | 'created_at'>): Promise<MediaFile> {
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb.from('media_files').insert(file).select().single();
      if (error) throw new Error(error.message);
      return data as MediaFile;
    }
    const record: MediaFile = { ...file, id: crypto.randomUUID(), created_at: nowIso() };
    this.localState.media_files.unshift(record);
    this.saveLocal();
    return record;
  }

  async updateMediaFile(id: string, patch: Partial<MediaFile>): Promise<MediaFile | null> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('media_files')
        .update(patch)
        .eq('id', id)
        .select()
        .maybeSingle();
      return (data as MediaFile) || null;
    }
    const m = this.localState.media_files.find((x) => x.id === id);
    if (!m) return null;
    Object.assign(m, patch);
    this.saveLocal();
    return m;
  }

  // --- Campaigns ---
  async getCampaigns(): Promise<Campaign[]> {
    const sb = this.sb;
    if (sb) {
      const [{ data: camps }, { data: ccs }] = await Promise.all([
        sb.from('campaigns').select('*').order('created_at', { ascending: false }),
        sb.from('campaign_contacts').select('campaign_id,send_status'),
      ]);
      const items = (ccs || []) as Array<{ campaign_id: string; send_status: string }>;
      return ((camps || []) as Campaign[]).map((c) => {
        const rows = items.filter((x) => x.campaign_id === c.id);
        return {
          ...c,
          contacts_count: rows.length,
          sent_count: rows.filter((r) => ['sent', 'delivered', 'read'].includes(r.send_status)).length,
          delivered_count: rows.filter((r) => ['delivered', 'read'].includes(r.send_status)).length,
          failed_count: rows.filter((r) => r.send_status === 'failed').length,
        };
      });
    }
    return [...this.localState.campaigns].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getCampaignById(id: string): Promise<Campaign | undefined> {
    const list = await this.getCampaigns();
    return list.find((c) => c.id === id);
  }

  async getCampaignContacts(campaignId: string): Promise<CampaignContactItem[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('campaign_contacts')
        .select('*, contacts(full_name, phone_e164)')
        .eq('campaign_id', campaignId);
      return ((data || []) as Array<
        CampaignContactItem & { contacts?: { full_name: string; phone_e164: string } | null }
      >).map((row) => ({
        ...row,
        contact_name: row.contacts?.full_name || 'Contact',
        contact_phone: row.contacts?.phone_e164 || '',
      }));
    }
    return this.localState.campaign_contacts.filter((cc) => cc.campaign_id === campaignId);
  }

  async createCampaign(
    input: Omit<
      Campaign,
      | 'id'
      | 'created_at'
      | 'updated_at'
      | 'contacts_count'
      | 'sent_count'
      | 'delivered_count'
      | 'failed_count'
      | 'approved_at'
    >,
    contactDrafts: Array<{ contact_id: string; generated_message: string }>
  ): Promise<Campaign> {
    const ts = nowIso();
    const sb = this.sb;
    if (sb) {
      const { data: camp, error } = await sb
        .from('campaigns')
        .insert({
          name: input.name,
          description: input.description,
          objective: input.objective,
          natural_language_prompt: input.natural_language_prompt,
          target_audience: input.target_audience,
          message_type: input.message_type,
          custom_message_template: input.custom_message_template,
          media_file_id: input.media_file_id,
          template_name: input.template_name,
          template_language: input.template_language,
          ai_instructions: input.ai_instructions,
          max_contacts: input.max_contacts,
          daily_limit: input.daily_limit,
          follow_up_enabled: input.follow_up_enabled,
          follow_up_interval_hours: input.follow_up_interval_hours,
          max_follow_ups: input.max_follow_ups,
          scheduled_at: input.scheduled_at,
          approval_status: input.approval_status,
          approved_at: input.approval_status === 'approved' ? ts : null,
          execution_status: input.execution_status,
        })
        .select()
        .single();
      if (error) throw new Error(error.message);

      const contacts = await this.getContacts();
      const rows = contactDrafts
        .map((d) => {
          const c = contacts.find((x) => x.id === d.contact_id);
          if (!c) return null;
          return {
            campaign_id: camp.id,
            contact_id: c.id,
            generated_message: d.generated_message,
            send_status: c.consent_status === 'opted_in' ? 'pending' : 'skipped_no_consent',
            error_message: c.consent_status === 'opted_in' ? null : 'Contact has not opted in',
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      if (rows.length > 0) {
        await sb.from('campaign_contacts').insert(rows);
      }

      return {
        ...(camp as Campaign),
        contacts_count: rows.length,
        sent_count: 0,
        delivered_count: 0,
        failed_count: 0,
      };
    }

    const campaign: Campaign = {
      ...input,
      id: crypto.randomUUID(),
      approved_at: input.approval_status === 'approved' ? ts : null,
      contacts_count: contactDrafts.length,
      sent_count: 0,
      delivered_count: 0,
      failed_count: 0,
      created_at: ts,
      updated_at: ts,
    };
    this.localState.campaigns.unshift(campaign);
    for (const draft of contactDrafts) {
      const contact = this.localState.contacts.find((c) => c.id === draft.contact_id);
      if (!contact) continue;
      this.localState.campaign_contacts.push({
        id: crypto.randomUUID(),
        campaign_id: campaign.id,
        contact_id: contact.id,
        contact_name: contact.full_name,
        contact_phone: contact.phone_e164,
        generated_message: draft.generated_message,
        send_status: contact.consent_status === 'opted_in' ? 'pending' : 'skipped_no_consent',
        meta_message_id: null,
        error_message: contact.consent_status === 'opted_in' ? null : 'Contact has not opted in',
        sent_at: null,
      });
    }
    this.saveLocal();
    return campaign;
  }

  async updateCampaign(id: string, patch: Partial<Campaign>): Promise<Campaign | null> {
    const clean: Record<string, unknown> = { ...patch };
    delete clean.contacts_count;
    delete clean.sent_count;
    delete clean.delivered_count;
    delete clean.failed_count;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('campaigns')
        .update(clean)
        .eq('id', id)
        .select()
        .maybeSingle();
      if (!data) return null;
      return (await this.getCampaignById(id)) || (data as Campaign);
    }

    const c = this.localState.campaigns.find((x) => x.id === id);
    if (!c) return null;
    Object.assign(c, clean, { updated_at: nowIso() });
    this.saveLocal();
    return c;
  }

  async updateCampaignContact(id: string, patch: Partial<CampaignContactItem>) {
    const clean: Record<string, unknown> = { ...patch };
    delete clean.contact_name;
    delete clean.contact_phone;
    const sb = this.sb;
    if (sb) {
      await sb.from('campaign_contacts').update(clean).eq('id', id);
      return;
    }

    const cc = this.localState.campaign_contacts.find((x) => x.id === id);
    if (!cc) return;
    Object.assign(cc, clean);
    this.recomputeLocalCampaignCounters(cc.campaign_id);
    this.saveLocal();
  }

  async recomputeCampaignCounters(campaignId: string): Promise<void> {
    if (this.sb) return;
    this.recomputeLocalCampaignCounters(campaignId);
    this.saveLocal();
  }

  async recordUploadedFile(input: {
    file_name: string;
    file_type: string;
    storage_path?: string;
    source_url?: string;
    total_rows: number;
    valid_rows: number;
    duplicate_rows: number;
    invalid_rows: number;
  }): Promise<void> {
    const sb = this.sb;
    if (!sb) return;
    await sb.from('uploaded_files').insert({
      file_name: input.file_name,
      file_type: input.file_type,
      storage_path: input.storage_path || null,
      source_url: input.source_url || null,
      total_rows: input.total_rows,
      valid_rows: input.valid_rows,
      duplicate_rows: input.duplicate_rows,
      invalid_rows: input.invalid_rows,
    });
  }

  private recomputeLocalCampaignCounters(campaignId: string) {
    const campaign = this.localState.campaigns.find((c) => c.id === campaignId);
    if (!campaign) return;
    const items = this.localState.campaign_contacts.filter((cc) => cc.campaign_id === campaignId);
    campaign.contacts_count = items.length;
    campaign.sent_count = items.filter((i) => ['sent', 'delivered', 'read'].includes(i.send_status)).length;
    campaign.delivered_count = items.filter((i) => ['delivered', 'read'].includes(i.send_status)).length;
    campaign.failed_count = items.filter((i) => i.send_status === 'failed').length;
    campaign.updated_at = nowIso();
  }

  // --- AI Instructions / Tasks ---
  async getTasks(): Promise<AIInstructionTask[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('ai_instructions')
        .select('*')
        .order('created_at', { ascending: false });
      return ((data || []) as AIInstructionTask[]).map((t) => ({
        ...t,
        contact_ids: this.taskContactIdsCache.get(t.id) || [],
      }));
    }
    return [...this.localState.ai_instructions].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async createTask(
    input: Omit<AIInstructionTask, 'id' | 'created_at' | 'updated_at'>
  ): Promise<AIInstructionTask> {
    const sb = this.sb;
    if (sb) {
      const { contact_ids, ...dbPayload } = input;
      const { data, error } = await sb
        .from('ai_instructions')
        .insert(dbPayload)
        .select()
        .single();
      if (error) throw new Error(error.message);
      this.taskContactIdsCache.set(data.id, contact_ids || []);
      return { ...(data as AIInstructionTask), contact_ids: contact_ids || [] };
    }

    const ts = nowIso();
    const task: AIInstructionTask = { ...input, id: crypto.randomUUID(), created_at: ts, updated_at: ts };
    this.localState.ai_instructions.unshift(task);
    this.saveLocal();
    return task;
  }

  async updateTask(id: string, patch: Partial<AIInstructionTask>): Promise<AIInstructionTask | null> {
    const sb = this.sb;
    if (sb) {
      const clean: Record<string, unknown> = { ...patch };
      delete clean.contact_ids;
      const { data } = await sb
        .from('ai_instructions')
        .update(clean)
        .eq('id', id)
        .select()
        .maybeSingle();
      if (!data) return null;
      return {
        ...(data as AIInstructionTask),
        contact_ids: this.taskContactIdsCache.get(id) || [],
      };
    }

    const t = this.localState.ai_instructions.find((x) => x.id === id);
    if (!t) return null;
    Object.assign(t, patch, { updated_at: nowIso() });
    this.saveLocal();
    return t;
  }

  // --- Follow-Ups ---
  async getFollowUps(): Promise<FollowUpJob[]> {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb
        .from('follow_ups')
        .select('*, contacts(full_name, phone_e164)')
        .order('scheduled_for', { ascending: true });
      return ((data || []) as Array<
        FollowUpJob & { contacts?: { full_name: string; phone_e164: string } | null }
      >).map((row) => ({
        ...row,
        contact_name: row.contacts?.full_name || 'Contact',
        contact_phone: row.contacts?.phone_e164 || '',
      }));
    }
    return [...this.localState.follow_ups].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
  }

  async scheduleFollowUp(input: {
    contact: Contact;
    campaign_id: string | null;
    attempt_number: number;
    max_attempts: number;
    delay_hours: number;
    message_preview: string;
  }): Promise<FollowUpJob | null> {
    if (input.contact.consent_status === 'opted_out' || input.contact.lead_classification === 'Not Interested') {
      return null;
    }
    if (input.attempt_number > input.max_attempts) return null;

    const scheduledFor = new Date(Date.now() + input.delay_hours * 60 * 60 * 1000).toISOString();
    const lastInbound = input.contact.last_customer_inbound_at
      ? new Date(input.contact.last_customer_inbound_at).getTime()
      : 0;
    const withinWindow = Date.now() + input.delay_hours * 60 * 60 * 1000 - lastInbound < 24 * 60 * 60 * 1000;

    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb
        .from('follow_ups')
        .insert({
          contact_id: input.contact.id,
          campaign_id: input.campaign_id,
          attempt_number: input.attempt_number,
          max_attempts: input.max_attempts,
          scheduled_for: scheduledFor,
          message_preview: input.message_preview,
          status: 'scheduled',
          requires_template: !withinWindow,
        })
        .select()
        .single();
      if (error) throw new Error(error.message);
      await sb.from('contacts').update({ follow_up_status: 'scheduled' }).eq('id', input.contact.id);
      return {
        ...(data as FollowUpJob),
        contact_name: input.contact.full_name,
        contact_phone: input.contact.phone_e164,
      };
    }

    const job: FollowUpJob = {
      id: crypto.randomUUID(),
      contact_id: input.contact.id,
      contact_name: input.contact.full_name,
      contact_phone: input.contact.phone_e164,
      campaign_id: input.campaign_id,
      attempt_number: input.attempt_number,
      max_attempts: input.max_attempts,
      scheduled_for: scheduledFor,
      message_preview: input.message_preview,
      status: 'scheduled',
      requires_template: !withinWindow,
      error_message: null,
      sent_at: null,
      created_at: nowIso(),
    };
    this.localState.follow_ups.push(job);
    input.contact.follow_up_status = 'scheduled';
    this.saveLocal();
    return job;
  }

  async updateFollowUp(id: string, patch: Partial<FollowUpJob>): Promise<FollowUpJob | null> {
    const clean: Record<string, unknown> = { ...patch };
    delete clean.contact_name;
    delete clean.contact_phone;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from('follow_ups').update(clean).eq('id', id).select().maybeSingle();
      return (data as FollowUpJob) || null;
    }

    const f = this.localState.follow_ups.find((x) => x.id === id);
    if (!f) return null;
    Object.assign(f, clean);
    this.saveLocal();
    return f;
  }

  async cancelPendingFollowUps(
    contactId: string,
    reasonStatus: 'cancelled' | 'skipped_opted_out' = 'cancelled'
  ) {
    const sb = this.sb;
    if (sb) {
      await sb
        .from('follow_ups')
        .update({ status: reasonStatus })
        .eq('contact_id', contactId)
        .eq('status', 'scheduled');
      return;
    }
    for (const f of this.localState.follow_ups) {
      if (f.contact_id === contactId && f.status === 'scheduled') f.status = reasonStatus;
    }
    this.saveLocal();
  }

  // --- Webhook Deduplication ---
  async markWebhookEventProcessed(eventKey: string, eventType = 'webhook', payload: unknown = {}): Promise<boolean> {
    const sb = this.sb;
    if (sb) {
      const { error } = await sb.from('webhook_events').insert({
        event_key: eventKey,
        event_type: eventType,
        signature_valid: true,
        payload,
        processed: true,
        processed_at: nowIso(),
      });
      return !error;
    }

    if (this.localState.webhook_event_keys.includes(eventKey)) return false;
    this.localState.webhook_event_keys.push(eventKey);
    if (this.localState.webhook_event_keys.length > 5000) {
      this.localState.webhook_event_keys = this.localState.webhook_event_keys.slice(-2500);
    }
    this.saveLocal();
    return true;
  }

  // --- Dashboard Metrics ---
  async getDashboardMetrics(rangeDays?: number): Promise<DashboardMetrics> {
    const cacheKey = `dashboard_metrics:${rangeDays ?? 'all'}`;
    const cached = this.getCached<DashboardMetrics>(cacheKey);
    if (cached) return cached;

    const cutoff = rangeDays ? Date.now() - rangeDays * 24 * 60 * 60 * 1000 : 0;
    const sb = this.sb;
    const [allContacts, allMessages] = await Promise.all([
      this.getContacts(),
      sb
        ? sb
            .from('messages')
            .select('direction,delivery_status,created_at')
            .then(({ data }) => (data || []) as Message[])
        : Promise.resolve(this.localState.messages),
    ]);

    const contacts = allContacts.filter((c) => !cutoff || new Date(c.created_at).getTime() >= cutoff);
    const messages = allMessages.filter((m) => !cutoff || new Date(m.created_at).getTime() >= cutoff);

    const outbound = messages.filter((m) => m.direction === 'outbound');
    const inbound = messages.filter((m) => m.direction === 'inbound');

    const classificationCounts = new Map<LeadClassification, number>();
    for (const cat of LEAD_CLASSIFICATIONS) classificationCounts.set(cat, 0);
    for (const c of contacts) {
      classificationCounts.set(
        c.lead_classification,
        (classificationCounts.get(c.lead_classification) ?? 0) + 1
      );
    }

    const days = rangeDays && rangeDays <= 14 ? rangeDays : 7;
    const daily_series: DashboardMetrics['daily_series'] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      const dateStr = d.toISOString().slice(0, 10);
      const dayMessages = messages.filter((m) => m.created_at.startsWith(dateStr));
      daily_series.push({
        date: dateStr,
        sent: dayMessages.filter((m) => m.direction === 'outbound').length,
        delivered: dayMessages.filter(
          (m) =>
            m.direction === 'outbound' &&
            (m.delivery_status === 'delivered' || m.delivery_status === 'read')
        ).length,
        replies: dayMessages.filter((m) => m.direction === 'inbound').length,
      });
    }

    return this.setCached(
      cacheKey,
      {
        total_contacts: contacts.length,
        total_messages_sent: outbound.length,
        successfully_delivered: outbound.filter(
          (m) => m.delivery_status === 'delivered' || m.delivery_status === 'read'
        ).length,
        failed_messages: outbound.filter((m) => m.delivery_status === 'failed').length,
        total_replies: inbound.length,
        interested_customers: contacts.filter((c) =>
          [
            'Interested',
            'Wants Website',
            'Wants Mobile App',
            'Wants Software',
            'Wants Pricing',
            'Meeting Requested',
          ].includes(c.lead_classification)
        ).length,
        not_interested_customers: contacts.filter((c) => c.lead_classification === 'Not Interested').length,
        website_leads: contacts.filter(
          (c) =>
            c.lead_classification === 'Wants Website' ||
            c.service_interest.toLowerCase().includes('website') ||
            c.service_interest.toLowerCase().includes('web app')
        ).length,
        app_development_leads: contacts.filter(
          (c) =>
            c.lead_classification === 'Wants Mobile App' ||
            c.service_interest.toLowerCase().includes('mobile')
        ).length,
        software_development_leads: contacts.filter(
          (c) =>
            c.lead_classification === 'Wants Software' ||
            c.service_interest.toLowerCase().includes('software')
        ).length,
        no_response: contacts.filter((c) => c.lead_classification === 'No Response').length,
        opted_out_contacts: contacts.filter(
          (c) => c.consent_status === 'opted_out' || c.lead_classification === 'Opted Out'
        ).length,
        classification_breakdown: LEAD_CLASSIFICATIONS.map((category) => ({
          category,
          count: classificationCounts.get(category) ?? 0,
        })),
        daily_series,
      },
      15_000
    );
  }
}

export const crmStore = new CRMRepository();
