import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { supabase } from './supabaseClient.js';
import { supabaseAdmin } from './supabaseAdminClient.js';

const USERS_FILE = path.join(process.cwd(), 'data', 'users.json');
const USERS_CLOUD_KEY = 'configs/users.json.gz';
const BUCKET_NAME = 'ladder_backups';
const isOfflineMode = process.env.OFFLINE_CACHE_MODE === 'true' || process.env.VITE_OFFLINE_CACHE_MODE === 'true';

let cachedUsers = null;
let usersCloudSyncTimeout = null;

function syncUsersToCloud(users) {
  if (!supabaseAdmin) return;
  try {
    const raw = JSON.stringify(users || []);
    const compressed = zlib.gzipSync(Buffer.from(raw, 'utf-8'));
    supabaseAdmin.storage
      .from(BUCKET_NAME)
      .upload(USERS_CLOUD_KEY, compressed, { upsert: true, contentType: 'application/gzip' })
      .then(({ error }) => {
        if (error) console.warn('[DB Users] Cloud backup warning:', error.message);
        else console.log(`[DB Users] Backed up ${users.length} users to Supabase storage (${(compressed.length / 1024).toFixed(1)} KB).`);
      })
      .catch(err => console.warn('[DB Users] Cloud backup error:', err.message));
  } catch (err) {
    console.warn('[DB Users] Cloud backup failed:', err.message);
  }
}

function debouncedSyncUsersToCloud(users) {
  if (usersCloudSyncTimeout) clearTimeout(usersCloudSyncTimeout);
  usersCloudSyncTimeout = setTimeout(() => {
    syncUsersToCloud(users);
  }, 1000);
}

function readLocalUsers() {
  if (cachedUsers !== null) return cachedUsers;
  try {
    if (fs.existsSync(USERS_FILE)) {
      const content = fs.readFileSync(USERS_FILE, 'utf-8');
      cachedUsers = JSON.parse(content || '[]');
      return cachedUsers;
    }
  } catch (e) {
    console.warn('[DB Users] Failed to read users.json:', e.message);
  }
  cachedUsers = [];
  return cachedUsers;
}

