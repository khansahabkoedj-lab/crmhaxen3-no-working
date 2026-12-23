import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { UPLOADS_DIR } from './db.ts';
import {
  clearWhatsAppSessionCloudBackup,
  restoreWhatsAppSessionFromCloud,
  scheduleWhatsAppSessionCloudBackup,
} from './waSessionSync.ts';

export type BaileysConnectionState = 'disconnected' | 'connecting' | 'qr' | 'open';

export interface WhatsAppSessionStatus {
  status: BaileysConnectionState;
  connected: boolean;
  qrDataUrl: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  userName: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface InboundWhatsAppPayload {
  metaMessageId: string;
  fromPhoneRaw: string;
  profileName?: string;
  messageType: 'text' | 'audio' | 'image' | 'video' | 'document';
  textBody: string;
  mediaUrl?: string | null;
  fromMe?: boolean;
  isHistorySync?: boolean;
  timestampIso?: string;
}

export interface ContactProfileSyncPayload {
  phoneE164: string;
  whatsappName?: string | null;
  avatarUrl?: string | null;
  about?: string | null;
}

export interface PresenceSyncPayload {
  phoneE164: string;
  status: 'available' | 'composing' | 'recording' | 'unavailable';
  lastSeenAt?: string | null;
}

type InboundHandler = (payload: InboundWhatsAppPayload) => Promise<unknown>;
type StatusUpdateHandler = (
  metaMessageId: string,
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed'
) => Promise<unknown>;
type ContactProfileHandler = (payload: ContactProfileSyncPayload) => Promise<unknown>;
type PresenceUpdateHandler = (payload: PresenceSyncPayload) => void;

const AUTH_DIR = path.resolve(process.cwd(), 'auth_info');
const WA_PEERS_FILE = path.resolve(process.cwd(), 'data', 'wa_known_peers.json');
const silentLogger = pino({ level: 'silent' });

export interface WaKnownPeer {
  digits: string;
  phoneE164: string;
  whatsappName?: string | null;
  inContacts: boolean;
  hasChat: boolean;
  hasMessages: boolean;
  updatedAt: string;
}

export interface WhatsAppNumberCheckResult {
  in_wa_account: boolean;
  wa_has_chat: boolean;
  wa_has_messages: boolean;
  wa_saved_name: string | null;
  registered_on_wa: boolean | null;
}

let sock: WASocket | null = null;
let initializing = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let inboundHandler: InboundHandler | null = null;
let statusUpdateHandler: StatusUpdateHandler | null = null;
let contactProfileHandler: ContactProfileHandler | null = null;
let presenceUpdateHandler: PresenceUpdateHandler | null = null;
let manualDisconnect = false;

// Track recent unread inbound message keys per phone digits so CRM can send real blue ticks
const unreadInboundKeys = new Map<string, WAMessageKey[]>();
// Rate-limit automatic DP fetches per phone (avoid spamming WhatsApp servers)
const profileFetchTimestamps = new Map<string, number>();
// Persistent registry of phone numbers present in the user's linked WhatsApp account (contacts / chats / messages)
const waKnownPeers = new Map<string, WaKnownPeer>();
// Baileys v7 LID -> phone digits reverse map (populated from auth_info/lid-mapping-* files)
const lidToPhone = new Map<string, string>();
let peersFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastAuthDirScanMs = 0;

function normalizeDigitsForLookup(raw: string): string[] {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return [];
  const candidates = [d];
  // Pakistani local formats: 03xxxxxxxxx -> 923xxxxxxxxx, 3xxxxxxxxx -> 923xxxxxxxxx
  if (d.length === 11 && d.startsWith('03')) {
    candidates.push(`92${d.slice(1)}`);
  } else if (d.length === 10 && d.startsWith('3')) {
    candidates.push(`92${d}`);
  } else if (d.length === 12 && d.startsWith('923')) {
    candidates.push(`0${d.slice(2)}`);
  }
  return candidates;
}

/**
 * Deep-scans Baileys auth_info/ directory for ALL pre-existing WhatsApp phone numbers
 * stored in lid-mapping-<digits>.json, lid-mapping-<lid>_reverse.json, device-list-<digits>.json,
 * and session-<digits>*.json. This catches hundreds of existing WhatsApp contacts/chats
 * even when messaging-history.set already ran before wa_known_peers.json existed.
 */
export function syncWaKnownPeersFromAuthDir(force = false): number {
  const now = Date.now();
  if (!force && now - lastAuthDirScanMs < 10_000) {
    return waKnownPeers.size;
  }
  lastAuthDirScanMs = now;

  try {
    if (!fs.existsSync(AUTH_DIR)) return waKnownPeers.size;
    const entries = fs.readdirSync(AUTH_DIR);
    let added = 0;

    for (const name of entries) {
      if (!name.endsWith('.json')) continue;

      // 1. lid-mapping-<phoneDigits>.json (maps phone -> LID)
      const lidForward = /^lid-mapping-(\d{7,15})\.json$/.exec(name);
      if (lidForward) {
        const phoneDigits = lidForward[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { inContacts: true, hasChat: true });
        try {
          const val = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, name), 'utf8'));
          if (typeof val === 'string' && /^\d{7,20}$/.test(val)) {
            lidToPhone.set(val, phoneDigits);
          }
        } catch {
          // Non-fatal
        }
        continue;
      }

