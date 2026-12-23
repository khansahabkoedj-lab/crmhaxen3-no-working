import fs from 'node:fs';
import path from 'node:path';
import { getSupabaseAdmin } from './db.ts';

const BUCKET_NAME = 'wa-auth-session';
const SNAPSHOT_KEY = 'wa_session_snapshot.json';

interface CloudSessionSnapshot {
  version: number;
  updated_at: string;
  auth_files: Record<string, string>;
  known_peers_json?: string | null;
}

let bucketReady = false;
let backupTimer: ReturnType<typeof setTimeout> | null = null;
let backupInFlight = false;

async function ensurePrivateBucket(): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb) return false;
  if (bucketReady) return true;
  try {
    const { data: buckets } = await sb.storage.listBuckets();
    if (Array.isArray(buckets) && buckets.some((b) => b.name === BUCKET_NAME)) {
      bucketReady = true;
      return true;
    }
    const { error } = await sb.storage.createBucket(BUCKET_NAME, {
      public: false,
      fileSizeLimit: 10 * 1024 * 1024, // 10 MB
    });
    if (!error || /already exists/i.test(error.message || '')) {
      bucketReady = true;
      return true;
    }
  } catch {
    // Non-fatal: fallback to local disk
  }
  return false;
}

/**
 * Restores Baileys auth_info/ and wa_known_peers.json from private Supabase Storage
 * when starting on an ephemeral cloud host (like Render Free Tier) where local disk resets.
 */
export async function restoreWhatsAppSessionFromCloud(
  authDir: string,
  peersFile: string
): Promise<{ restored: boolean; filesCount: number }> {
  const sb = getSupabaseAdmin();
  if (!sb) return { restored: false, filesCount: 0 };

  // If local creds.json already exists, local session is already fresh — skip overwriting
  const localCredsPath = path.join(authDir, 'creds.json');
  if (fs.existsSync(localCredsPath)) {
    return { restored: false, filesCount: 0 };
  }

  try {
    const ok = await ensurePrivateBucket();
    if (!ok) return { restored: false, filesCount: 0 };

    const { data, error } = await sb.storage.from(BUCKET_NAME).download(SNAPSHOT_KEY);
    if (error || !data) {
      return { restored: false, filesCount: 0 };
    }

    const text = await data.text();
    const snapshot = JSON.parse(text) as CloudSessionSnapshot;
    if (!snapshot || typeof snapshot.auth_files !== 'object' || !snapshot.auth_files['creds.json']) {
      return { restored: false, filesCount: 0 };
    }

    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });

    let filesCount = 0;
    for (const [name, content] of Object.entries(snapshot.auth_files)) {
      const safeName = path.basename(name);
      if (!safeName || !safeName.endsWith('.json') || typeof content !== 'string') continue;
      fs.writeFileSync(path.join(authDir, safeName), content, 'utf8');
      filesCount++;
    }

    if (snapshot.known_peers_json && !fs.existsSync(peersFile)) {
      const dir = path.dirname(peersFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(peersFile, snapshot.known_peers_json, 'utf8');
    }

    return { restored: filesCount > 0, filesCount };
  } catch {
    return { restored: false, filesCount: 0 };
  }
}

async function performCloudBackupNow(authDir: string, peersFile: string): Promise<void> {
  if (backupInFlight) return;
  const sb = getSupabaseAdmin();
  if (!sb) return;
  if (!fs.existsSync(path.join(authDir, 'creds.json'))) return;

  backupInFlight = true;
  try {
    const ok = await ensurePrivateBucket();
    if (!ok) return;

    const authFiles: Record<string, string> = {};
    const entries = fs.readdirSync(authDir);
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(authDir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size < 512 * 1024) {
          authFiles[file] = fs.readFileSync(fullPath, 'utf8');
        }
      } catch {
        // Ignore single file read error
      }
    }

    if (!authFiles['creds.json']) return;

    let knownPeersJson: string | null = null;
    if (fs.existsSync(peersFile)) {
      try {
        const stat = fs.statSync(peersFile);
        if (stat.size < 2 * 1024 * 1024) {
          knownPeersJson = fs.readFileSync(peersFile, 'utf8');
        }
      } catch {
        // Non-fatal
      }
    }

    const payload: CloudSessionSnapshot = {
      version: 1,
      updated_at: new Date().toISOString(),
      auth_files: authFiles,
      known_peers_json: knownPeersJson,
    };

    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    await sb.storage.from(BUCKET_NAME).upload(SNAPSHOT_KEY, buf, {
      contentType: 'application/json',
      upsert: true,
    });
  } catch {
    // Non-fatal: local disk still holds session
  } finally {
    backupInFlight = false;
  }
}

/**
 * Debounced cloud backup of Baileys auth_info/ + known peers to private Supabase Storage.
 */
export function scheduleWhatsAppSessionCloudBackup(authDir: string, peersFile: string): void {
  if (!getSupabaseAdmin()) return;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backupTimer = null;
    void performCloudBackupNow(authDir, peersFile);
  }, 4000);
}

/**
 * Deletes cloud session backup when user explicitly logs out / resets QR.
 */
export async function clearWhatsAppSessionCloudBackup(): Promise<void> {
  if (backupTimer) {
    clearTimeout(backupTimer);
    backupTimer = null;
  }
  const sb = getSupabaseAdmin();
  if (!sb) return;
  try {
    await sb.storage.from(BUCKET_NAME).remove([SNAPSHOT_KEY]);
  } catch {
    // Non-fatal
  }
}
