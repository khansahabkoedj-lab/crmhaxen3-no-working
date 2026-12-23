import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { parseCsvText, parseXlsxBuffer } from './server/xlsxParser.ts';
import { normalizeSmartPhone, smartParseRawText, smartParseTabularRows } from './server/smartContactParser.ts';
import { buildProjectZipBuffer } from './server/zipExport.ts';
import {
  safeEqual,
  signSessionToken,
  verifyMetaWebhookSignature,
  verifySessionToken,
  type SessionPayload,
} from './server/crypto.ts';
import {
  analyzeAndReplyToCustomerMessage,
  generateCampaignDrafts,
  generateSuggestedReply,
} from './server/gemini.ts';
import { testAIProviderConnection } from './server/aiProvider.ts';
import { generateWorkflowWithAI, runAICommander } from './server/aiCommander.ts';
import {
  UPLOADS_DIR,
  checkSupabaseConnection,
  crmStore,
  getSupabaseAdmin,
  isSupabaseAdminConfigured,
  isSupabaseConfigured,
} from './server/db.ts';
import {
  checkNumbersOnWhatsApp,
  disconnectWhatsAppSession,
  fetchWhatsAppContactProfile,
  getWhatsAppPeerInfo,
  getWhatsAppSessionStatus,
  initWhatsAppEngine,
  isWhatsAppConnected,
  markWhatsAppChatRead,
  requestWhatsAppPairingCode,
  resetWhatsAppSession,
  sendWhatsAppAudioMessage,
  sendWhatsAppMediaMessage,
  sendWhatsAppTextMessage,
  sendWhatsAppTyping,
  setContactProfileHandler,
  setInboundMessageHandler,
  setMessageStatusHandler,
  setPresenceUpdateHandler,
  subscribeToContactPresence,
  syncWaKnownPeersFromAuthDir,
} from './server/whatsapp.ts';
import {
  executeCampaignRun,
  processInboundWhatsAppMessage,
  runDueFollowUpsAndSchedules,
  startBackgroundWorker,
} from './server/worker.ts';
import { automationStore } from './server/automationStore.ts';
import {
  executeSingleWorkflow,
  runWorkflowForContacts,
  triggerNewContactWorkflows,
} from './server/workflowEngine.ts';
import type { ConsentStatus, Contact, ImportPreviewRow } from './src/types/crm.ts';

dotenv.config({ path: '.env.local' });
dotenv.config();

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      authUser?: SessionPayload;
    }
  }
}

const app = express();
app.set('trust proxy', 1);

// Preserve raw body for Meta X-Hub-Signature-256 verification
app.use(
  express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      (req as Request).rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Simple per-IP in-memory rate limiter for public auth/webhook endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMinute: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    if (bucket.count >= maxPerMinute) {
      return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    }
    bucket.count++;
    return next();
  };
}

// Auth Middleware: verifies signed session tokens OR live Supabase Auth JWTs
async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const token = authHeader.slice(7).trim();
    const session = verifySessionToken(token);
    if (session) {
      req.authUser = session;
      return next();
    }

    const supaProfile = await crmStore.verifySupabaseBearerToken(token);
    if (supaProfile) {
      req.authUser = {
        email: supaProfile.email,
        name: supaProfile.full_name,
        role: supaProfile.role,
        exp: Date.now() + 3600_000,
      };
      return next();
    }

    return res.status(401).json({ error: 'Invalid or expired session.' });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session.' });
  }
}

function getRequestBaseUrl(req: Request): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

async function readMediaBuffer(storagePath: string): Promise<Buffer | null> {
  const safeName = path.basename(storagePath);
  const diskPath = path.resolve(UPLOADS_DIR, safeName);
  if (diskPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(diskPath)) {
    return fs.readFileSync(diskPath);
  }
  const sb = getSupabaseAdmin();
  if (sb) {
    const { data, error } = await sb.storage.from('voice-media').download(safeName);
    if (!error && data) {
      return Buffer.from(await data.arrayBuffer());
    }
  }
  return null;
}

// Multer configuration for contact spreadsheets and audio files
const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 },
});

// E.164 normalization helper
function normalizeE164(raw: string): { e164: string; valid: boolean } {
  const trimmed = String(raw || '').trim();
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  const withPlus = cleaned.startsWith('+')
    ? cleaned
    : cleaned.startsWith('00')
      ? `+${cleaned.slice(2)}`
      : `+${cleaned}`;
  const valid = /^\+[1-9]\d{6,14}$/.test(withPlus);
  return { e164: withPlus, valid };
}

function normalizeConsent(raw: string | undefined): ConsentStatus {
  const v = String(raw || '').trim().toLowerCase();
  if (['yes', 'true', '1', 'opted_in', 'opted-in', 'opt_in', 'approved', 'consented'].includes(v)) {
    return 'opted_in';
  }
  if (['no', 'false', '0', 'opted_out', 'opted-out', 'opt_out', 'unsubscribed', 'stop'].includes(v)) {
    return 'opted_out';
  }
  return 'pending';
}

// SSRF protection for external contact file URLs
function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP and HTTPS contact file URLs are supported.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Localhost and internal network URLs are blocked.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP addresses are blocked.');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  for (const addr of resolved) {
    if (isPrivateIp(addr.address)) {
      throw new Error('URL resolves to a restricted private network address.');
    }
  }
  return parsed;
}

async function parseTabularRows(rows: Record<string, unknown>[]): Promise<ImportPreviewRow[]> {
  const allContacts = await crmStore.getContacts();
  const existingPhones = new Set(allContacts.map((c) => c.phone_e164));
  const seenInBatch = new Set<string>();

  return rows
    .map((row, idx): ImportPreviewRow | null => {
      const normalizedEntries = Object.entries(row).reduce<Record<string, string>>((acc, [k, v]) => {
        acc[k.trim().toLowerCase().replace(/[^a-z0-9]/g, '')] = String(v ?? '').trim();
        return acc;
      }, {});

      const phoneRaw =
        normalizedEntries.whatsappnumber ||
        normalizedEntries.whatsapp ||
        normalizedEntries.phone ||
        normalizedEntries.phonenumber ||
        normalizedEntries.mobile ||
        normalizedEntries.number ||
        Object.values(normalizedEntries).find((val) => /\d{7,15}/.test(val.replace(/\D/g, ''))) ||
        '';

      if (!phoneRaw) return null;

      const { e164, valid } = normalizeE164(phoneRaw);
      const isDup = existingPhones.has(e164) || seenInBatch.has(e164);
      if (valid) seenInBatch.add(e164);

      const fullName =
        normalizedEntries.customername ||
        normalizedEntries.fullname ||
        normalizedEntries.name ||
        normalizedEntries.contact ||
        e164;

      const email = normalizedEntries.email || normalizedEntries.emailaddress || '';
      const company = normalizedEntries.company || normalizedEntries.organization || '';
      const serviceInterest =
        normalizedEntries.serviceinterest ||
        normalizedEntries.service ||
        normalizedEntries.interest ||
        'Website Development';
      const consent = normalizeConsent(
        normalizedEntries.consentstatus || normalizedEntries.consent || normalizedEntries.optin
      );
      const notes = normalizedEntries.customnotes || normalizedEntries.notes || '';

      return {
        row_index: idx + 1,
        full_name: fullName,
        phone_raw: phoneRaw,
        phone_e164: e164,
        email,
        company,
        service_interest: serviceInterest,
        consent_status: consent,
        notes,
        is_valid_e164: valid,
        is_duplicate: isDup,
        approved: valid && !isDup,
        error: !valid
          ? 'Invalid E.164 phone number (expected +[country][number])'
          : isDup
            ? 'Duplicate phone number'
            : null,
      };
    })
    .filter((r): r is ImportPreviewRow => r !== null);
}

// ============================================================================
// PUBLIC HEALTH & META WEBHOOK ROUTES
// ============================================================================

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    supabase: isSupabaseConfigured(),
    service_role: isSupabaseAdminConfigured(),
  });
});

// ============================================================================
// WHATSAPP BAILEYS ENGINE STATUS, QR & PAIRING CODE ROUTES
// ============================================================================
app.get('/api/status', (_req, res) => {
  res.json(getWhatsAppSessionStatus());
});

app.post(
  '/api/reset-qr',
  requireAuth,
  asyncHandler(async (req, res) => {
    const status = await resetWhatsAppSession();
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: 'Reset WhatsApp session and generated fresh QR code',
      entity_type: 'whatsapp_session',
      severity: 'info',
    });
    res.json(status);
  })
);