      // 2. lid-mapping-<lid>_reverse.json (maps LID -> phoneDigits)
      const lidReverse = /^lid-mapping-(\d+)_reverse\.json$/.exec(name);
      if (lidReverse) {
        const lidDigits = lidReverse[1];
        try {
          const val = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, name), 'utf8'));
          const phoneDigits = typeof val === 'string' ? val.replace(/\D/g, '') : '';
          if (phoneDigits.length >= 7 && phoneDigits.length <= 15) {
            lidToPhone.set(lidDigits, phoneDigits);
            if (!waKnownPeers.has(phoneDigits)) added++;
            recordWaKnownPeer(phoneDigits, { hasChat: true });
          }
        } catch {
          // Non-fatal
        }
        continue;
      }

      // 3. device-list-<phoneDigits>.json (every number WhatsApp has exchanged/synced devices with)
      const deviceMatch = /^device-list-(\d{7,15})\.json$/.exec(name);
      if (deviceMatch) {
        const phoneDigits = deviceMatch[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { hasChat: true });
        continue;
      }

      // 4. session-<phoneDigits>.*.json (active E2E encrypted chat sessions)
      const sessionMatch = /^session-(\d{7,15})(?:[._-].*)?\.json$/.exec(name);
      if (sessionMatch) {
        const phoneDigits = sessionMatch[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { hasChat: true, hasMessages: true });
      }
    }

    if (added > 0) {
      scheduleWaPeersFlush();
    }
  } catch {
    // Non-fatal
  }
  return waKnownPeers.size;
}

export function getWaKnownPeersCount(): number {
  syncWaKnownPeersFromAuthDir(false);
  return waKnownPeers.size;
}

function loadWaKnownPeers(): void {
  try {
    if (fs.existsSync(WA_PEERS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(WA_PEERS_FILE, 'utf8'));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item.digits === 'string' && item.digits.length >= 7) {
            waKnownPeers.set(item.digits, item as WaKnownPeer);
          }
        }
      }
    }
  } catch {
    // Ignore corrupt cache
  }
  // Always merge pre-existing numbers directly from Baileys auth_info/
  syncWaKnownPeersFromAuthDir(true);
}

function scheduleWaPeersFlush(): void {
  if (peersFlushTimer) return;
  peersFlushTimer = setTimeout(() => {
    peersFlushTimer = null;
    try {
      const dir = path.dirname(WA_PEERS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(WA_PEERS_FILE, JSON.stringify(Array.from(waKnownPeers.values())), 'utf8');
      scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
    } catch {
      // Non-fatal
    }
  }, 1500);
}

function recordWaKnownPeer(
  digits: string | null,
  patch: { whatsappName?: string | null; inContacts?: boolean; hasChat?: boolean; hasMessages?: boolean }
): void {
  if (!digits || digits.length < 7 || digits.length > 15) return;
  const prev = waKnownPeers.get(digits);
  const next: WaKnownPeer = {
    digits,
    phoneE164: `+${digits}`,
    whatsappName: (patch.whatsappName && patch.whatsappName.trim()) || prev?.whatsappName || null,
    inContacts: Boolean(prev?.inContacts || patch.inContacts),
    hasChat: Boolean(prev?.hasChat || patch.hasChat),
    hasMessages: Boolean(prev?.hasMessages || patch.hasMessages),
    updatedAt: new Date().toISOString(),
  };
  const changed =
    !prev ||
    prev.whatsappName !== next.whatsappName ||
    prev.inContacts !== next.inContacts ||
    prev.hasChat !== next.hasChat ||
    prev.hasMessages !== next.hasMessages;
  if (changed) {
    waKnownPeers.set(digits, next);
    scheduleWaPeersFlush();
  }
}

loadWaKnownPeers();

export function getWhatsAppPeerInfo(phoneRaw: string): {
  in_wa_account: boolean;
  wa_has_chat: boolean;
  wa_has_messages: boolean;
  wa_saved_name: string | null;
} {
  syncWaKnownPeersFromAuthDir(false);
  const candidates = normalizeDigitsForLookup(phoneRaw);
  if (candidates.length === 0) {
    return { in_wa_account: false, wa_has_chat: false, wa_has_messages: false, wa_saved_name: null };
  }
  let peer: WaKnownPeer | undefined;
  for (const c of candidates) {
    peer = waKnownPeers.get(c);
    if (peer) break;
  }
  if (!peer) {
    return { in_wa_account: false, wa_has_chat: false, wa_has_messages: false, wa_saved_name: null };
  }
  return {
    in_wa_account: Boolean(peer.inContacts || peer.hasChat || peer.hasMessages),
    wa_has_chat: Boolean(peer.hasChat || peer.hasMessages),
    wa_has_messages: Boolean(peer.hasMessages),
    wa_saved_name: peer.whatsappName || null,
  };
}

export async function checkNumbersOnWhatsApp(
  phones: string[]
): Promise<Record<string, WhatsAppNumberCheckResult>> {
  // Always refresh from Baileys auth_info/ before checking a batch of numbers
  syncWaKnownPeersFromAuthDir(true);
  const out: Record<string, WhatsAppNumberCheckResult> = {};
  const uniqueDigits: string[] = [];
  const digitToOriginals = new Map<string, string[]>();

  for (const raw of phones) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits || digits.length < 7) continue;
    if (!digitToOriginals.has(digits)) {
      digitToOriginals.set(digits, []);
      uniqueDigits.push(digits);
    }
    digitToOriginals.get(digits)!.push(raw);
    const peer = getWhatsAppPeerInfo(digits);
    out[raw] = {
      ...peer,
      registered_on_wa: peer.in_wa_account ? true : null,
    };
  }

  // When WhatsApp is connected, verify live registration via sock.onWhatsApp in safe chunks
  if (sock && stateSnapshot.status === 'open' && typeof sock.onWhatsApp === 'function' && uniqueDigits.length > 0) {
    const toQuery = uniqueDigits.slice(0, 150);
    for (let i = 0; i < toQuery.length; i += 25) {
      const chunk = toQuery.slice(i, i + 25);
      try {
        const results = await sock.onWhatsApp(...chunk.map((d) => `${d}@s.whatsapp.net`));
        const foundMap = new Map<string, boolean>();
        for (const item of results || []) {
          const d = extractPhoneFromJid(item?.jid);
          if (d) foundMap.set(d, Boolean(item?.exists));
        }
        for (const d of chunk) {
          const exists = foundMap.has(d) ? foundMap.get(d)! : false;
          const originals = digitToOriginals.get(d) || [];
          for (const raw of originals) {
            if (out[raw]) {
              out[raw].registered_on_wa = out[raw].in_wa_account ? true : exists;
            }
          }
        }
      } catch {
        // Non-fatal: keep known-peer status even if onWhatsApp rate-limits
      }
    }
  }

  return out;
}

