// Storage for the leaderboard: one JSON file plus daily backups.
// Vercel Blob (private store) when the project is connected to one, else files under .data/ for local dev.
import { get, put, list } from '@vercel/blob';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';

const DATA_PATH = 'leaderboard/data.json';
const BACKUP_DIR = 'leaderboard/backups/';
const backupPath = (name) => `${BACKUP_DIR}${name}.json`;
const LOCAL_ROOT = new URL('../.data/', import.meta.url);
// Connecting a Blob store sets BLOB_STORE_ID (the SDK then signs in via Vercel OIDC);
// BLOB_READ_WRITE_TOKEN is only set if you opt in to a static token.
export const useBlob = Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);

// On Vercel the disk is read-only, so local files would silently not work.
function assertLocalAllowed() {
  if (process.env.VERCEL) {
    throw new Error('No Blob store connected: in the Vercel project, Storage → connect a Private Blob store, then redeploy');
  }
}

export const empty = () => ({ exercises: [], players: [], counts: {} });

// ---------- raw file access ----------

async function readRaw(path) {
  if (!useBlob) {
    assertLocalAllowed();
    try {
      return { raw: await readFile(new URL(path, LOCAL_ROOT), 'utf8'), etag: null };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  // useCache: false reads straight from origin, so we never see a stale copy.
  const res = await get(path, { access: 'private', useCache: false });
  return res && { raw: await new Response(res.stream).text(), etag: res.blob.etag };
}

// ifMatch: only write if the file is unchanged since we read it (throws
// BlobPreconditionFailedError otherwise). Without ifMatch/overwrite, creating fails if it exists.
async function writeRaw(path, raw, { ifMatch = null, overwrite = false } = {}) {
  if (!useBlob) {
    assertLocalAllowed();
    const file = new URL(path, LOCAL_ROOT);
    await mkdir(new URL('.', file), { recursive: true });
    await writeFile(file, raw);
    return;
  }
  await put(path, raw, {
    access: 'private',
    contentType: 'application/json',
    addRandomSuffix: false,
    ...(ifMatch ? { ifMatch } : { allowOverwrite: overwrite }),
  });
}

// ---------- safety checks ----------

export function assertValid(d) {
  const ok =
    d && typeof d === 'object' &&
    Array.isArray(d.exercises) && Array.isArray(d.players) &&
    d.counts && typeof d.counts === 'object' && !Array.isArray(d.counts) &&
    [...d.exercises, ...d.players].every((x) => typeof x?.id === 'string' && typeof x?.name === 'string');
  if (!ok) throw new Error('Leaderboard data is not in the expected format; refusing to use it');
}

// Players and exercises are only ever soft-deleted, so a save must never drop one.
function assertNothingDropped(prev, next) {
  for (const kind of ['exercises', 'players']) {
    const ids = new Set(next[kind].map((x) => x.id));
    const missing = prev[kind].filter((x) => !ids.has(x.id));
    if (missing.length) throw new Error(`Refusing to save: ${kind} would be lost (${missing.map((x) => x.name).join(', ')})`);
  }
}

// ---------- public API ----------

// A file that can't be read or parsed throws; we never fall back to empty data
// except when the file truly doesn't exist yet.
export async function load() {
  const file = await readRaw(DATA_PATH);
  if (!file) return { data: empty(), raw: null, etag: null };
  const data = JSON.parse(file.raw);
  assertValid(data);
  return { data, raw: file.raw, etag: file.etag };
}

// Saves `data` over the version described by `prev` (from load()).
// The first save of each day (UTC) first copies the previous file to backups/<date>.json.
export async function save(data, prev) {
  assertValid(data);
  if (prev.raw) {
    assertNothingDropped(JSON.parse(prev.raw), data);
    const day = new Date().toISOString().slice(0, 10);
    if (data.lastBackup !== day) {
      await writeRaw(backupPath(day), prev.raw, { overwrite: true });
      data.lastBackup = day;
    }
  }
  await writeRaw(DATA_PATH, JSON.stringify(data), { ifMatch: prev.etag });
}

export async function listBackups() {
  if (!useBlob) {
    const files = await readdir(new URL(BACKUP_DIR, LOCAL_ROOT)).catch(() => []);
    return files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  }
  const names = [];
  let cursor;
  do {
    const page = await list({ prefix: BACKUP_DIR, cursor });
    names.push(...page.blobs.map((b) => b.pathname.slice(BACKUP_DIR.length, -5)));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return names.sort();
}

export async function readBackup(name) {
  const file = await readRaw(backupPath(name));
  if (!file) throw new Error(`No backup named "${name}"`);
  return JSON.parse(file.raw);
}

// Replaces the live data. The current file is backed up first as before-restore-<time>.json.
export async function restore(data) {
  assertValid(data);
  const current = await readRaw(DATA_PATH);
  if (current) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await writeRaw(backupPath(`before-restore-${stamp}`), current.raw, { overwrite: true });
  }
  await writeRaw(DATA_PATH, JSON.stringify(data), { overwrite: true });
}