app.post(
  '/api/whatsapp/pairing-code',
  requireAuth,
  asyncHandler(async (req, res) => {
    const phone = String(req.body?.phone || '').trim();
    const result = await requestWhatsAppPairingCode(phone);
    if (!result.ok) return res.status(400).json(result);
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Requested WhatsApp 8-digit pairing code for ${phone}`,
      entity_type: 'whatsapp_session',
      severity: 'info',
    });
    return res.json(result);
  })
);

app.post(
  '/api/whatsapp/disconnect',
  requireAuth,
  asyncHandler(async (req, res) => {
    const status = await disconnectWhatsAppSession();
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: 'Disconnected WhatsApp linked device',
      entity_type: 'whatsapp_session',
      severity: 'warning',
    });
    res.json(status);
  })
);

// ============================================================================
// AUTHENTICATION ROUTES (SUPABASE AUTH + ADMIN WORKSPACE)
// ============================================================================

app.get(
  '/api/auth/status',
  asyncHandler(async (_req, res) => {
    const status = await crmStore.getAuthStatus();
    res.json(status);
  })
);

app.post(
  '/api/auth/setup',
  rateLimit(15),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      full_name: z.string().min(2).max(80),
      password: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Provide a valid email, full name, and password (8+ chars).' });
    }
    try {
      const { user } = await crmStore.claimAdmin(
        parsed.data.email,
        parsed.data.full_name,
        parsed.data.password
      );
      const token = signSessionToken({
        email: user.email,
        name: user.full_name,
        role: 'admin',
      });
      return res.json({ token, user });
    } catch (err) {
      return res.status(409).json({ error: err instanceof Error ? err.message : 'Setup conflict.' });
    }
  })
);

app.post(
  '/api/auth/login',
  rateLimit(20),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().min(1),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const result = await crmStore.verifyAdminLogin(parsed.data.email, parsed.data.password);
    if (!result) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const token = signSessionToken({
      email: result.user.email,
      name: result.user.full_name,
      role: result.user.role,
    });
    return res.json({ token, user: result.user });
  })
);

app.get('/api/auth/me', requireAuth, (req, res) => {
  const u = req.authUser!;
  return res.json({
    user: {
      id: u.email,
      email: u.email,
      full_name: u.name,
      role: u.role,
      is_active: true,
      created_at: new Date().toISOString(),
    },
  });
});

// ============================================================================
// PROTECTED CRM ROUTES
// ============================================================================

app.get(
  '/api/dashboard/metrics',
  requireAuth,
  asyncHandler(async (req, res) => {
    const daysParam = Number(req.query.days || 0);
    const rangeDays = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : undefined;
    res.json(await crmStore.getDashboardMetrics(rangeDays));
  })
);

// --- WhatsApp Session Status & Outbound Test ---
app.get(
  '/api/whatsapp/settings',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const s = getWhatsAppSessionStatus();
    res.json({
      has_access_token: false,
      token_last4: '',
      has_app_secret: false,
      app_secret_last4: '',
      phone_number_id: s.phoneNumber || '',
      waba_id: '',
      app_id: '',
      webhook_verify_token: '',
      webhook_callback_url: '',
      connection_status: s.connected ? 'connected' : s.lastError ? 'error' : 'disconnected',
      connected_phone_number: s.phoneNumber,
      verified_name: s.userName,
      last_verified_at: s.connected ? s.updatedAt : null,
      last_error: s.lastError,
      updated_at: s.updatedAt,
    });
  })
);

app.post(
  '/api/whatsapp/test-message',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      to_phone: z.string().min(6),
      message: z.string().min(1).max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid phone number and message required.' });

    const { e164, valid } = normalizeE164(parsed.data.to_phone);
    if (!valid) return res.status(400).json({ error: 'Phone number must be valid international E.164 format.' });

    const result = await sendWhatsAppTextMessage({
      toE164: e164,
      body: parsed.data.message,
    });

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: result.ok ? `Sent test WhatsApp message to ${e164}` : `Test message to ${e164} failed`,
      entity_type: 'whatsapp',
      severity: result.ok ? 'success' : 'error',
      details: { meta_message_id: result.meta_message_id, error: result.error },
    });

    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  })
);

// --- AI Agent Control Center ---
app.get(
  '/api/ai/settings',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getAIAgentSettings());
  })
);

app.put(
  '/api/ai/settings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateAIAgentSettings(req.body);
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Updated AI Agent configuration (Active: ${updated.is_active}, Paused: ${updated.is_paused})`,
      entity_type: 'ai_agent',
      severity: 'info',
    });
    res.json(updated);
  })
);

app.post(
  '/api/ai/test-reply',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      customer_name: z.string().default('Test Customer'),
      service_interest: z.string().default('Website Development'),
      incoming_message: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Incoming message text is required.' });

    try {
      const agentSettings = await crmStore.getAIAgentSettings();
      const dummyContact: Contact = {
        id: 'sandbox',
        full_name: parsed.data.customer_name,
        phone_e164: '+10000000000',
        email: '',
        company: '',
        service_interest: parsed.data.service_interest,
        consent_status: 'opted_in',
        lead_classification: 'No Response',
        lead_status: 'new',
        follow_up_status: 'none',
        follow_up_attempts: 0,
        last_message_text: null,
        last_message_at: null,
        last_reply_text: null,
        last_reply_at: null,
        last_customer_inbound_at: null,
        assigned_agent_id: null,
        ai_paused: false,
        notes: '',
        source: 'sandbox',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const result = await analyzeAndReplyToCustomerMessage({
        agentSettings,
        contact: dummyContact,
        incomingText: parsed.data.incoming_message,
        history: [],
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Gemini test failed.' });
    }
  })
);

app.post(
  '/api/ai/suggest-reply',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      conversation_id: z.string().min(1),
      hint: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Conversation ID is required.' });

    const convs = await crmStore.getConversationsWithDetails();
    const conv = convs.find((c) => c.id === parsed.data.conversation_id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    try {
      const [history, agentSettings] = await Promise.all([
        crmStore.getMessagesForConversation(conv.id),
        crmStore.getAIAgentSettings(),
      ]);
      const suggestion = await generateSuggestedReply({
        agentSettings,
        contact: conv.contact,
        history,
        adminHint: parsed.data.hint,
      });
      return res.json({ suggestion });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to draft reply.' });
    }
  })
);

// --- Contacts & Import System ---
app.get(
  '/api/contacts',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const [contacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts(),
    ]);
    const enriched = contacts.map((c) => {
      const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
      const waPeer = getWhatsAppPeerInfo(c.phone_e164);
      return {
        ...c,
        outbound_message_count: counts.outbound,
        inbound_message_count: counts.inbound,
        total_message_count: counts.total,
        never_messaged: counts.outbound === 0 && !c.last_message_at,
        in_wa_account: waPeer.in_wa_account,
        wa_has_chat: waPeer.wa_has_chat,
        wa_has_messages: waPeer.wa_has_messages,
        wa_saved_name: waPeer.wa_saved_name || c.whatsapp_name || null,
      };
    });
    res.json(enriched);
  })
);

app.post(
  '/api/contacts/check-whatsapp',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const rawPhones = Array.isArray(req.body?.phones) ? (req.body.phones as string[]) : [];
    const list = rawPhone ? [rawPhone] : rawPhones;
    if (list.length === 0) {
      return res.status(400).json({ error: 'Provide phone or phones array.' });
    }
    const defaultCc = String(req.body?.default_country_code ?? '92').replace(/\D/g, '') || '92';
    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts(),
    ]);
    const byPhone = new Map(allContacts.map((c) => [c.phone_e164, c]));

    const normalizedList = list.map((p) => ({ raw: p, ...normalizeSmartPhone(p, defaultCc) }));
    const validE164s = normalizedList.filter((x) => x.valid).map((x) => x.e164);
    const waChecks = validE164s.length > 0 ? await checkNumbersOnWhatsApp(validE164s) : {};

    const results = normalizedList.map((item) => {
      const existing = item.valid ? byPhone.get(item.e164) || null : null;
      const counts = existing ? msgCounts[existing.id] || { outbound: 0, inbound: 0, total: 0 } : null;
      const wa = item.valid
        ? waChecks[item.e164] || {
            ...getWhatsAppPeerInfo(item.e164),
            registered_on_wa: null,
          }
        : {
            in_wa_account: false,
            wa_has_chat: false,
            wa_has_messages: false,
            wa_saved_name: null,
            registered_on_wa: null,
          };
      return {
        phone_raw: item.raw,
        phone_e164: item.e164,
        valid: item.valid,
        already_in_crm: Boolean(existing),
        crm_contact_name: existing?.full_name || null,
        crm_messaged: Boolean(existing && ((counts?.outbound || 0) > 0 || existing.last_message_at)),
        whatsapp_connected: isWhatsAppConnected(),
        ...wa,
      };
    });

    return res.json(rawPhone ? results[0] : { results });
  })
);