const stateSnapshot: WhatsAppSessionStatus = {
  status: 'disconnected',
  connected: false,
  qrDataUrl: null,
  pairingCode: null,
  phoneNumber: null,
  userName: null,
  lastError: null,
  updatedAt: new Date().toISOString(),
};

function touchState(patch: Partial<WhatsAppSessionStatus>) {
  Object.assign(stateSnapshot, patch, {
    connected: (patch.status ?? stateSnapshot.status) === 'open',
    updatedAt: new Date().toISOString(),
  });
}

export function setInboundMessageHandler(handler: InboundHandler) {
  inboundHandler = handler;
}

export function setMessageStatusHandler(handler: StatusUpdateHandler) {
  statusUpdateHandler = handler;
}

export function setContactProfileHandler(handler: ContactProfileHandler) {
  contactProfileHandler = handler;
}

export function setPresenceUpdateHandler(handler: PresenceUpdateHandler) {
  presenceUpdateHandler = handler;
}

export function getWhatsAppSessionStatus(): WhatsAppSessionStatus {
  return { ...stateSnapshot };
}

export function isWhatsAppConnected(): boolean {
  return stateSnapshot.status === 'open' && Boolean(sock);
}

export function formatWhatsAppJid(phoneRaw: string): string {
  const digits = String(phoneRaw || '').replace(/\D/g, '');
  return `${digits}@s.whatsapp.net`;
}

function clearAuthDirectory() {
  try {
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
  void clearWhatsAppSessionCloudBackup();
}

function scheduleReconnect(delayMs = 2500) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!manualDisconnect) {
      void initWhatsAppEngine();
    }
  }, delayMs);
}

function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null;
  if (jid.endsWith('@g.us') || jid.endsWith('@newsletter') || jid === 'status@broadcast') {
    return null;
  }
  const base = jid.split('@')[0] || '';
  const clean = base.split(':')[0] || '';
  const digits = clean.replace(/\D/g, '');
  if (jid.endsWith('@lid')) {
    // Resolve Baileys v7 @lid to real phone digits via lidToPhone or auth_info reverse file
    const mapped = lidToPhone.get(digits);
    if (mapped) return mapped;
    try {
      const revPath = path.join(AUTH_DIR, `lid-mapping-${digits}_reverse.json`);
      if (fs.existsSync(revPath)) {
        const val = JSON.parse(fs.readFileSync(revPath, 'utf8'));
        const phoneDigits = typeof val === 'string' ? val.replace(/\D/g, '') : '';
        if (phoneDigits.length >= 7 && phoneDigits.length <= 15) {
          lidToPhone.set(digits, phoneDigits);
          return phoneDigits;
        }
      }
    } catch {
      // Ignore
    }
    return null;
  }
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

function resolvePhoneFromJid(
  jid?: string | null,
  altJid?: string | null,
  phoneNumber?: string | null
): string | null {
  if (phoneNumber) {
    const pd = String(phoneNumber).replace(/\D/g, '');
    if (pd.length >= 7 && pd.length <= 15) return pd;
  }
  if (jid && jid.endsWith('@s.whatsapp.net')) {
    const d = extractPhoneFromJid(jid);
    if (d) return d;
  }
  if (altJid) {
    const d = extractPhoneFromJid(altJid);
    if (d) return d;
  }
  return extractPhoneFromJid(jid);
}