function writeLocalUsers(users) {
  try {
    cachedUsers = users;
    fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
    const tmpFile = `${USERS_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(users, null, 2), 'utf-8');
    fs.renameSync(tmpFile, USERS_FILE);
    debouncedSyncUsersToCloud(users);
  } catch (e) {
    console.warn('[DB Users] Failed to write users.json:', e.message);
  }
}

// Startup restore from cloud: load from Supabase Cloud Storage on cold boot
async function initUsersFromCloud() {
  if (!supabaseAdmin) return;
  try {
    const { data, error } = await supabaseAdmin.storage
      .from(BUCKET_NAME)
      .download(USERS_CLOUD_KEY);
    if (!error && data) {
      const arrayBuffer = await data.arrayBuffer();
      const decompressed = zlib.gunzipSync(Buffer.from(arrayBuffer)).toString('utf-8');
      const restored = JSON.parse(decompressed);
      if (Array.isArray(restored) && restored.length > 0) {
        cachedUsers = restored;
        try {
          fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
          const tmpFile = `${USERS_FILE}.tmp`;
          fs.writeFileSync(tmpFile, JSON.stringify(restored, null, 2), 'utf-8');
          fs.renameSync(tmpFile, USERS_FILE);
        } catch (_) {}
        console.log(`[DB Users] Restored ${restored.length} users from Supabase cloud storage (active cloud authority).`);
      }
    }
  } catch (e) {
    console.warn('[DB Users] Cloud restore warning:', e.message);
  }
}
const usersInitPromise = initUsersFromCloud().catch(() => {});

async function readLocalUsersAsync() {
  const local = readLocalUsers();
  if (local.length > 0) return local;
  await usersInitPromise;
  return readLocalUsers();
}

// Table name mapping helper (e.g. daily_pnl_logs -> pnl_history)
function getSupabaseTableName(tableName) {
  if (tableName === 'daily_pnl_logs') return 'pnl_history';
  return tableName;
}

// ─── In-Memory Cache ─────────────────────────────────────────────────────────
const dbCache = new Map();
// Share cold table reads between concurrent API requests (for example the
// dashboard's parallel summary/holdings/liabilities calls during startup).
const pendingSelects = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// ─── Snapshot Paths ───────────────────────────────────────────────────────────
const DATA_DIR = path.join(process.cwd(), 'data');
const SNAPSHOT_FILE     = path.join(DATA_DIR, 'db_cache_snapshot.json');
const SNAPSHOT_TMP      = path.join(DATA_DIR, 'db_cache_snapshot.tmp.json');
const SNAPSHOT_BAK      = path.join(DATA_DIR, 'db_cache_snapshot.bak.json');
const SNAPSHOT_GZ       = path.join(DATA_DIR, 'db_cache_snapshot.json.gz');

// ─── WAL (Write-Ahead Log) ────────────────────────────────────────────────────
// appendToWal is imported lazily to avoid circular deps at module load time.
let _appendToWal = null;
function getWalAppender() {
  if (!_appendToWal) {
    try {
      // Dynamic import evaluated once and cached
      import('./services/walFlusherService.js').then(mod => {
        _appendToWal = mod.appendToWal;
      });
    } catch (e) {
      // WAL not available — will be retried next call
    }
  }
  return _appendToWal;
}

function recordToWal(operation, table, id, payload) {
  try {
    const appender = getWalAppender();
    if (appender) {
      appender(operation, table, id, payload);
    } else {
      // Direct file write as emergency fallback if the import hasn't resolved yet
      const WAL_FILE = path.join(DATA_DIR, 'pending_writes.json');
      let entries = [];
      try {
        if (fs.existsSync(WAL_FILE)) entries = JSON.parse(fs.readFileSync(WAL_FILE, 'utf-8') || '[]');
      } catch (_) { /* ignore */ }
      entries.push({
        operation, table, id: String(id), payload,
        failedAt: new Date().toISOString(),
        lastAttemptAt: new Date().toISOString(),
        retryCount: 0
      });
      fs.writeFileSync(WAL_FILE, JSON.stringify(entries, null, 2), 'utf-8');
    }
  } catch (e) {
    console.error('[DB WAL] CRITICAL: Could not record to WAL:', e.message);
  }
}

// ─── Checksum Helpers ─────────────────────────────────────────────────────────
function computeChecksum(tablesObj) {
  try {
    return crypto.createHash('sha256').update(JSON.stringify(tablesObj)).digest('hex');
  } catch (e) {
    return null;
  }
}

function verifyChecksum(snapshot) {
  if (!snapshot.checksum || !snapshot.tables) return false;
  const expected = computeChecksum(snapshot.tables);
  return expected === snapshot.checksum;
}

// ─── Debounced Snapshot Save ──────────────────────────────────────────────────
let saveTimeout = null;
export function debouncedSaveSnapshot() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    saveCacheSnapshotToDisk();
  }, 2000);
}

/**
 * Atomic two-phase snapshot write with SHA-256 checksum and .bak redundancy.
 * Phase 1: Write to .tmp
 * Phase 2: Atomic rename .tmp -> primary
 * Phase 3: Copy primary -> .bak
 */
export function saveCacheSnapshotToDisk({ allowEmptyReplacement = false, allowEmptyTables = [] } = {}) {
  try {
    const serialized = {};
    for (const [key, entry] of dbCache.entries()) {
      serialized[key] = { data: entry.data, timestamp: entry.timestamp };
    }

    // A few maintenance scripts run in their own Node process and may only
    // populate the table they changed (for example pnl_history after an EOD
    // rebuild). If cache is partial (< 5 tables), merge untouched tables from the last verified snapshot.
    if (dbCache.size < 5) {
      const previous = readAndVerifySnapshot(SNAPSHOT_FILE) || readAndVerifySnapshot(SNAPSHOT_BAK);
      if (previous?.tables) {
        for (const [key, previousEntry] of Object.entries(previous.tables)) {
          const current = serialized[key];
          if (!current) {
            serialized[key] = previousEntry;
            continue;
          }
          const explicitlyAllowedEmpty = allowEmptyReplacement || allowEmptyTables.includes(key);
          if (!explicitlyAllowedEmpty && Array.isArray(previousEntry.data) && previousEntry.data.length > 0 && Array.isArray(current.data) && current.data.length === 0) {
            console.warn(`[DB Cache] Ignoring empty ${key} replacement; verified snapshot contains ${previousEntry.data.length} rows.`);
            serialized[key] = previousEntry;
          }
        }
      }
    }

    // Do not let a delayed per-table debounce overwrite an explicit full
    // snapshot operation with a less complete view of the cache.
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    const checksum = computeChecksum(serialized);
    const payload = JSON.stringify({ savedAt: Date.now(), checksum, tables: serialized });

    // Phase 1: Write to temp file
    fs.writeFileSync(SNAPSHOT_TMP, payload, 'utf-8');
    
    // Phase 2: Atomic rename to primary with Windows retry / copy fallback
    let renamed = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(SNAPSHOT_TMP, SNAPSHOT_FILE);
        renamed = true;
        break;
      } catch (err) {
        if (err.code === 'EPERM' || err.code === 'EBUSY') {
          // File lock race on Windows NTFS (e.g. anti-virus, indexing, parallel reader)
          const delayUntil = Date.now() + 50;
          while (Date.now() < delayUntil) {}
        } else {
          throw err;
        }
      }
    }

    if (!renamed) {
      // Fallback: Copy and unlink temp file if rename remains locked
      fs.copyFileSync(SNAPSHOT_TMP, SNAPSHOT_FILE);
      try { fs.unlinkSync(SNAPSHOT_TMP); } catch (_) {}
    }

    // Phase 3: Copy to backup and write seed gz
    fs.copyFileSync(SNAPSHOT_FILE, SNAPSHOT_BAK);
    try {
      const compressed = zlib.gzipSync(Buffer.from(payload, 'utf-8'));
      fs.writeFileSync(SNAPSHOT_GZ, compressed);
    } catch (_) {}
  } catch (e) {
    console.warn('[DB Cache] Failed to save atomic disk snapshot:', e.message);
  }
}

/**
 * Read and verify a snapshot file. Returns parsed snapshot or null.
 */
function readAndVerifySnapshot(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const snapshot = JSON.parse(raw);
    if (!snapshot || !snapshot.tables) return null;
    if (snapshot.checksum && !verifyChecksum(snapshot)) {
      console.error(`[DB Cache] CHECKSUM MISMATCH on ${path.basename(filePath)}. File may be corrupted.`);
      return null;
    }
    return snapshot;
  } catch (e) {
    console.warn(`[DB Cache] Failed to read/parse ${path.basename(filePath)}:`, e.message);
    return null;
  }
}

export function restoreCacheSnapshotFromDisk() {
  try {
    // 0. Auto-unpack compressed seed snapshot if primary doesn't exist (e.g. fresh cloud container)
    if (!fs.existsSync(SNAPSHOT_FILE) && fs.existsSync(SNAPSHOT_GZ)) {
      try {
        console.log('[DB Cache] Decompressing seed snapshot from db_cache_snapshot.json.gz...');
        const gzBuf = fs.readFileSync(SNAPSHOT_GZ);
        const decompressed = zlib.gunzipSync(gzBuf);
        fs.writeFileSync(SNAPSHOT_FILE, decompressed, 'utf-8');
        console.log('[DB Cache] Seed snapshot unpacked successfully.');
      } catch (gzErr) {
        console.warn('[DB Cache] Failed to unpack seed .gz snapshot:', gzErr.message);
      }
    }

    // Try primary first, then .bak fallback
    let snapshot = readAndVerifySnapshot(SNAPSHOT_FILE);
    if (!snapshot) {
      console.warn('[DB Cache] Primary snapshot failed validation — trying .bak fallback...');
      snapshot = readAndVerifySnapshot(SNAPSHOT_BAK);
    }
    if (!snapshot) {
      console.error('[DB Cache] Both primary and .bak snapshots failed validation. Falling back to Supabase cold-fetch.');
      return false;
    }

    // Strip known test artifact holding & transactions permanently
    const KNOWN_DUPLICATE_HOLDING_IDS = new Set(['443a9aff-f457-4c80-90a1-9157172cfaa9']);
    const KNOWN_TEST_TRANSACTION_IDS = new Set(['1f19acd5-9820-4ce0-883e-e7ab8c7884ea', '68ede23f-ab82-4cbb-9aa2-6dd60798c715']);

    if (snapshot.tables.holdings && Array.isArray(snapshot.tables.holdings.data)) {
      snapshot.tables.holdings.data = snapshot.tables.holdings.data.filter(h => !KNOWN_DUPLICATE_HOLDING_IDS.has(h.id));
    }
    if (snapshot.tables.transactions && Array.isArray(snapshot.tables.transactions.data)) {
      snapshot.tables.transactions.data = snapshot.tables.transactions.data.filter(t => !KNOWN_TEST_TRANSACTION_IDS.has(t.id) && !KNOWN_DUPLICATE_HOLDING_IDS.has(t.holding_id));
    }

    let count = 0;
    let rows = 0;
    const now = Date.now();
    for (const [key, entry] of Object.entries(snapshot.tables)) {
      dbCache.set(key, { ...entry, timestamp: now });
      count++;
      if (Array.isArray(entry.data)) rows += entry.data.length;
    }
    const ageHours = snapshot.savedAt ? ((Date.now() - snapshot.savedAt) / 3600000).toFixed(1) : '0.0';
    console.log(`[DB Cache] Restored ${count} tables (${rows} rows) from local disk snapshot (0 Supabase egress). Age: ${ageHours}h`);
    return true;
  } catch (e) {
    console.warn('[DB Cache] Failed to restore disk snapshot:', e.message);
  }
  return false;
}

export function initDatabase() {
  if (isOfflineMode) {
    console.log('[Database] Operating in 100% OFFLINE LOCAL CACHE MODE. Zero Supabase egress guaranteed.');
  } else {
    console.log('[Database] Connected to Supabase Cloud PostgreSQL engine with In-Memory Egress Guard.');
  }
}

const WRITE_THROUGH_PERSISTENT_TABLES = new Set([
  'transactions',
  'holdings',
  'dividends',
  'categories',
  'liabilities'
]);

export function getCacheEntry(tableName) {
  const entry = dbCache.get(tableName);
  if (!entry) return null;
  // Write-through tables are kept resident in Node.js RAM and updated in-place (Rule 18).
  // Never evict them from memory to prevent cloud egress spikes, table truncation, or race conditions.
  if (WRITE_THROUGH_PERSISTENT_TABLES.has(tableName)) {
    return entry.data;
  }
  if (!isOfflineMode && (Date.now() - entry.timestamp > CACHE_TTL_MS)) {
    dbCache.delete(tableName);
    return null;
  }
  return entry.data;
}

export function setCacheEntry(tableName, data) {
  dbCache.set(tableName, { data, timestamp: Date.now() });
  debouncedSaveSnapshot();
}

/**
 * Update a single cached row directly in RAM without invalidating or re-fetching the table.
 */
export function updateCacheRow(tableName, id, updates) {
  const sTable = getSupabaseTableName(tableName);
  const entry = dbCache.get(sTable);
  if (entry && Array.isArray(entry.data)) {
    const idx = entry.data.findIndex(r => String(r.id) === String(id));
    if (idx !== -1) {
      entry.data[idx] = { ...entry.data[idx], ...updates };
      debouncedSaveSnapshot();
      return entry.data[idx];
    }
  }
  return null;
}

export function invalidateCache(tableName) {
  if (!tableName) {
    dbCache.clear();
    console.log('[DB Cache] Invalidated entire in-memory cache.');
    return;
  }
  const sTable = getSupabaseTableName(tableName);

  // STRICT RULE: Write-through tables are kept resident in RAM and updated in-place.
  // Never evict them to prevent cloud egress spikes, dropped data, or race conditions.
  if (['transactions', 'holdings', 'dividends', 'categories', 'liabilities'].includes(sTable)) {
    return;
  }

  dbCache.delete(sTable);

  if (sTable === 'loan_amortization') {
    dbCache.delete('loan_amortization');
  }
  if (sTable === 'pnl_history' || sTable === 'daily_pnl_logs') {
    dbCache.delete('pnl_history');
  }
  if (sTable === 'sips' || sTable === 'recurring_sips' || sTable === 'sip_history') {
    dbCache.delete('sips');
    dbCache.delete('recurring_sips');
    dbCache.delete('sip_history');
  }
}

/**
 * Surgically removes a single row by ID from a write-through cached table.
 */
export function removeFromCache(tableName, id) {
  const sTable = getSupabaseTableName(tableName);
  const entry = dbCache.get(sTable);
  if (entry && Array.isArray(entry.data)) {
    const before = entry.data.length;
    entry.data = entry.data.filter(r => String(r.id) !== String(id));
    if (entry.data.length !== before) {
      debouncedSaveSnapshot();
    }
  }
}

/**
 * Force-evicts a table from the cache, bypassing write-through protection.
 * ONLY for bulk destructive operations (restore backup, import wipe).
 */
export function forceEvict(tableName) {
  const sTable = getSupabaseTableName(tableName);
  dbCache.delete(sTable);
  debouncedSaveSnapshot();
  console.log(`[DB Cache] Force-evicted '${sTable}' (destructive operation path).`);
}

/**
 * Returns the full current dbCache map — used by backup to read canonical data.
 */
export function getFullCacheSnapshot() {
  const result = {};
  for (const [key, entry] of dbCache.entries()) {
    result[key] = Array.isArray(entry.data) ? entry.data : [];
  }
  return result;
}

function ensureTableCached(sTable) {
  if (!dbCache.has(sTable)) {
    restoreCacheSnapshotFromDisk();
  }
}

// Supabase Async Database Interface with WAL, Mandatory Pagination Guard & In-Memory Cache
export const db = {
  select: async (tableName, options = {}) => {
    if (tableName === 'users') {
      return readLocalUsersAsync();
    }

    const { forceRefresh = false } = options;
    const sTable = getSupabaseTableName(tableName);

    // 1. Check in-memory cache first
    let cached = getCacheEntry(sTable);
    if (cached !== null && Array.isArray(cached) && cached.length > 0 && !forceRefresh) {
      return cached;
    }

    // 2. Try restoring from local disk snapshot before any cloud call if cache is missing or empty
    if (cached === null || (Array.isArray(cached) && cached.length === 0)) {
      restoreCacheSnapshotFromDisk();
      cached = getCacheEntry(sTable);
      if (cached !== null && Array.isArray(cached) && cached.length > 0 && !forceRefresh) {
        return cached;
      }
    }

    // 3. If in offline mode, return whatever is in cache or initialize empty array
    if (isOfflineMode) {
      const fallback = cached || [];
      setCacheEntry(sTable, fallback);
      return fallback;
    }

    // 4. Coalesce concurrent cold reads, retaining explicit pagination and the
    // existing cache fallback. This avoids duplicate full-table downloads when
    // independent routes request the same large table at startup.
    let allRows = [];
    let pending = pendingSelects.get(sTable);
    if (!pending || forceRefresh) {
      pending = (async () => {
        const rows = [];
        let from = 0;
        const batchSize = 1000;
        while (true) {
          const { data, error } = await supabase
            .from(sTable)
            .select('*')
            .range(from, from + batchSize - 1);
          if (error) throw error;
          if (!data || data.length === 0) break;
          rows.push(...data);
          if (data.length < batchSize) break;
          from += batchSize;
        }
        return rows;
      })();
      pendingSelects.set(sTable, pending);
    }
    try {
      allRows = await pending;
    } catch (netErr) {
      console.warn(`[DB Select Network/Egress Warning - ${sTable}]:`, netErr.message);
      if (cached !== null && Array.isArray(cached) && cached.length > 0) return cached;
    } finally {
      if (pendingSelects.get(sTable) === pending) pendingSelects.delete(sTable);
    }

    if (allRows.length > 0) {
      setCacheEntry(sTable, allRows);
      return allRows;
    }

    // Never wipe out an existing cached collection if cloud returned empty/error
    if (cached !== null && Array.isArray(cached) && cached.length > 0) {
      return cached;
    }

    // Final fallback to disk snapshot before giving up
    restoreCacheSnapshotFromDisk();
    const diskCached = getCacheEntry(sTable);
    if (diskCached !== null && Array.isArray(diskCached) && diskCached.length > 0) {
      return diskCached;
    }

    return cached || [];
  },

  selectWhere: async (tableName, matchObj, options = {}) => {
    if (tableName === 'users') {
      const users = await readLocalUsersAsync();
      if (!matchObj || Object.keys(matchObj).length === 0) return users;
      return users.filter(row => {
        return Object.entries(matchObj).every(([k, v]) => row[k] === v);
      });
    }

    const { forceRefresh = false } = options;
    const sTable = getSupabaseTableName(tableName);

    // Filter resident in-memory cached rows first (0 Supabase egress)
    const allRows = await db.select(sTable, { forceRefresh });
    if (Array.isArray(allRows)) {
      if (!matchObj || Object.keys(matchObj).length === 0) return allRows;
      return allRows.filter(row => {
        return Object.entries(matchObj).every(([k, v]) => String(row[k]) === String(v));
      });
    }

    return [];
  },

  insert: async (tableName, row) => {
    if (tableName === 'users') {
      const users = readLocalUsers();
      const nextId = users.length ? Math.max(...users.map(u => Number(u.id) || 0)) + 1 : 1;
      const newUser = { id: nextId, ...row };
      users.push(newUser);
      writeLocalUsers(users);
      return newUser;
    }

    const sTable = getSupabaseTableName(tableName);
    ensureTableCached(sTable);

    const newId = row.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    const insertedRow = { id: newId, created_at: new Date().toISOString(), ...row };

    // Write-through update: push directly to RAM cache
    let cached = dbCache.get(sTable);
    if (!cached || !Array.isArray(cached.data)) {
      const rows = await db.select(sTable);
      cached = dbCache.get(sTable);
    }
    if (cached && Array.isArray(cached.data)) {
      cached.data.push(insertedRow);
    } else {
      setCacheEntry(sTable, [insertedRow]);
    }
    debouncedSaveSnapshot();

    // Dual-write to Supabase (Ingress is always attempted) — record to WAL on any failure
    try {
      let supaRow = { ...insertedRow };
      if (sTable === 'transactions' && supaRow.type) {
        if (supaRow.type === 'DEPOSIT') supaRow.type = 'CREDIT';
        else if (supaRow.type === 'WITHDRAWAL') supaRow.type = 'DEBIT';
      }
      const { error } = await supabase.from(sTable).insert(supaRow);
      if (error) {
        console.warn(`[DB Insert Supabase Warning - ${sTable}]:`, error.message);
        recordToWal('insert', sTable, newId, supaRow);
      }
    } catch (e) {
      console.warn(`[DB Insert Network Exception - ${sTable}]:`, e.message);
      recordToWal('insert', sTable, newId, insertedRow);
    }

    return insertedRow;
  },

  update: async (tableName, id, updates) => {
    if (tableName === 'users') {
      const users = readLocalUsers();
      const idx = users.findIndex(u => String(u.id) === String(id));
      if (idx !== -1) {
        users[idx] = { ...users[idx], ...updates };
        writeLocalUsers(users);
        return users[idx];
      }
      return null;
    }

    const sTable = getSupabaseTableName(tableName);
    ensureTableCached(sTable);

    // Write-through update: mutate in-memory cache directly
    const cached = dbCache.get(sTable);
    let updatedRow = null;
    if (cached && Array.isArray(cached.data)) {
      const idx = cached.data.findIndex(u => String(u.id) === String(id));
      if (idx !== -1) {
        cached.data[idx] = { ...cached.data[idx], ...updates, updated_at: new Date().toISOString() };
        updatedRow = cached.data[idx];
        debouncedSaveSnapshot();
      }
    }

    // Dual-write to Supabase (Ingress is always attempted) — record to WAL on any failure
    try {
      let supaUpdates = { ...updates };
      if (sTable === 'holdings') {
        delete supaUpdates.day_change;
        delete supaUpdates.day_change_pct;
        delete supaUpdates.market_cap;
        delete supaUpdates.market_cap_cr;
        delete supaUpdates.quote_date;
      }
      if (sTable === 'transactions' && supaUpdates.type) {
        if (supaUpdates.type === 'DEPOSIT') supaUpdates.type = 'CREDIT';
        else if (supaUpdates.type === 'WITHDRAWAL') supaUpdates.type = 'DEBIT';
      }
      if (Object.keys(supaUpdates).length > 0) {
        const { error } = await supabase.from(sTable).update(supaUpdates).eq('id', id);
        if (error) {
          console.warn(`[DB Update Supabase Warning - ${sTable}]:`, error.message);
          recordToWal('update', sTable, id, supaUpdates);
        }
      }
    } catch (e) {
      console.warn(`[DB Update Network Exception - ${sTable}]:`, e.message);
      recordToWal('update', sTable, id, updates);
    }

    return updatedRow || { id, ...updates };
  },

  delete: async (tableName, id) => {
    if (tableName === 'users') {
      let users = readLocalUsers();
      users = users.filter(u => String(u.id) !== String(id));
      writeLocalUsers(users);
      return true;
    }

    const sTable = getSupabaseTableName(tableName);
    ensureTableCached(sTable);

    // Write-through update: remove from RAM cache directly
    const cached = dbCache.get(sTable);
    if (cached && Array.isArray(cached.data)) {
      cached.data = cached.data.filter(u => String(u.id) !== String(id));
      debouncedSaveSnapshot();
    }

    // Dual-write delete to Supabase (Ingress is always attempted) — record to WAL on any failure
    try {
      const { error } = await supabase.from(sTable).delete().eq('id', id);
      if (error) {
        console.warn(`[DB Delete Supabase Warning - ${sTable}]:`, error.message);
        recordToWal('delete', sTable, id, { id });
      }
    } catch (e) {
      console.warn(`[DB Delete Network Exception - ${sTable}]:`, e.message);
      recordToWal('delete', sTable, id, { id });
    }

    return true;
  },

  invalidateCache: (tableName) => {
    invalidateCache(tableName);
  },

  removeFromCache: (tableName, id) => {
    removeFromCache(tableName, id);
  },

  forceEvict: (tableName) => {
    forceEvict(tableName);
  },

  saveCacheSnapshotToDisk: (opts) => {
    return saveCacheSnapshotToDisk(opts);
  }
};

// Preload high-frequency tables into the in-memory cache on server startup.
// Restores from disk snapshot first to eliminate cold-start egress completely.
export async function warmCache({ forceRefresh = false } = {}) {
  const tables = [
    'categories',
    'holdings',
    'liabilities',
    'dividends',
    'transactions',
    'sips',
    'sip_history',
    'asset_metadata',
    'mutual_fund_holdings'
  ];

  // 1. Restore from disk snapshot first to avoid cold-start egress (unless forced)
  if (!forceRefresh) {
    const restored = restoreCacheSnapshotFromDisk();
    if (restored || isOfflineMode) {
      console.log('[DB Cache] OFFLINE_CACHE_MODE or snapshot active. 100% of queries served from local memory/disk. Zero Supabase egress.');
      return;
    }
  } else {
    console.log('[DB Cache] Force-refresh requested — skipping disk snapshot, fetching from Supabase...');
    dbCache.clear();
  }

  const start = Date.now();
  let totalRows = 0;

  // Warm standard tables via paginated db.select
  for (const table of tables) {
    if (!forceRefresh && getCacheEntry(table)) continue;
    try {
      const rows = await db.select(table, { forceRefresh });
      totalRows += rows.length;
    } catch (e) {
      console.warn(`[DB Cache] Failed to warm ${table}:`, e.message);
    }
  }

  // Warm pnl_history separately — fetch latest 365 records only (avoids loading 6,900+ rows)
  if (forceRefresh || !getCacheEntry('pnl_history')) {
    try {
      const { data: recentEod } = await supabase
        .from('pnl_history')
        .select('*')
        .order('log_date', { ascending: false })
        .limit(365);
      if (recentEod && recentEod.length > 0) {
        setCacheEntry('pnl_history', recentEod.slice().reverse());
        totalRows += recentEod.length;
      }
    } catch (e) {
      console.warn('[DB Cache] pnl_history warm-up failed:', e.message);
    }
  }

  saveCacheSnapshotToDisk();
  const duration = Date.now() - start;
  console.log(`[DB Cache] Warmed ${tables.length + 1} tables in ${duration}ms with ${totalRows} total rows.`);
}

export default db;