app.post(
  '/api/contacts/bulk-send',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!isWhatsAppConnected()) {
      return res.status(400).json({ error: 'WhatsApp is not connected. Please link WhatsApp first.' });
    }
    const messageText = String(req.body?.message_text || '').trim();
    const voiceMediaId = String(req.body?.voice_media_id || '').trim();
    const attachmentMediaId = String(req.body?.attachment_media_id || '').trim();
    const attachmentCaption = String(req.body?.attachment_caption || '').trim();
    const contactIds = Array.isArray(req.body?.contact_ids) ? (req.body.contact_ids as string[]) : [];
    const onlyNeverMessaged = Boolean(req.body?.only_never_messaged);
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    const category = String(req.body?.category || '').trim().toLowerCase();
    const limit = Number(req.body?.limit || 0);
    const staggerSeconds = Math.max(3, Math.min(60, Number(req.body?.stagger_seconds ?? 6)));

    if (!messageText && !voiceMediaId && !attachmentMediaId) {
      return res.status(400).json({ error: 'Provide a text message, a voice note, or a media file to send.' });
    }

    syncWaKnownPeersFromAuthDir(true);
    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts(),
    ]);

    let skippedOnWhatsApp = 0;
    let targets = allContacts.filter((c) => {
      if (c.consent_status === 'opted_out') return false;
      if (contactIds.length > 0 && !contactIds.includes(c.id)) return false;
      if (category && category !== 'all' && !c.service_interest.toLowerCase().includes(category)) return false;
      if (skipExistingWhatsApp && getWhatsAppPeerInfo(c.phone_e164).in_wa_account) {
        skippedOnWhatsApp++;
        return false;
      }
      if (onlyNeverMessaged) {
        const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
        if (counts.outbound > 0 || Boolean(c.last_message_at)) return false;
      }
      return true;
    });

    if (limit > 0 && targets.length > limit) {
      targets = targets.slice(0, limit);
    }

    if (targets.length === 0) {
      return res.status(400).json({
        error:
          skippedOnWhatsApp > 0
            ? `No eligible contacts left — ${skippedOnWhatsApp} contact(s) were skipped because they are already on your WhatsApp.`
            : 'No eligible contacts matched your selection.',
      });
    }

    const voiceFile = voiceMediaId ? await crmStore.getMediaFileById(voiceMediaId) : null;
    const attachFile = attachmentMediaId ? await crmStore.getMediaFileById(attachmentMediaId) : null;
    if (voiceMediaId && !voiceFile) {
      return res.status(404).json({ error: 'Selected voice note was not found in Media Library.' });
    }
    if (attachmentMediaId && !attachFile) {
      return res.status(404).json({ error: 'Selected media file was not found in Media Library.' });
    }

    const renderTemplate = (tpl: string, c: Contact) =>
      tpl
        .replace(/\{\{\s*name\s*\}\}/gi, c.full_name || 'there')
        .replace(/\{\{\s*company\s*\}\}/gi, c.company || '')
        .replace(/\{\{\s*service\s*\}\}/gi, c.service_interest || '')
        .replace(/\{\{\s*phone\s*\}\}/gi, c.phone_e164 || '')
        .trim();

    const actorName = req.authUser!.name;

    // Non-blocking background execution with anti-ban stagger + random jitter
    void (async () => {
      for (let i = 0; i < targets.length; i++) {
        const c = targets[i];
        if (i > 0) {
          const jitterMs = Math.floor(Math.random() * 3000);
          await new Promise((r) => setTimeout(r, staggerSeconds * 1000 + jitterMs));
        }
        try {
          const conv = await crmStore.ensureConversation(c.id);

          if (messageText) {
            const body = renderTemplate(messageText, c);
            await sendWhatsAppTyping(c.phone_e164, true).catch(() => {});
            await new Promise((r) => setTimeout(r, 900));
            const sent = await sendWhatsAppTextMessage({ toE164: c.phone_e164, body });
            await sendWhatsAppTyping(c.phone_e164, false).catch(() => {});
            await crmStore.addMessage({
              conversation_id: conv.id,
              contact_id: c.id,
              campaign_id: null,
              meta_message_id: sent.meta_message_id || null,
              direction: 'outbound',
              sender_type: 'human_admin',
              message_type: 'text',
              body,
              media_file_id: null,
              media_url: null,
              meta_media_id: null,
              delivery_status: sent.ok ? 'sent' : 'failed',
              error_reason: sent.ok ? null : sent.error || 'Failed to send',
              classification: null,
              ai_model_used: 'bulk-broadcast',
            });
          }

          if (voiceFile) {
            const diskPath = path.join(UPLOADS_DIR, voiceFile.file_name);
            if (fs.existsSync(diskPath)) {
              const buffer = fs.readFileSync(diskPath);
              const sent = await sendWhatsAppAudioMessage({
                toE164: c.phone_e164,
                buffer,
                mimetype: voiceFile.mime_type || 'audio/mp4',
                ptt: true,
              });
              await crmStore.addMessage({
                conversation_id: conv.id,
                contact_id: c.id,
                campaign_id: null,
                meta_message_id: sent.meta_message_id || null,
                direction: 'outbound',
                sender_type: 'human_admin',
                message_type: 'audio',
                body: `[Voice Note: ${voiceFile.title}]`,
                media_file_id: voiceFile.id,
                media_url: voiceFile.public_url,
                meta_media_id: null,
                delivery_status: sent.ok ? 'sent' : 'failed',
                error_reason: sent.ok ? null : sent.error || 'Failed to send voice note',
                classification: null,
                ai_model_used: 'bulk-broadcast',
              });
            }
          }

          if (attachFile) {
            const diskPath = path.join(UPLOADS_DIR, attachFile.file_name);
            if (fs.existsSync(diskPath)) {
              const buffer = fs.readFileSync(diskPath);
              const caption = attachmentCaption ? renderTemplate(attachmentCaption, c) : '';
              const mType = attachFile.mime_type.startsWith('image/')
                ? 'image'
                : attachFile.mime_type.startsWith('video/')
                  ? 'video'
                  : attachFile.mime_type.startsWith('audio/')
                    ? 'audio'
                    : 'document';
              const sent = await sendWhatsAppMediaMessage({
                toE164: c.phone_e164,
                mediaType: mType,
                buffer,
                mimetype: attachFile.mime_type || 'application/octet-stream',
                fileName: attachFile.file_name,
                caption: caption || undefined,
              });
              await crmStore.addMessage({
                conversation_id: conv.id,
                contact_id: c.id,
                campaign_id: null,
                meta_message_id: sent.meta_message_id || null,
                direction: 'outbound',
                sender_type: 'human_admin',
                message_type: mType,
                body: caption || `[${mType.toUpperCase()}: ${attachFile.title}]`,
                media_file_id: attachFile.id,
                media_url: attachFile.public_url,
                meta_media_id: null,
                delivery_status: sent.ok ? 'sent' : 'failed',
                error_reason: sent.ok ? null : sent.error || 'Failed to send media',
                classification: null,
                ai_model_used: 'bulk-broadcast',
              });
            }
          }
        } catch {
          // Continue with remaining contacts
        }
      }
      await crmStore.logActivity({
        actor_name: actorName,
        action: `Completed bulk broadcast to ${targets.length} contact(s)`,
        entity_type: 'contact_broadcast',
        severity: 'success',
      });
    })();

    await crmStore.logActivity({
      actor_name: actorName,
      action: `Started bulk WhatsApp broadcast to ${targets.length} contact(s)${onlyNeverMessaged ? ' (unmessaged only)' : ''} (~${staggerSeconds}s gap)`,
      entity_type: 'contact_broadcast',
      severity: 'info',
    });

    return res.json({
      ok: true,
      queued: targets.length,
      stagger_seconds: staggerSeconds,
    });
  })
);