function unwrapMessageContent(rawMsg: WAMessage['message']): WAMessage['message'] | null {
  if (!rawMsg) return null;
  let m = rawMsg;
  if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
  if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
  if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
  if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
  if (m.documentWithCaptionMessage?.message) m = m.documentWithCaptionMessage.message;
  return m;
}

function extractTimestampIso(msg: WAMessage): string {
  const rawTs = msg.messageTimestamp;
  if (typeof rawTs === 'number' && rawTs > 0) {
    return new Date(rawTs * 1000).toISOString();
  }
  if (rawTs && typeof rawTs === 'object' && 'toNumber' in rawTs && typeof rawTs.toNumber === 'function') {
    const num = rawTs.toNumber();
    if (num > 0) return new Date(num * 1000).toISOString();
  }
  if (typeof rawTs === 'string' && /^\d+$/.test(rawTs)) {
    return new Date(Number(rawTs) * 1000).toISOString();
  }
  return new Date().toISOString();
}

function extensionFromMime(mime?: string | null, fallback = '.bin'): string {
  const clean = (mime || '').split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/3gpp': '.3gp',
    'audio/ogg': '.ogg',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'audio/aac': '.aac',
    'application/pdf': '.pdf',
    'application/msword': '.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/zip': '.zip',
    'text/plain': '.txt',
  };
  return map[clean] || fallback;
}

function mapBaileysAckStatus(
  statusNum?: number | null
): 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | null {
  if (statusNum === undefined || statusNum === null) return null;
  if (statusNum === 0) return 'failed';
  if (statusNum === 1) return 'queued';
  if (statusNum === 2) return 'sent';
  if (statusNum === 3) return 'delivered';
  if (statusNum >= 4) return 'read';
  return null;
}

async function processRawBaileysMessage(msg: WAMessage, isHistorySync: boolean): Promise<void> {
  if (!inboundHandler || !msg.message) return;

  const remoteJid = msg.key.remoteJid || '';
  if (
    !remoteJid ||
    remoteJid === 'status@broadcast' ||
    remoteJid.endsWith('@g.us') ||
    remoteJid.endsWith('@newsletter')
  ) {
    return;
  }

  // Baileys v7 may deliver @lid with remoteJidAlt carrying @s.whatsapp.net or reverse LID mapping
  const altJid = (msg.key as { remoteJidAlt?: string }).remoteJidAlt;
  const peerDigits = resolvePhoneFromJid(remoteJid, altJid);

  if (!peerDigits) return;
  recordWaKnownPeer(peerDigits, {
    whatsappName: !msg.key.fromMe ? msg.pushName || undefined : undefined,
    hasChat: true,
    hasMessages: true,
  });

  const m = unwrapMessageContent(msg.message);
  if (!m) return;

  // Ignore pure protocol/reaction-empty system messages
  if (m.protocolMessage || m.senderKeyDistributionMessage) {
    if (!m.conversation && !m.extendedTextMessage && !m.imageMessage && !m.videoMessage && !m.audioMessage && !m.documentMessage) {
      return;
    }
  }

  const fromMe = Boolean(msg.key.fromMe);
  const messageType: InboundWhatsAppPayload['messageType'] = m.audioMessage
    ? 'audio'
    : m.imageMessage
      ? 'image'
      : m.videoMessage
        ? 'video'
        : m.documentMessage
          ? 'document'
          : 'text';

  let textBody =
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    '';

  if (!textBody.trim()) {
    if (m.audioMessage) textBody = '[Voice Message]';
    else if (m.imageMessage) textBody = '[Image]';
    else if (m.videoMessage) textBody = '[Video]';
    else if (m.documentMessage) {
      textBody = `[Document: ${m.documentMessage.fileName || 'File'}]`;
    } else if (m.stickerMessage) {
      textBody = '[Sticker]';
    } else if (m.locationMessage) {
      textBody = '[Location Shared]';
    } else if (m.contactMessage) {
      textBody = `[Contact: ${m.contactMessage.displayName || 'Shared Contact'}]`;
    } else {
      return;
    }
  }

  // Download incoming/synced media locally so CRM bubbles can display/play/download it
  let mediaUrl: string | null = null;
  if (messageType !== 'text' && !isHistorySync) {
    try {
      const buffer = (await downloadMediaMessage(
        msg,
        'buffer',
        {},
        { logger: silentLogger, reuploadRequest: sock ? sock.updateMediaMessage : async (x) => x }
      )) as Buffer;
      if (buffer && buffer.length > 0) {
        if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const mime =
          m.imageMessage?.mimetype ||
          m.videoMessage?.mimetype ||
          m.audioMessage?.mimetype ||
          m.documentMessage?.mimetype ||
          '';
        const origDocName = m.documentMessage?.fileName || '';
        const ext = origDocName
          ? path.extname(origDocName).replace(/[^a-zA-Z0-9.]/g, '') || extensionFromMime(mime)
          : extensionFromMime(mime);
        const savedName = `in_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
        fs.writeFileSync(path.join(UPLOADS_DIR, savedName), buffer);
        mediaUrl = `/api/uploads/${savedName}`;
      }
    } catch {
      // Non-fatal: still log the text/placeholder even if media download fails
    }
  }

  // Queue unread inbound key so opening this chat in CRM sends WhatsApp blue ticks
  if (!fromMe && msg.key.id) {
    const existing = unreadInboundKeys.get(peerDigits) || [];
    if (!existing.some((k) => k.id === msg.key.id)) {
      existing.push(msg.key);
      if (existing.length > 30) existing.shift();
      unreadInboundKeys.set(peerDigits, existing);
    }
  }

  // Trigger background DP/Bio fetch if not fetched recently
  if (!isHistorySync) {
    void maybeAutoSyncContactProfile(`+${peerDigits}`, !fromMe ? msg.pushName || undefined : undefined);
  }

  try {
    await inboundHandler({
      metaMessageId: msg.key.id || `wa_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      fromPhoneRaw: peerDigits,
      profileName: !fromMe ? msg.pushName || undefined : undefined,
      messageType,
      textBody: textBody.trim(),
      mediaUrl,
      fromMe,
      isHistorySync,
      timestampIso: extractTimestampIso(msg),
    });
  } catch {
    // Inbound handler logs its own errors
  }
}

async function maybeAutoSyncContactProfile(phoneE164: string, pushName?: string): Promise<void> {
  const digits = phoneE164.replace(/\D/g, '');
  if (!digits) return;
  const lastFetched = profileFetchTimestamps.get(digits) || 0;
  // Save pushName immediately even if DP was fetched recently
  if (pushName && contactProfileHandler) {
    void contactProfileHandler({ phoneE164: `+${digits}`, whatsappName: pushName }).catch(() => {});
  }
  // Refresh DP + Bio at most once every 3 hours automatically
  if (Date.now() - lastFetched < 3 * 60 * 60 * 1000) return;
  profileFetchTimestamps.set(digits, Date.now());
  await fetchWhatsAppContactProfile(`+${digits}`, pushName);
}

export async function fetchWhatsAppContactProfile(
  phoneE164: string,
  knownName?: string
): Promise<{
  ok: boolean;
  avatarUrl: string | null;
  about: string | null;
  whatsappName: string | null;
}> {
  const digits = String(phoneE164 || '').replace(/\D/g, '');
  if (!digits) return { ok: false, avatarUrl: null, about: null, whatsappName: knownName || null };
  const normalizedPhone = `+${digits}`;

  if (!sock || stateSnapshot.status !== 'open') {
    return { ok: false, avatarUrl: null, about: null, whatsappName: knownName || null };
  }

  const jid = `${digits}@s.whatsapp.net`;
  let avatarUrl: string | null = null;
  let about: string | null = null;

  // 1. Fetch Profile Picture (DP) and cache locally so it never expires or gets CORS-blocked
  try {
    let remoteDpUrl: string | undefined;
    try {
      remoteDpUrl = await sock.profilePictureUrl(jid, 'image');
    } catch {
      try {
        remoteDpUrl = await sock.profilePictureUrl(jid, 'preview');
      } catch {
        remoteDpUrl = undefined;
      }
    }

    if (remoteDpUrl) {
      try {
        const resp = await fetch(remoteDpUrl, { signal: AbortSignal.timeout(8000) });
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length > 0) {
            if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
            const dpFile = `dp_${digits}.jpg`;
            fs.writeFileSync(path.join(UPLOADS_DIR, dpFile), buf);
            avatarUrl = `/api/uploads/${dpFile}?v=${Date.now()}`;
          }
        }
      } catch {
        avatarUrl = remoteDpUrl;
      }
    }
  } catch {
    // Contact privacy may hide DP
  }

  // 2. Fetch WhatsApp About / Bio text
  try {
    const statusRes = await sock.fetchStatus(jid);
    if (Array.isArray(statusRes) && statusRes.length > 0) {
      const first = statusRes[0] as { status?: { status?: string } | string };
      if (typeof first?.status === 'string') {
        about = first.status;
      } else if (first?.status && typeof first.status === 'object' && typeof first.status.status === 'string') {
        about = first.status.status;
      }
    } else if (statusRes && typeof statusRes === 'object' && 'status' in statusRes) {
      const s = (statusRes as { status?: string }).status;
      if (typeof s === 'string') about = s;
    }
  } catch {
    // Contact privacy may hide About/Bio
  }

  profileFetchTimestamps.set(digits, Date.now());

  if (contactProfileHandler) {
    await contactProfileHandler({
      phoneE164: normalizedPhone,
      ...(knownName ? { whatsappName: knownName } : {}),
      ...(avatarUrl !== null ? { avatarUrl } : {}),
      ...(about !== null ? { about } : {}),
    }).catch(() => {});
  }

  return {
    ok: true,
    avatarUrl,
    about,
    whatsappName: knownName || null,
  };
}