app.post(
  '/api/contacts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      full_name: z.string().min(1),
      phone: z.string().min(6),
      email: z.string().optional(),
      company: z.string().optional(),
      service_interest: z.string().optional(),
      consent_status: z.enum(['opted_in', 'pending', 'opted_out']).default('opted_in'),
      notes: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid name and phone number required.' });

    const { e164, valid } = normalizeSmartPhone(parsed.data.phone, '92');
    if (!valid) {
      return res.status(400).json({
        error: 'Invalid phone number (use 03xx-xxxxxxx or +923xxxxxxxxx).',
      });
    }

    const waCheckMap = await checkNumbersOnWhatsApp([e164]);
    const waCheck = waCheckMap[e164] || {
      ...getWhatsAppPeerInfo(e164),
      registered_on_wa: null,
    };

    // Block adding contacts that already exist on the user's WhatsApp (so they are never added, messaged, or shown in chat)
    if (waCheck.in_wa_account && req.body?.force_add_existing_whatsapp !== true) {
      return res.status(409).json({
        error: `Ye number pehle se aap ke WhatsApp par maujood hai${waCheck.wa_saved_name ? ` (${waCheck.wa_saved_name})` : ''} — is liye list mein add nahi kiya gaya aur na hi koi message bheja gaya.`,
        already_on_whatsapp: true,
        whatsapp_check: waCheck,
      });
    }

    const { contact, created } = await crmStore.upsertContact({
      full_name: parsed.data.full_name,
      phone_e164: e164,
      email: parsed.data.email,
      company: parsed.data.company,
      service_interest: parsed.data.service_interest,
      consent_status: parsed.data.consent_status,
      notes: parsed.data.notes,
      source: 'manual',
    });

    let workflowTrigger = { workflowsFound: 0, contactsQueued: 0 };
    if (created) {
      workflowTrigger = triggerNewContactWorkflows([contact], 'contact_added');
    }

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `${created ? 'Added' : 'Updated'} contact ${contact.full_name} (${contact.phone_e164})${waCheck.in_wa_account ? ' [Already on WhatsApp]' : ''}`,
      entity_type: 'contact',
      entity_id: contact.id,
      severity: 'info',
    });
    res.json({
      contact: {
        ...contact,
        in_wa_account: waCheck.in_wa_account,
        wa_has_chat: waCheck.wa_has_chat,
        wa_has_messages: waCheck.wa_has_messages,
        wa_saved_name: waCheck.wa_saved_name,
      },
      created,
      workflows_triggered: workflowTrigger.workflowsFound,
      whatsapp_check: waCheck,
    });
  })
);

app.patch(
  '/api/contacts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateContact(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Contact not found.' });
    res.json(updated);
  })
);

app.post(
  '/api/contacts/:id/sync-profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    const contact = await crmStore.getContactById(String(req.params.id));
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });
    if (!isWhatsAppConnected()) {
      return res.status(400).json({ error: 'WhatsApp is not linked yet.' });
    }
    const syncRes = await fetchWhatsAppContactProfile(contact.phone_e164);
    void subscribeToContactPresence(contact.phone_e164);
    const refreshed = (await crmStore.getContactById(contact.id)) || contact;
    return res.json({ ok: syncRes.ok, contact: refreshed });
  })
);

app.delete(
  '/api/contacts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = await crmStore.deleteContact(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Contact not found.' });
    res.json({ ok: true });
  })
);

async function parseSpreadsheetBuffer(buf: Buffer, ext: string): Promise<Record<string, unknown>[]> {
  if (ext === '.csv') {
    return parseCsvText(buf.toString('utf8'));
  }
  return parseXlsxBuffer(buf);
}

app.post(
  '/api/contacts/parse',
  requireAuth,
  uploadMemory.single('file'),
  asyncHandler(async (req, res) => {
    try {
      let fileName = 'manual-entry';
      let fileType = 'manual';
      let storagePath: string | undefined;
      let sourceUrl: string | undefined;

      const rawUseAi = req.body?.use_ai;
      const useAI = rawUseAi === undefined ? true : String(rawUseAi) !== 'false';
      const defaultCountryCode = String(req.body?.default_country_code ?? '92').replace(/\D/g, '');
      const defaultCategory = String(req.body?.default_category || '').trim() || 'General Lead';

      const allContacts = await crmStore.getContacts();
      const existingPhones = new Set(allContacts.map((c) => c.phone_e164));

      const parseOpts = {
        useAI,
        defaultCountryCode,
        defaultCategory,
        existingPhones,
      };

      let parsedResult;

      if (req.file) {
        const ext = path.extname(req.file.originalname).toLowerCase();
        fileName = req.file.originalname;
        fileType = ext.replace('.', '') || 'file';

        const sb = getSupabaseAdmin();
        if (sb) {
          const safeKey = `${crypto.randomUUID()}${ext.replace(/[^a-zA-Z0-9.]/g, '')}`;
          const { error: upErr } = await sb.storage
            .from('contact-imports')
            .upload(safeKey, req.file.buffer, {
              contentType: req.file.mimetype || 'application/octet-stream',
              upsert: true,
            });
          if (!upErr) storagePath = safeKey;
        }

        if (['.txt', '.md', '.log', '.vcf', '.json'].includes(ext) || !ext) {
          const text = req.file.buffer.toString('utf8');
          parsedResult = await smartParseRawText(text, parseOpts);
        } else if (ext === '.tsv') {
          const text = req.file.buffer.toString('utf8');
          const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
          if (lines.length >= 2) {
            const headers = lines[0].split('\t').map((h) => h.trim());
            const records = lines.slice(1).map((line) => {
              const cells = line.split('\t');
              const obj: Record<string, unknown> = {};
              headers.forEach((h, i) => {
                obj[h || `col_${i}`] = (cells[i] || '').trim();
              });
              return obj;
            });
            parsedResult = await smartParseTabularRows(records, parseOpts);
          } else {
            parsedResult = await smartParseRawText(text, parseOpts);
          }
        } else if (ext === '.csv') {
          const text = req.file.buffer.toString('utf8');
          const csvRows = parseCsvText(text);
          parsedResult = await smartParseTabularRows(csvRows, parseOpts);
        } else {
          const xlsxRows = await parseSpreadsheetBuffer(req.file.buffer, ext);
          parsedResult = await smartParseTabularRows(xlsxRows, parseOpts);
        }
      } else if (req.body.file_url) {
        const url = await assertSafeExternalUrl(String(req.body.file_url));
        sourceUrl = url.toString();
        fileName = path.basename(url.pathname) || 'remote-import.csv';
        const resp = await fetch(sourceUrl, { signal: AbortSignal.timeout(12_000) });
        if (!resp.ok) return res.status(400).json({ error: `Unable to fetch URL (HTTP ${resp.status}).` });
        const buf = Buffer.from(await resp.arrayBuffer());
        const urlExt = path.extname(url.pathname).toLowerCase() || '.csv';
        fileType = urlExt.replace('.', '') || 'csv';
        if (['.txt', '.vcf', '.json', '.md'].includes(urlExt)) {
          parsedResult = await smartParseRawText(buf.toString('utf8'), parseOpts);
        } else {
          const rows = await parseSpreadsheetBuffer(buf, urlExt);
          parsedResult = await smartParseTabularRows(rows, parseOpts);
        }
      } else if (req.body.manual_lines) {
        const rawText = String(req.body.manual_lines);
        parsedResult = await smartParseRawText(rawText, parseOpts);
      } else {
        return res.status(400).json({ error: 'Upload a file, paste any text/contacts, or provide a valid URL.' });
      }

      const validPhones = parsedResult.rows
        .filter((r) => r.is_valid_e164 && r.phone_e164)
        .map((r) => r.phone_e164);
      const [msgCounts, waCheckMap] = await Promise.all([
        crmStore.getContactMessageCounts(),
        validPhones.length > 0 ? checkNumbersOnWhatsApp(validPhones) : Promise.resolve({} as Awaited<ReturnType<typeof checkNumbersOnWhatsApp>>),
      ]);
      const crmByPhone = new Map(allContacts.map((c) => [c.phone_e164, c]));

      const preview = parsedResult.rows.map((r) => {
        const wa = r.is_valid_e164 && r.phone_e164 ? waCheckMap[r.phone_e164] : undefined;
        const existingCrm = r.is_valid_e164 && r.phone_e164 ? crmByPhone.get(r.phone_e164) : undefined;
        const existingCounts = existingCrm ? msgCounts[existingCrm.id] : undefined;
        const hasPriorCrmChat = Boolean(existingCrm && ((existingCounts?.total || 0) > 0 || existingCrm.last_message_at));
        const alreadyOnWa = Boolean(wa?.in_wa_account || hasPriorCrmChat);
        return {
          ...r,
          // Never auto-select numbers that already exist on user's WhatsApp or have prior chat history
          approved: alreadyOnWa ? false : r.approved,
          in_wa_account: alreadyOnWa,
          wa_has_chat: Boolean(wa?.wa_has_chat || hasPriorCrmChat),
          wa_has_messages: Boolean(wa?.wa_has_messages || hasPriorCrmChat),
          wa_saved_name: wa?.wa_saved_name || existingCrm?.whatsapp_name || null,
          registered_on_wa: wa ? wa.registered_on_wa : null,
        };
      });

      const validCount = preview.filter((r) => r.is_valid_e164 && !r.is_duplicate && !r.in_wa_account).length;
      const dupCount = preview.filter((r) => r.is_duplicate).length;
      const invalidCount = preview.filter((r) => !r.is_valid_e164).length;
      const onWaAccountCount = preview.filter((r) => r.in_wa_account).length;

      await crmStore.recordUploadedFile({
        file_name: fileName,
        file_type: fileType,
        storage_path: storagePath,
        source_url: sourceUrl,
        total_rows: preview.length,
        valid_rows: validCount,
        duplicate_rows: dupCount,
        invalid_rows: invalidCount,
      });

      return res.json({
        total: preview.length,
        valid_count: validCount,
        duplicate_count: dupCount,
        invalid_count: invalidCount,
        on_whatsapp_account_count: onWaAccountCount,
        whatsapp_connected: isWhatsAppConnected(),
        rows: preview,
        meta: parsedResult.meta,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse contact file.' });
    }
  })
);

app.post(
  '/api/contacts/commit',
  requireAuth,
  asyncHandler(async (req, res) => {
    syncWaKnownPeersFromAuthDir(true);
    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as ImportPreviewRow[]) : [];
    const defaultCountryCode = String(req.body?.default_country_code ?? '92').replace(/\D/g, '');
    const triggerWorkflows = req.body?.trigger_workflows !== false;
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    let imported = 0;
    let skipped = 0;
    let skippedOnWhatsApp = 0;
    const savedContacts: Contact[] = [];

    for (const row of rows) {
      if (!row.approved) {
        if (row.in_wa_account) skippedOnWhatsApp++;
        skipped++;
        continue;
      }
      const norm = normalizeSmartPhone(row.phone_e164 || row.phone_raw, defaultCountryCode);
      if (!norm.valid) {
        skipped++;
        continue;
      }
      // Hard guard: never import, message, or open chat for numbers already on user's WhatsApp
      if (skipExistingWhatsApp && (row.in_wa_account || getWhatsAppPeerInfo(norm.e164).in_wa_account)) {
        skipped++;
        skippedOnWhatsApp++;
        continue;
      }
      const up = await crmStore.upsertContact({
        full_name: String(row.full_name || '').trim() || norm.e164,
        phone_e164: norm.e164,
        email: String(row.email || '').trim(),
        company: String(row.company || '').trim(),
        service_interest: String(row.service_interest || '').trim() || 'General Lead',
        consent_status: row.consent_status || 'opted_in',
        notes: String(row.notes || '').trim(),
        source: 'import',
      });
      savedContacts.push(up.contact);
      imported++;
    }

    let workflowTrigger = { workflowsFound: 0, contactsQueued: 0 };
    if (triggerWorkflows && savedContacts.length > 0) {
      workflowTrigger = triggerNewContactWorkflows(savedContacts, 'contact_import', 6);
    }

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Imported ${imported} contacts (${skipped} skipped${skippedOnWhatsApp > 0 ? `, ${skippedOnWhatsApp} already on WhatsApp` : ''})${workflowTrigger.contactsQueued > 0 ? ` · Auto-triggered ${workflowTrigger.workflowsFound} workflow(s)` : ''}`,
      entity_type: 'contact_import',
      severity: 'success',
    });

    res.json({
      imported,
      skipped,
      skipped_on_whatsapp: skippedOnWhatsApp,
      workflows_triggered: workflowTrigger.workflowsFound,
      contacts_queued: workflowTrigger.contactsQueued,
    });
  })
);

app.get(
  '/api/contacts/export',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const contacts = await crmStore.getContacts();
    const headers = [
      'Name',
      'Phone (E.164)',
      'Email',
      'Company',
      'Service Interest',
      'Consent Status',
      'Lead Classification',
      'Lead Status',
      'Follow-up Status',
      'Notes',
    ];
    const escapeCsv = (val: string) => `"${String(val || '').replace(/"/g, '""')}"`;
    const csvRows = [
      headers.join(','),
      ...contacts.map((c) =>
        [
          c.full_name,
          c.phone_e164,
          c.email,
          c.company,
          c.service_interest,
          c.consent_status,
          c.lead_classification,
          c.lead_status,
          c.follow_up_status,
          c.notes,
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="relaypulse-contacts.csv"');
    res.send(csvRows.join('\n'));
  })
);

// --- Campaigns ---
app.get(
  '/api/campaigns',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getCampaigns());
  })
);