export async function markWhatsAppChatRead(phoneE164: string): Promise<boolean> {
  if (!sock || stateSnapshot.status !== 'open') return false;
  const digits = String(phoneE164 || '').replace(/\D/g, '');
  if (!digits) return false;
  const keys = unreadInboundKeys.get(digits);
  if (!keys || keys.length === 0) return false;
  try {
    await sock.readMessages(keys);
    unreadInboundKeys.delete(digits);
    return true;
  } catch {
    return false;
  }
}

export async function subscribeToContactPresence(phoneE164: string): Promise<void> {
  if (!sock || stateSnapshot.status !== 'open') return;
  const jid = formatWhatsAppJid(phoneE164);
  if (!jid.replace('@s.whatsapp.net', '')) return;
  try {
    await sock.presenceSubscribe(jid);
  } catch {
    // Non-fatal
  }
}

export async function sendWhatsAppTyping(phoneE164: string, composing: boolean): Promise<void> {
  if (!sock || stateSnapshot.status !== 'open') return;
  const jid = formatWhatsAppJid(phoneE164);
  if (!jid.replace('@s.whatsapp.net', '')) return;
  try {
    await sock.sendPresenceUpdate(composing ? 'composing' : 'paused', jid);
  } catch {
    // Non-fatal
  }
}