app.get(
  '/api/campaigns/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const camp = await crmStore.getCampaignById(String(req.params.id));
    if (!camp) return res.status(404).json({ error: 'Campaign not found.' });
    const items = await crmStore.getCampaignContacts(camp.id);
    res.json({ campaign: camp, contacts: items });
  })
);

app.post(
  '/api/campaigns/draft',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      natural_language_prompt: z.string().min(3),
      objective: z.string().min(2),
      target_audience: z.string().default('All Opted-In Contacts'),
      ai_instructions: z.string().default(''),
      custom_message_template: z.string().optional(),
      contact_ids: z.array(z.string()).optional(),
      max_contacts: z.number().int().min(1).max(500).default(50),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Campaign prompt and objective are required.' });

    const allContacts = (await crmStore.getContacts()).filter((c) => c.consent_status === 'opted_in');
    const selected =
      parsed.data.contact_ids && parsed.data.contact_ids.length > 0
        ? allContacts.filter((c) => parsed.data.contact_ids!.includes(c.id))
        : allContacts;

    const targetContacts = selected.slice(0, parsed.data.max_contacts);
    if (targetContacts.length === 0) {
      return res.status(400).json({
        error: 'No opted-in contacts available. Import or approve opted-in contacts before creating a campaign.',
      });
    }

    try {
      const generated = await generateCampaignDrafts({
        agentSettings: await crmStore.getAIAgentSettings(),
        naturalLanguagePrompt: parsed.data.natural_language_prompt,
        objective: parsed.data.objective,
        targetAudience: parsed.data.target_audience,
        aiInstructions: parsed.data.ai_instructions,
        customMessageTemplate: parsed.data.custom_message_template,
        contacts: targetContacts,
      });
      return res.json({ ...generated, target_contacts: targetContacts });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate AI campaign drafts.' });
    }
  })
);