export async function initWhatsAppEngine(): Promise<WhatsAppSessionStatus> {
  if (initializing) return getWhatsAppSessionStatus();
  initializing = true;
  manualDisconnect = false;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    touchState({ status: 'connecting', lastError: null });

    // Restore saved WhatsApp session from private Supabase Storage if starting on a fresh cloud container (e.g., Render Free)
    const restored = await restoreWhatsAppSessionFromCloud(AUTH_DIR, WA_PEERS_FILE);
    if (restored.restored) {
      loadWaKnownPeers();
    }

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      // Fallback to Baileys bundled WA Web version if offline
    }

    const socket = makeWASocket({
      ...(version ? { version } : {}),
      auth: state,
      browser: Browsers.ubuntu('Chrome'),
      logger: silentLogger,
      printQRInTerminal: false,
      markOnlineOnConnect: true,
      syncFullHistory: true,
    });

    sock = socket;

    socket.ev.on('creds.update', async () => {
      await saveCreds();
      scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
    });

    socket.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const dataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          touchState({
            status: 'qr',
            qrDataUrl: dataUrl,
            lastError: null,
          });
        } catch (err) {
          touchState({
            lastError: err instanceof Error ? err.message : 'Failed to render QR code.',
          });
        }
      }

      if (connection === 'open') {
        const userDigits = extractPhoneFromJid(socket.user?.id);
        touchState({
          status: 'open',
          qrDataUrl: null,
          pairingCode: null,
          phoneNumber: userDigits ? `+${userDigits}` : null,
          userName: socket.user?.name || 'WhatsApp Linked Device',
          lastError: null,
        });
        syncWaKnownPeersFromAuthDir(true);
        scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
      }

      if (connection === 'close') {
        const errObj = lastDisconnect?.error as
          | { output?: { statusCode?: number }; message?: string }
          | undefined;
        const statusCode = errObj?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;

        sock = null;

        if (manualDisconnect) {
          touchState({
            status: 'disconnected',
            qrDataUrl: null,
            pairingCode: null,
            phoneNumber: null,
            userName: null,
          });
          return;
        }

        if (isLoggedOut) {
          clearAuthDirectory();
          touchState({
            status: 'connecting',
            qrDataUrl: null,
            pairingCode: null,
            phoneNumber: null,
            userName: null,
            lastError: 'WhatsApp session logged out (401). Generating fresh QR code...',
          });
          scheduleReconnect(1200);
        } else {
          touchState({
            status: 'connecting',
            lastError: errObj?.message || `Connection closed (${statusCode ?? 'network'}). Reconnecting...`,
          });
          scheduleReconnect(3000);
        }
      }
    });

    // 1. Live & Offline-Appended Messages (Customer + Phone-Sent)
    socket.ev.on('messages.upsert', async ({ messages, type }) => {
      if (!inboundHandler) return;
      const isHistorySync = type !== 'notify';
      for (const msg of messages) {
        await processRawBaileysMessage(msg, isHistorySync);
      }
    });

    // 2. Offline -> Online History Sync (Missed messages + Contact Names + Known Chats)
    socket.ev.on('messaging-history.set', async ({ contacts, chats, messages }) => {
      if (Array.isArray(contacts)) {
        for (const c of contacts) {
          const cExtra = c as { id?: string; jid?: string; phoneNumber?: string; name?: string | null; notify?: string | null; verifiedName?: string | null };
          const digits = resolvePhoneFromJid(cExtra.id, cExtra.jid, cExtra.phoneNumber);
          const name = cExtra.name || cExtra.notify || cExtra.verifiedName;
          if (digits) {
            recordWaKnownPeer(digits, { whatsappName: name || undefined, inContacts: true });
          }
          if (contactProfileHandler && digits && name) {
            void contactProfileHandler({
              phoneE164: `+${digits}`,
              whatsappName: name,
            }).catch(() => {});
          }
        }
      }

      if (Array.isArray(chats)) {
        for (const ch of chats) {
          if (ch.id && !ch.id.endsWith('@g.us') && !ch.id.endsWith('@newsletter')) {
            const chExtra = ch as { id?: string; pnJid?: string; name?: string | null };
            const digits = resolvePhoneFromJid(chExtra.id, chExtra.pnJid);
            if (digits) {
              recordWaKnownPeer(digits, {
                whatsappName: chExtra.name || undefined,
                hasChat: true,
              });
            }
          }
        }
      }

      if (Array.isArray(messages) && messages.length > 0) {
        // Record EVERY peer from full history into waKnownPeers so we always know if a number is already on user's WhatsApp
        for (const m of messages) {
          const rJid = m.key?.remoteJid || '';
          if (!rJid || rJid === 'status@broadcast' || rJid.endsWith('@g.us') || rJid.endsWith('@newsletter')) continue;
          const altJid = (m.key as { remoteJidAlt?: string }).remoteJidAlt;
          const d = resolvePhoneFromJid(rJid, altJid);
          if (d) {
            recordWaKnownPeer(d, {
              whatsappName: !m.key?.fromMe ? m.pushName || undefined : undefined,
              hasChat: true,
              hasMessages: true,
            });
          }
        }
      }

      if (inboundHandler && Array.isArray(messages) && messages.length > 0) {
        // Sync recent messages (last 14 days, up to 150 newest) in chronological order
        const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
        const recent = messages
          .filter((m) => {
            const iso = extractTimestampIso(m);
            return new Date(iso).getTime() >= cutoffMs;
          })
          .sort((a, b) => extractTimestampIso(a).localeCompare(extractTimestampIso(b)))
          .slice(-150);

        for (const msg of recent) {
          await processRawBaileysMessage(msg, true);
        }
      }
    });

    // 3. Real-Time Delivery & Read Receipts (Single Tick -> Double Gray -> Double Blue)
    socket.ev.on('messages.update', async (updates) => {
      if (!statusUpdateHandler) return;
      for (const item of updates) {
        const msgId = item.key?.id;
        const mapped = mapBaileysAckStatus(item.update?.status);
        if (msgId && mapped) {
          await statusUpdateHandler(msgId, mapped).catch(() => {});
        }
      }
    });

    socket.ev.on('message-receipt.update', async (receipts) => {
      if (!statusUpdateHandler) return;
      for (const item of receipts) {
        const msgId = item.key?.id;
        if (!msgId) continue;
        const rec = item.receipt;
        const mapped =
          rec?.readTimestamp || rec?.playedTimestamp
            ? 'read'
            : rec?.receiptTimestamp
              ? 'delivered'
              : null;
        if (mapped) {
          await statusUpdateHandler(msgId, mapped).catch(() => {});
        }
      }
    });

    // 4. WhatsApp Contact Names & Chats Sync
    const syncContactsList = (
      list: Array<{ id?: string; jid?: string; phoneNumber?: string; name?: string | null; notify?: string | null; verifiedName?: string | null }>
    ) => {
      for (const c of list) {
        const digits = resolvePhoneFromJid(c.id, c.jid, c.phoneNumber);
        const name = c.name || c.notify || c.verifiedName;
        if (digits) {
          recordWaKnownPeer(digits, { whatsappName: name || undefined, inContacts: true });
        }
        if (contactProfileHandler && digits && name) {
          void contactProfileHandler({
            phoneE164: `+${digits}`,
            whatsappName: name,
          }).catch(() => {});
        }
      }
    };
    socket.ev.on('contacts.upsert', syncContactsList);
    socket.ev.on('contacts.update', syncContactsList);
    socket.ev.on('chats.upsert', (chats) => {
      for (const ch of chats || []) {
        if (ch.id && !ch.id.endsWith('@g.us') && !ch.id.endsWith('@newsletter')) {
          const chExtra = ch as { id?: string; pnJid?: string; name?: string | null };
          const digits = resolvePhoneFromJid(chExtra.id, chExtra.pnJid);
          if (digits) {
            recordWaKnownPeer(digits, {
              whatsappName: chExtra.name || undefined,
              hasChat: true,
            });
          }
        }
      }
    });

    // 5. Live Presence (Online / Typing / Recording / Last Seen)
    socket.ev.on('presence.update', ({ id, presences }) => {
      if (!presenceUpdateHandler || !presences) return;
      const digits = extractPhoneFromJid(id);
      if (!digits) return;
      const firstEntry = Object.values(presences)[0];
      if (!firstEntry) return;
      const raw = firstEntry.lastKnownPresence;
      const status: PresenceSyncPayload['status'] =
        raw === 'composing'
          ? 'composing'
          : raw === 'recording'
            ? 'recording'
            : raw === 'available'
              ? 'available'
              : 'unavailable';
      const lastSeenAt =
        typeof firstEntry.lastSeen === 'number' && firstEntry.lastSeen > 0
          ? new Date(firstEntry.lastSeen * 1000).toISOString()
          : null;
      presenceUpdateHandler({
        phoneE164: `+${digits}`,
        status,
        lastSeenAt,
      });
    });
  } catch (err) {
    touchState({
      status: 'disconnected',
      lastError: err instanceof Error ? err.message : 'Failed to initialize WhatsApp socket.',
    });
  } finally {
    initializing = false;
  }

  return getWhatsAppSessionStatus();
}