app.post(
  '/api/campaigns',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().default(''),
      objective: z.string().min(2),
      natural_language_prompt: z.string().min(2),
      target_audience: z.string().default('All Opted-In Contacts'),
      message_type: z.enum(['text', 'voice', 'template']).default('text'),
      custom_message_template: z.string().default(''),
      media_file_id: z.string().nullable().default(null),
      template_name: z.string().default(''),
      template_language: z.string().default('en_US'),
      ai_instructions: z.string().default(''),
      max_contacts: z.number().int().min(1).max(1000).default(100),
      daily_limit: z.number().int().min(1).max(2000).default(250),
      follow_up_enabled: z.boolean().default(true),
      follow_up_interval_hours: z.number().int().min(1).max(168).default(24),
      max_follow_ups: z.number().int().min(1).max(5).default(3),
      scheduled_at: z.string().nullable().default(null),
      approve_now: z.boolean().default(false),
      drafts: z.array(z.object({ contact_id: z.string(), generated_message: z.string() })).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid campaign configuration or missing drafts.' });

    const d = parsed.data;
    const campaign = await crmStore.createCampaign(
      {
        name: d.name,
        description: d.description,
        objective: d.objective,
        natural_language_prompt: d.natural_language_prompt,
        target_audience: d.target_audience,
        message_type: d.message_type,
        custom_message_template: d.custom_message_template,
        media_file_id: d.media_file_id,
        template_name: d.template_name,
        template_language: d.template_language,
        ai_instructions: d.ai_instructions,
        max_contacts: d.max_contacts,
        daily_limit: d.daily_limit,
        follow_up_enabled: d.follow_up_enabled,
        follow_up_interval_hours: d.follow_up_interval_hours,
        max_follow_ups: d.max_follow_ups,
        scheduled_at: d.scheduled_at,
        approval_status: d.approve_now ? 'approved' : 'pending_approval',
        execution_status: d.scheduled_at ? 'scheduled' : 'idle',
      },
      d.drafts
    );

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Created campaign "${campaign.name}" (${campaign.approval_status})`,
      entity_type: 'campaign',
      entity_id: campaign.id,
      severity: 'info',
    });
    res.json(campaign);
  })
);

app.post(
  '/api/campaigns/:id/approve',
  requireAuth,
  asyncHandler(async (req, res) => {
    const approved = Boolean(req.body?.approved ?? true);
    const camp = await crmStore.updateCampaign(String(req.params.id), {
      approval_status: approved ? 'approved' : 'rejected',
      approved_at: approved ? new Date().toISOString() : null,
    });
    if (!camp) return res.status(404).json({ error: 'Campaign not found.' });
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `${approved ? 'Approved' : 'Rejected'} campaign "${camp.name}"`,
      entity_type: 'campaign',
      entity_id: camp.id,
      severity: approved ? 'success' : 'warning',
    });
    res.json(camp);
  })
);

app.post(
  '/api/campaigns/:id/launch',
  requireAuth,
  asyncHandler(async (req, res) => {
    try {
      const summary = await executeCampaignRun(String(req.params.id), req.authUser!.name);
      res.json({
        ok: true,
        summary,
        campaign: await crmStore.getCampaignById(String(req.params.id)),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to launch campaign.' });
    }
  })
);

// --- Conversations & Live Inbox ---
app.get(
  '/api/conversations',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getConversationsWithDetails());
  })
);

app.get(
  '/api/conversations/:id/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const convId = String(req.params.id);
    const messages = await crmStore.getMessagesForConversation(convId);
    // Reset unread counter in the background so message loading is never blocked
    void crmStore.updateConversation(convId, { unread_count: 0 }).catch(() => {});
    res.json(messages);
  })
);

app.patch(
  '/api/conversations/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateConversation(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Conversation not found.' });
    res.json(updated);
  })
);

app.post(
  '/api/conversations/:id/read',
  requireAuth,
  asyncHandler(async (req, res) => {
    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    await crmStore.markConversationRead(conv.id);
    if (isWhatsAppConnected()) {
      void markWhatsAppChatRead(conv.contact.phone_e164);
      void subscribeToContactPresence(conv.contact.phone_e164);
      const meta = crmStore.getContactWhatsAppProfile(conv.contact.phone_e164);
      const isStale =
        !meta?.last_fetched_at ||
        Date.now() - new Date(meta.last_fetched_at).getTime() > 3 * 60 * 60 * 1000;
      if (!meta?.avatar_url || isStale) {
        void fetchWhatsAppContactProfile(conv.contact.phone_e164);
      }
    }
    return res.json({ ok: true });
  })
);

app.post(
  '/api/conversations/:id/send',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      message_type: z.enum(['text', 'audio']).default('text'),
      body: z.string().default(''),
      media_file_id: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid message payload.' });

    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    if (conv.contact.consent_status === 'opted_out') {
      return res.status(403).json({ error: 'Contact has opted out. Messaging is blocked.' });
    }

    if (!isWhatsAppConnected()) {
      return res.status(400).json({
        error: 'WhatsApp device is not linked. Scan the QR code in WhatsApp Link first.',
      });
    }

    if (parsed.data.message_type === 'audio' && parsed.data.media_file_id) {
      const media = await crmStore.getMediaFileById(parsed.data.media_file_id);
      if (!media) return res.status(404).json({ error: 'Audio file not found.' });

      const buffer = await readMediaBuffer(media.storage_path);
      if (!buffer) {
        return res.status(404).json({ error: 'Audio file missing from storage.' });
      }

      const sendRes = await sendWhatsAppAudioMessage({
        toE164: conv.contact.phone_e164,
        buffer,
        mimetype: media.mime_type || 'audio/mp4',
        ptt: true,
      });

      const msg = await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: conv.contact.id,
        campaign_id: null,
        meta_message_id: sendRes.meta_message_id || null,
        direction: 'outbound',
        sender_type: 'human_admin',
        message_type: 'audio',
        body: `[Voice Message: ${media.title}]`,
        media_file_id: media.id,
        media_url: media.public_url,
        meta_media_id: null,
        delivery_status: sendRes.ok ? 'sent' : 'failed',
        error_reason: sendRes.error || null,
        classification: null,
        ai_model_used: null,
      });

      if (!sendRes.ok) return res.status(400).json({ error: sendRes.error, message: msg });
      return res.json({ ok: true, message: msg });
    }

    if (!parsed.data.body.trim()) {
      return res.status(400).json({ error: 'Message text cannot be empty.' });
    }

    const sendRes = await sendWhatsAppTextMessage({
      toE164: conv.contact.phone_e164,
      body: parsed.data.body.trim(),
    });

    const msg = await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: conv.contact.id,
      campaign_id: null,
      meta_message_id: sendRes.meta_message_id || null,
      direction: 'outbound',
      sender_type: 'human_admin',
      message_type: 'text',
      body: parsed.data.body.trim(),
      media_file_id: null,
      media_url: null,
      meta_media_id: null,
      delivery_status: sendRes.ok ? 'sent' : 'failed',
      error_reason: sendRes.error || null,
      classification: null,
      ai_model_used: null,
    });

    // Auto-pause AI on this chat when human admin replies personally
    if (conv.ai_enabled) {
      void crmStore.updateConversation(conv.id, { ai_enabled: false }).catch(() => {});
    }

    if (!sendRes.ok) return res.status(400).json({ error: sendRes.error, message: msg });
    return res.json({ ok: true, message: msg });
  })
);

app.post(
  '/api/conversations/:id/send-media',
  requireAuth,
  uploadMemory.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Please attach an image, video, audio, or document file.' });

    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
    if (conv.contact.consent_status === 'opted_out') {
      return res.status(403).json({ error: 'Contact has opted out. Messaging is blocked.' });
    }
    if (!isWhatsAppConnected()) {
      return res.status(400).json({
        error: 'WhatsApp device is not linked. Scan the QR code in WhatsApp Link first.',
      });
    }

    const mime = file.mimetype || 'application/octet-stream';
    const mediaType: 'image' | 'video' | 'audio' | 'document' = mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : 'document';
    const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim() : '';

    // Persist file locally so chat bubbles can render/play/download it
    const safeExt = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
    const savedName = `chat_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${safeExt}`;
    const diskPath = path.join(UPLOADS_DIR, savedName);
    if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.writeFileSync(diskPath, file.buffer);
    const publicUrl = `/api/uploads/${savedName}`;

    const sendRes = await sendWhatsAppMediaMessage({
      toE164: conv.contact.phone_e164,
      mediaType,
      buffer: file.buffer,
      mimetype: mime,
      fileName: file.originalname || savedName,
      caption,
    });

    const bodyText =
      caption ||
      (mediaType === 'image'
        ? `[Image: ${file.originalname}]`
        : mediaType === 'video'
          ? `[Video: ${file.originalname}]`
          : mediaType === 'audio'
            ? `[Voice: ${file.originalname}]`
            : `[Document: ${file.originalname}]`);

    const msg = await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: conv.contact.id,
      campaign_id: null,
      meta_message_id: sendRes.meta_message_id || null,
      direction: 'outbound',
      sender_type: 'human_admin',
      message_type: mediaType,
      body: bodyText,
      media_file_id: null,
      media_url: publicUrl,
      meta_media_id: null,
      delivery_status: sendRes.ok ? 'sent' : 'failed',
      error_reason: sendRes.error || null,
      classification: null,
      ai_model_used: null,
    });

    if (conv.ai_enabled) {
      void crmStore.updateConversation(conv.id, { ai_enabled: false }).catch(() => {});
    }

    if (!sendRes.ok) return res.status(400).json({ error: sendRes.error, message: msg });
    return res.json({ ok: true, message: msg });
  })
);

// --- Voice & Media ---
app.get(
  '/api/media',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getMediaFiles());
  })
);

app.post(
  '/api/media/upload',
  requireAuth,
  uploadMemory.single('audio'),
  asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Audio file is required.' });

    const title = String(req.body.title || req.file.originalname || 'Admin Voice Recording').trim();
    const durationSeconds = req.body.duration_seconds ? Number(req.body.duration_seconds) : null;
    const ext = path.extname(req.file.originalname) || '.ogg';
    const safeFileName = `${crypto.randomUUID()}${ext.replace(/[^a-zA-Z0-9.]/g, '')}`;
    const destPath = path.resolve(UPLOADS_DIR, safeFileName);
    if (!destPath.startsWith(UPLOADS_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid file path.' });
    }

    fs.writeFileSync(destPath, req.file.buffer);

    // Sync to Supabase Storage if configured
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.storage
        .from('voice-media')
        .upload(safeFileName, req.file.buffer, { contentType: req.file.mimetype, upsert: true })
        .catch(() => {});
    }

    const record = await crmStore.addMediaFile({
      title,
      file_name: req.file.originalname || safeFileName,
      mime_type: req.file.mimetype || 'audio/ogg',
      file_size_bytes: req.file.size,
      duration_seconds: durationSeconds,
      storage_path: safeFileName,
      public_url: `/api/media/file/${safeFileName}`,
      meta_media_id: null,
      meta_uploaded_at: null,
      is_original_admin_voice: true,
    });

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Uploaded original admin voice recording "${record.title}"`,
      entity_type: 'media',
      entity_id: record.id,
      severity: 'success',
    });

    res.json(record);
  })
);

app.get(
  '/api/media/file/:filename',
  asyncHandler(async (req, res) => {
    const safeName = path.basename(String(req.params.filename));
    const fullPath = path.resolve(UPLOADS_DIR, safeName);
    if (fullPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(fullPath)) {
      return res.sendFile(fullPath);
    }
    const buf = await readMediaBuffer(safeName);
    if (!buf) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Content-Type', 'audio/ogg');
    return res.send(buf);
  })
);

// --- Task Assignment (Admin Instruction Form) ---
app.get(
  '/api/tasks',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getTasks());
  })
);

app.post(
  '/api/tasks',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      task_name: z.string().min(2),
      task_description: z.string().default(''),
      objective: z.string().min(2),
      target_audience: z.string().default('All Opted-In Contacts'),
      message_type: z.enum(['text', 'voice']).default('text'),
      custom_message: z.string().default(''),
      media_file_id: z.string().nullable().default(null),
      contact_ids: z.array(z.string()).default([]),
      max_contacts: z.number().int().min(1).max(1000).default(50),
      follow_up_interval_hours: z.number().int().min(1).max(168).default(24),
      max_follow_ups: z.number().int().min(1).max(5).default(3),
      scheduled_at: z.string().nullable().default(null),
      instructions_text: z.string().min(2),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Complete all required task assignment fields.' });

    const task = await crmStore.createTask({
      ...parsed.data,
      status: 'pending_approval',
      campaign_id: null,
    });

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Created AI Task "${task.task_name}" (pending approval)`,
      entity_type: 'task',
      entity_id: task.id,
      severity: 'info',
    });
    res.json(task);
  })
);

app.post(
  '/api/tasks/:id/approve',
  requireAuth,
  asyncHandler(async (req, res) => {
    const tasks = await crmStore.getTasks();
    const task = tasks.find((t) => t.id === String(req.params.id));
    if (!task) return res.status(404).json({ error: 'Task not found.' });

    const optedIn = (await crmStore.getContacts()).filter((c) => c.consent_status === 'opted_in');
    const pool =
      task.contact_ids.length > 0
        ? optedIn.filter((c) => task.contact_ids.includes(c.id))
        : optedIn.slice(0, task.max_contacts);

    if (pool.length === 0) {
      return res.status(400).json({ error: 'No opted-in contacts matched this task.' });
    }

    let drafts: Array<{ contact_id: string; generated_message: string }> = [];
    if (task.message_type === 'voice') {
      drafts = pool.map((c) => ({
        contact_id: c.id,
        generated_message: task.custom_message || '[Original Admin Voice Message]',
      }));
    } else {
      try {
        const aiRes = await generateCampaignDrafts({
          agentSettings: await crmStore.getAIAgentSettings(),
          naturalLanguagePrompt: task.instructions_text,
          objective: task.objective,
          targetAudience: task.target_audience,
          aiInstructions: task.instructions_text,
          customMessageTemplate: task.custom_message || undefined,
          contacts: pool,
        });
        drafts = aiRes.drafts.map((d) => ({
          contact_id: d.contact_id,
          generated_message: d.message,
        }));
      } catch {
        drafts = pool.map((c) => ({
          contact_id: c.id,
          generated_message:
            task.custom_message.replace(/\{name\}/gi, c.full_name) ||
            `Hello ${c.full_name}, ${task.objective}`,
        }));
      }
    }

    const campaign = await crmStore.createCampaign(
      {
        name: task.task_name,
        description: task.task_description,
        objective: task.objective,
        natural_language_prompt: task.instructions_text,
        target_audience: task.target_audience,
        message_type: task.message_type,
        custom_message_template: task.custom_message,
        media_file_id: task.media_file_id,
        template_name: '',
        template_language: 'en_US',
        ai_instructions: task.instructions_text,
        max_contacts: task.max_contacts,
        daily_limit: 250,
        follow_up_enabled: true,
        follow_up_interval_hours: task.follow_up_interval_hours,
        max_follow_ups: task.max_follow_ups,
        scheduled_at: task.scheduled_at,
        approval_status: 'approved',
        execution_status: task.scheduled_at ? 'scheduled' : 'idle',
      },
      drafts
    );

    const updatedTask = await crmStore.updateTask(task.id, {
      status: 'approved',
      campaign_id: campaign.id,
    });

    res.json({ task: updatedTask, campaign });
  })
);

// --- Follow-ups, Team, Logs & System ---
app.get(
  '/api/follow-ups',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getFollowUps());
  })
);

app.post(
  '/api/follow-ups/run-due',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const result = await runDueFollowUpsAndSchedules();
    res.json(result);
  })
);

app.patch(
  '/api/follow-ups/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateFollowUp(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Follow-up not found.' });
    res.json(updated);
  })
);

app.get(
  '/api/profiles',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getProfiles());
  })
);

app.post(
  '/api/profiles',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      full_name: z.string().min(2),
      role: z.enum(['admin', 'supervisor', 'agent']).default('agent'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid name and email required.' });
    res.json(await crmStore.addStaffProfile(parsed.data));
  })
);

app.get(
  '/api/activity-logs',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getActivityLogs());
  })
);

app.get(
  '/api/system/supabase-status',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql');
    const migrationSql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';
    const conn = await checkSupabaseConnection();
    res.json({
      ...conn,
      supabase_url_present: conn.url_configured,
      service_role_present: conn.service_role_configured,
      gemini_configured: Boolean(process.env.GEMINI_API_KEY),
      migration_sql: migrationSql,
    });
  })
);

// ============================================================================
// HAXEN CRM — n8n-Style Workflows, Sales Pipeline, Templates & AI Personality
// ============================================================================

app.get(
  '/api/workflows',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getWorkflows());
  })
);

app.post(
  '/api/workflows',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().default(''),
      is_active: z.boolean().default(true),
      stop_on_match: z.boolean().default(true),
      nodes: z.array(z.any()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid workflow name is required.' });
    const created = automationStore.createWorkflow(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Created automation workflow "${created.name}"`,
      entity_type: 'workflow',
      entity_id: created.id,
      severity: 'success',
    });
    res.json(created);
  })
);

app.put(
  '/api/workflows/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateWorkflow(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Workflow not found.' });
    res.json(updated);
  })
);

app.delete(
  '/api/workflows/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteWorkflow(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Workflow not found.' });
    res.json({ ok: true });
  })
);