export async function resetWhatsAppSession(): Promise<WhatsAppSessionStatus> {
  manualDisconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      sock.end(new Error('Session reset requested'));
    } catch {
      // Ignore close errors
    }
    sock = null;
  }
  clearAuthDirectory();
  touchState({
    status: 'connecting',
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    userName: null,
    lastError: null,
  });
  return initWhatsAppEngine();
}

export async function disconnectWhatsAppSession(): Promise<WhatsAppSessionStatus> {
  manualDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      if (stateSnapshot.status === 'open') {
        await sock.logout();
      } else {
        sock.end(new Error('Disconnected by admin'));
      }
    } catch {
      // Ignore logout errors
    }
    sock = null;
  }
  clearAuthDirectory();
  touchState({
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    userName: null,
    lastError: null,
  });
  return getWhatsAppSessionStatus();
}

export async function requestWhatsAppPairingCode(phoneRaw: string): Promise<{
  ok: boolean;
  pairingCode?: string;
  error?: string;
}> {
  const digits = String(phoneRaw || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    return {
      ok: false,
      error: 'Enter a valid international phone number without "+" (e.g., 923001234567).',
    };
  }

  if (stateSnapshot.status === 'open') {
    return {
      ok: false,
      error: 'WhatsApp is already linked. Click Reset QR / Unlink first to pair a different number.',
    };
  }

  try {
    if (!sock) {
      await resetWhatsAppSession();
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (!sock) {
      return { ok: false, error: 'WhatsApp socket is not ready yet. Please try again.' };
    }
    const rawCode = await sock.requestPairingCode(digits);
    const formatted =
      rawCode && rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
    touchState({ pairingCode: formatted, lastError: null });
    return { ok: true, pairingCode: formatted };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to request pairing code.';
    touchState({ lastError: message });
    return { ok: false, error: message };
  }
}

export async function sendWhatsAppTextMessage(params: {
  toE164: string;
  body: string;
}): Promise<{ ok: boolean; meta_message_id?: string; error?: string }> {
  if (!sock || stateSnapshot.status !== 'open') {
    return {
      ok: false,
      error: 'WhatsApp device is not linked. Scan the QR code or enter the pairing code in WhatsApp Link.',
    };
  }

  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace('@s.whatsapp.net', '')) {
    return { ok: false, error: 'Invalid recipient phone number.' };
  }

  try {
    const sent = await sock.sendMessage(jid, { text: params.body });
    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_${Date.now()}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to send WhatsApp text message.',
    };
  }
}

export async function sendWhatsAppAudioMessage(params: {
  toE164: string;
  buffer: Buffer;
  mimetype?: string;
  ptt?: boolean;
}): Promise<{ ok: boolean; meta_message_id?: string; error?: string }> {
  if (!sock || stateSnapshot.status !== 'open') {
    return {
      ok: false,
      error: 'WhatsApp device is not linked. Scan the QR code in WhatsApp Link first.',
    };
  }

  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace('@s.whatsapp.net', '')) {
    return { ok: false, error: 'Invalid recipient phone number.' };
  }

  try {
    const sent = await sock.sendMessage(jid, {
      audio: params.buffer,
      mimetype: params.mimetype || 'audio/mp4',
      ptt: params.ptt ?? true,
    });
    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_audio_${Date.now()}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to send WhatsApp voice note.',
    };
  }
}

export async function sendWhatsAppMediaMessage(params: {
  toE164: string;
  mediaType: 'image' | 'video' | 'document' | 'audio';
  buffer: Buffer;
  mimetype: string;
  fileName?: string;
  caption?: string;
}): Promise<{ ok: boolean; meta_message_id?: string; error?: string }> {
  if (!sock || stateSnapshot.status !== 'open') {
    return {
      ok: false,
      error: 'WhatsApp device is not linked. Scan the QR code in WhatsApp Link first.',
    };
  }

  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace('@s.whatsapp.net', '')) {
    return { ok: false, error: 'Invalid recipient phone number.' };
  }

  try {
    let sent;
    if (params.mediaType === 'image') {
      sent = await sock.sendMessage(jid, {
        image: params.buffer,
        mimetype: params.mimetype || 'image/jpeg',
        caption: params.caption || undefined,
      });
    } else if (params.mediaType === 'video') {
      sent = await sock.sendMessage(jid, {
        video: params.buffer,
        mimetype: params.mimetype || 'video/mp4',
        caption: params.caption || undefined,
      });
    } else if (params.mediaType === 'audio') {
      sent = await sock.sendMessage(jid, {
        audio: params.buffer,
        mimetype: params.mimetype || 'audio/mpeg',
        ptt: true,
      });
    } else {
      sent = await sock.sendMessage(jid, {
        document: params.buffer,
        mimetype: params.mimetype || 'application/octet-stream',
        fileName: params.fileName || 'document',
        caption: params.caption || undefined,
      });
    }

    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_media_${Date.now()}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Failed to send WhatsApp ${params.mediaType}.`,
    };
  }
}