app.post(
  '/api/workflows/:id/test',
  requireAuth,
  asyncHandler(async (req, res) => {
    const wf = automationStore.getWorkflowById(String(req.params.id));
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const schema = z.object({
      customer_name: z.string().min(1).default('Test Customer'),
      customer_phone: z.string().min(4).default('+923001234567'),
      message: z.string().min(1),
      dry_run: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Provide a test message.' });

    const now = new Date().toISOString();
    let contact: Contact;
    let conv = null;
    if (parsed.data.dry_run) {
      contact = {
        id: 'sim_contact',
        full_name: parsed.data.customer_name,
        phone_e164: parsed.data.customer_phone,
        email: '',
        company: '',
        service_interest: 'Website Development',
        consent_status: 'opted_in',
        lead_classification: 'Interested',
        lead_status: 'new',
        follow_up_status: 'none',
        follow_up_attempts: 0,
        last_message_text: null,
        last_message_at: null,
        last_reply_text: parsed.data.message,
        last_reply_at: now,
        last_customer_inbound_at: now,
        assigned_agent_id: null,
        ai_paused: false,
        notes: '',
        source: 'test_simulator',
        created_at: now,
        updated_at: now,
      };
    } else {
      const up = await crmStore.upsertContact({
        full_name: parsed.data.customer_name,
        phone_e164: parsed.data.customer_phone,
        consent_status: 'opted_in',
        source: 'workflow_test',
      });
      contact = up.contact;
      conv = await crmStore.ensureConversation(contact.id);
    }

    const result = await executeSingleWorkflow({
      workflow: wf,
      contact,
      conversation: conv,
      incomingText: parsed.data.message,
      triggerSource: 'test_simulator',
      dryRun: parsed.data.dry_run,
    });
    res.json(result.run);
  })
);

app.post(
  '/api/workflows/:id/run-bulk',
  requireAuth,
  asyncHandler(async (req, res) => {
    const wf = automationStore.getWorkflowById(String(req.params.id));
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const category = String(req.body?.category || '').trim().toLowerCase();
    const contactIds = Array.isArray(req.body?.contact_ids) ? (req.body.contact_ids as string[]) : null;
    const onlyNeverMessaged = Boolean(req.body?.only_never_messaged);
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    const limit = Number(req.body?.limit || 0);
    const staggerSeconds = Math.max(2, Math.min(60, Number(req.body?.stagger_seconds ?? 6)));

    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts(),
    ]);
    let targets = allContacts.filter((c) => {
      if (c.consent_status === 'opted_out') return false;
      if (skipExistingWhatsApp && getWhatsAppPeerInfo(c.phone_e164).in_wa_account) return false;
      if (contactIds && contactIds.length > 0 && !contactIds.includes(c.id)) return false;
      if (category && category !== 'all' && !c.service_interest.toLowerCase().includes(category)) return false;
      if (onlyNeverMessaged) {
        const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
        if (counts.outbound > 0 || Boolean(c.last_message_at)) return false;
      }
      return true;
    });

    if (limit > 0 && targets.length > limit) {
      targets = targets.slice(0, limit);
    }

    if (targets.length === 0) {
      return res.status(400).json({ error: 'No eligible opted-in contacts matched this filter.' });
    }

    const { queued } = runWorkflowForContacts({
      workflow: wf,
      contacts: targets,
      triggerSource: 'bulk_run',
      staggerSeconds,
    });

    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Started bulk workflow "${wf.name}" on ${queued} contacts${onlyNeverMessaged ? ' (unmessaged only)' : ''} (~${staggerSeconds}s stagger)`,
      entity_type: 'workflow',
      entity_id: wf.id,
      severity: 'success',
    });

    res.json({ ok: true, queued, stagger_seconds: staggerSeconds });
  })
);

app.get(
  '/api/workflow-runs',
  requireAuth,
  asyncHandler(async (req, res) => {
    const workflowId = typeof req.query.workflow_id === 'string' ? req.query.workflow_id : undefined;
    res.json(automationStore.getWorkflowRuns(workflowId));
  })
);

// --- Sales Pipeline Deals ---
app.get(
  '/api/deals',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getDeals());
  })
);

app.post(
  '/api/deals',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(2),
      contact_id: z.string().nullable().default(null),
      contact_name: z.string().default(''),
      contact_phone: z.string().default(''),
      company: z.string().default(''),
      service_type: z.string().default('Website Development'),
      value: z.number().min(0).default(0),
      currency: z.string().default('PKR'),
      stage: z.enum(['new_lead', 'qualified', 'proposal_sent', 'negotiation', 'won', 'lost']).default('new_lead'),
      expected_close_date: z.string().nullable().default(null),
      source: z.enum(['manual', 'workflow', 'whatsapp']).default('manual'),
      notes: z.string().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid deal title and details required.' });
    const deal = automationStore.createDeal(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Created deal "${deal.title}" (${deal.currency} ${deal.value.toLocaleString()})`,
      entity_type: 'deal',
      entity_id: deal.id,
      severity: 'info',
    });
    res.json(deal);
  })
);

app.patch(
  '/api/deals/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateDeal(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Deal not found.' });
    res.json(updated);
  })
);

app.delete(
  '/api/deals/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteDeal(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Deal not found.' });
    res.json({ ok: true });
  })
);

// --- Quick Reply Templates ---
app.get(
  '/api/templates',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getTemplates());
  })
);

app.post(
  '/api/templates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(2),
      category: z.enum(['Greeting', 'Website', 'Web App', 'Mobile App', 'Pricing', 'Follow-Up', 'General']).default('General'),
      body: z.string().min(2),
      shortcut: z.string().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Template title and body are required.' });
    res.json(automationStore.createTemplate(parsed.data));
  })
);

app.patch(
  '/api/templates/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateTemplate(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Template not found.' });
    res.json(updated);
  })
);

app.delete(
  '/api/templates/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteTemplate(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Template not found.' });
    res.json({ ok: true });
  })
);

// --- AI Agent Personality ---
app.get(
  '/api/ai/personality',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getAIPersonality());
  })
);

app.put(
  '/api/ai/personality',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateAIPersonality(req.body || {});
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Updated AI Agent personality to "${updated.preset}"`,
      entity_type: 'ai_agent',
      entity_id: null,
      severity: 'info',
    });
    res.json(updated);
  })
);

// --- Custom AI Provider & Base URL ---
app.get(
  '/api/ai/provider',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getAIProviderPublic());
  })
);

app.put(
  '/api/ai/provider',
  requireAuth,
  asyncHandler(async (req, res) => {
    const providerEntrySchema = z.object({
      id: z.string().optional(),
      provider: z.enum(['gemini', 'openrouter', 'openai', 'groq', 'together', 'custom']),
      provider_label: z.string().optional(),
      base_url: z.string().optional(),
      api_key: z.string().optional(),
      models: z.array(z.string()).min(1),
      enabled: z.boolean().optional(),
      temperature: z.number().min(0).max(2).optional(),
      custom_headers: z.record(z.string(), z.string()).optional(),
    });
    const schema = z.object({
      provider: z.enum(['gemini', 'openrouter', 'openai', 'groq', 'together', 'custom']).optional(),
      provider_label: z.string().optional(),
      base_url: z.string().optional(),
      api_key: z.string().optional(),
      model: z.string().optional(),
      temperature: z.number().min(0).max(2).optional(),
      custom_headers: z.record(z.string(), z.string()).optional(),
      providers: z.array(providerEntrySchema).min(1).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Invalid AI provider configuration.' });
    const updated = automationStore.updateAIProviderConfig(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser!.name,
      action: `Configured AI Failover Pool (${updated.providers.filter((p) => p.enabled).length} active provider(s), primary: ${updated.provider_label} / ${updated.model})`,
      entity_type: 'ai_agent',
      entity_id: null,
      severity: 'success',
    });
    res.json(updated);
  })
);

app.post(
  '/api/ai/provider/test',
  requireAuth,
  asyncHandler(async (req, res) => {
    try {
      const providerId =
        typeof req.body?.provider_id === 'string' && req.body.provider_id.trim()
          ? req.body.provider_id.trim()
          : undefined;
      const result = await testAIProviderConnection(providerId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'AI provider connection test failed.',
      });
    }
  })
);

// --- AI Workflow Generator & Full-CRM AI Commander ---
app.post(
  '/api/workflows/ai-generate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const instruction = String(req.body?.instruction || '').trim();
    if (!instruction) return res.status(400).json({ error: 'Describe the workflow you want AI to build.' });
    const result = await generateWorkflowWithAI(instruction);
    await crmStore.logActivity({
      actor_name: `${req.authUser!.name} (AI Architect)`,
      action: `AI generated workflow "${result.workflow.name}" (${result.workflow.nodes.length} nodes)`,
      entity_type: 'workflow',
      entity_id: result.workflow.id,
      severity: 'success',
    });
    res.json(result);
  })
);

app.post(
  '/api/ai/command',
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      prompt: z.string().min(1),
      history: z
        .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() }))
        .optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Command prompt is required.' });
    const result = await runAICommander({
      prompt: parsed.data.prompt,
      history: parsed.data.history,
      actorName: req.authUser!.name,
    });
    res.json(result);
  })
);

// Authenticated ZIP export for logged-in administrators (excludes secrets & .env.local)
app.get(
  '/api/system/export-zip',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const { buffer } = buildProjectZipBuffer(process.cwd());
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="relaypulse-crm-source.zip"');
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  })
);

// Development-only direct download link (disabled in production to protect source code)
app.get('/api/download/relaypulse-crm.zip', (_req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Direct source download is disabled in production.' });
  }
  const { buffer } = buildProjectZipBuffer(process.cwd());
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="relaypulse-crm-source.zip"');
  res.setHeader('Content-Length', String(buffer.length));
  return res.send(buffer);
});

// Central Express error handler for async routes
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : 'Internal server error.';
  res.status(500).json({ error: message });
});

// ============================================================================
// VITE / STATIC SPA ENTRYPOINT
// ============================================================================

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.all(/.*/, (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API route not found.' });
      }
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  setInboundMessageHandler(processInboundWhatsAppMessage);
  setMessageStatusHandler((metaId, status) =>
    crmStore.updateMessageStatusByMetaId(metaId, status)
  );
  setContactProfileHandler((payload) =>
    crmStore.setContactWhatsAppProfile(payload.phoneE164, {
      avatar_url: payload.avatarUrl,
      whatsapp_about: payload.about,
      whatsapp_name: payload.whatsappName,
    })
  );
  setPresenceUpdateHandler((payload) => {
    crmStore.setContactPresence(payload.phoneE164, payload.status, payload.lastSeenAt);
  });
  void initWhatsAppEngine();
  startBackgroundWorker();

  app.listen(port, '0.0.0.0', () => {
    console.log(`RelayPulse CRM server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
