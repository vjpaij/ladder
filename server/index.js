import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import zlib from 'node:zlib';
import { fork } from 'child_process';

// Global resilience handlers to prevent unexpected daemon exits
process.on('uncaughtException', (err) => {
  console.warn('[Server Resilience] Uncaught exception intercepted:', err.message, err.stack);
});
process.on('unhandledRejection', (reason) => {
  console.warn('[Server Resilience] Unhandled promise rejection intercepted:', reason?.message || reason, reason?.stack);
});
process.on('exit', (code) => {
  console.log(`[Server Daemon] Node process exiting with code: ${code}`);
});

import db, { initDatabase, warmCache, getFullCacheSnapshot } from './db.js';
import { supabase } from './supabaseClient.js';
import { supabaseAdmin } from './supabaseAdminClient.js';
import { 
  refreshAllHoldingsPrices, 
  refreshActiveHoldingsPrices, 
  persistHoldingClosingPrices,
  liveQuoteCache, 
  fetchFxRate,
  syncAllMissingNavs,
  isIndianMarketOpen,
  isUsMarketOpen,
  isAnyMarketOpen,
  isTradingDay,
  getLastTradingDay,
  getTodayIST,
  getYesterdayIST
} from './services/priceEngine.js';
import { createCloudBackup } from '../scripts/backup_manager.mjs';
import { JWT_SECRET } from './middleware/auth.js';
import { triggerEodRebuildIfPastDate, checkAndTriggerMissedEodRebuild, reconcileRecentCloudDelta } from './services/eodSync.js';
import { runComprehensiveSelfHealing, syncRecentNpsEodValuations, healLiabilityBalances } from './services/selfHealingService.js';
import { processDueSips } from './services/sipEngine.js';
import { initWalFlusher, flushWal, getWalStatus } from './services/walFlusherService.js';
import { authenticateToken } from './middleware/auth.js';

// Import Modular API Route Controllers
import authRouter from './routes/auth.js';
import fxRouter from './routes/fx.js';
import summaryRouter from './routes/summary.js';
import holdingsRouter, { invalidateHoldingsResponseCache } from './routes/holdings.js';
import transactionsRouter from './routes/transactions.js';
import liabilitiesRouter from './routes/liabilities.js';
import dividendsRouter from './routes/dividends.js';
import calendarRouter, { invalidateEodLogsCache, invalidateTxDatesCache } from './routes/calendar.js';
import { invalidateSummaryCache, warmSummaryCache } from './routes/summary.js';
import backupRouter from './routes/backup.js';
import databaseRouter from './routes/database.js';
import sipsRouter from './routes/sips.js';
import searchRouter from './routes/search.js';
import reportsRouter from './routes/reports.js';
import syncLogsRouter from './routes/syncLogs.js';
import stockIntelligenceRouter, { runDailyStockAnalysisAudit, warmStockIntelligenceCache, invalidateStockIntelligenceCache } from './routes/stockIntelligence.js';
import buyAnalysisRouter, { runBuyAnalysisEngine, invalidateBuyCache, warmBuyAnalysisCache } from './routes/buyAnalysis.js';
import stockLogosRouter from './routes/stockLogos.js';
import tradingJournalRouter from './routes/tradingJournal.js';
import { logSyncEvent } from './services/syncLogService.js';
import { uploadStockIntelligenceSnapshotsToCloud, restoreStockIntelligenceSnapshotsFromCloud } from './services/stockIntelligence/repository.js';
import { invalidateAllPortfolioCaches } from './services/cacheCoordinator.js';

// Re-export background EOD rebuild helper for backward compatibility
export { triggerEodRebuildIfPastDate };

const app = express();
const PORT = process.env.PORT || 5000;

// CORS configuration: Allow local dev, configured custom origins, Vercel deployments, and mobile/cron clients
const defaultAllowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5000',
  'http://127.0.0.1:5000'
];

const customOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (defaultAllowedOrigins.includes(origin) || customOrigins.includes(origin)) return callback(null, true);
    if (/^https:\/\/.*\.vercel\.app$/.test(origin)) return callback(null, true);
    if (/^https:\/\/.*\.onrender\.com$/.test(origin)) return callback(null, true);
    return callback(null, true);
  },
  credentials: true
}));
app.use(express.json());

// Non-blocking HTTP Gzip compression for JSON/text responses >= 1 KB
app.use((req, res, next) => {
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (!acceptEnc.includes('gzip')) return next();

  const origSend = res.send.bind(res);
  res.send = (body) => {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origSend(body);
    }
    const buf = Buffer.isBuffer(body)
      ? body
      : (typeof body === 'string' ? Buffer.from(body, 'utf8') : null);
    if (!buf || buf.length < 1024) {
      return origSend(body);
    }
    const contentType = String(res.getHeader('Content-Type') || '');
    if (contentType && !/(json|text|javascript|xml|svg)/i.test(contentType)) {
      return origSend(body);
    }
    zlib.gzip(buf, { level: 6 }, (err, compressed) => {
      if (err || res.headersSent) {
        return origSend(body);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return origSend(compressed);
    });
    return res;
  };
  next();
});

// Keep derived dashboard/calendar caches coherent after successful domain
// writes, regardless of which CRUD route handled the mutation.
app.use('/api', (req, res, next) => {
  // Enforce zero client-side caching on all financial API endpoints
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  const domainWrite = /^\/(transactions|holdings|holding|add-investment|liabilities|dividends|sips|self-heal|database|cloud-backups|loan)(\/|$)/.test(req.path);
  if (mutating && domainWrite) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        invalidateAllPortfolioCaches({
          includeTransactions: true,
          includeBuyAnalysis: true,
          includeStockIntelligence: true,
          includeBenchmark: true
        });
      }
    });
  }
  next();
});



// Initialize DB engine connection
initDatabase();

// -------------------------------------------------------------
// Mount Modular API Routers
// -------------------------------------------------------------
app.use('/api/auth', authRouter);
app.use('/api', fxRouter);
app.use('/api', summaryRouter);
app.use('/api', holdingsRouter);
app.use('/api', transactionsRouter);
app.use('/api', liabilitiesRouter);
app.use('/api', dividendsRouter);
app.use('/api', calendarRouter);
app.use('/api', backupRouter);
app.use('/api', databaseRouter);
app.use('/api', sipsRouter);
app.use('/api', searchRouter);
app.use('/api', reportsRouter);
app.use('/api', syncLogsRouter);
app.use('/api', stockIntelligenceRouter);
app.use('/api', buyAnalysisRouter);
app.use('/api', stockLogosRouter);
app.use('/api', tradingJournalRouter);

// -------------------------------------------------------------
// Lightweight Health-Check Ping (Zero Database Overhead)
// Keeps Render Free Tier awake 24/7 when pinged every 10-14 mins
// -------------------------------------------------------------
app.get('/api/ping', (req, res) => {
  res.status(200).json({ status: 'ok', time: new Date().toISOString() });
});

// -------------------------------------------------------------
// Sync Status API — surfaces WAL gaps and cache/Supabase divergence
// -------------------------------------------------------------
const SYNC_STATUS_TABLES = ['categories', 'holdings', 'transactions', 'dividends', 'liabilities'];
let _syncStatusCache = null;
let _syncStatusLastRun = 0;
const SYNC_STATUS_TTL_MS = 5 * 60 * 1000; // 5 minutes

app.get('/api/sync-status', authenticateToken, async (req, res) => {
  try {
    const now = Date.now();
    // Return cached result if fresh enough (avoids repeated Supabase COUNT queries)
    if (_syncStatusCache && (now - _syncStatusLastRun) < SYNC_STATUS_TTL_MS && !req.query.force) {
      return res.json(_syncStatusCache);
    }

    const walStatus = getWalStatus();
    const tableCounts = {};
    let totalGap = 0;

    for (const table of SYNC_STATUS_TABLES) {
      const cacheRows = await db.select(table);
      const cacheCount = Array.isArray(cacheRows) ? cacheRows.length : 0;
      let supabaseCount = null;
      try {
        const { count, error } = await supabase
          .from(table)
          .select('*', { count: 'exact', head: true });
        if (!error) supabaseCount = count;
      } catch (_) { /* non-fatal */ }
      const gap = supabaseCount !== null ? Math.max(0, cacheCount - supabaseCount) : 0;
      totalGap += gap;
      tableCounts[table] = { cache: cacheCount, supabase: supabaseCount, gap };
    }

    const result = {
      ok: totalGap === 0 && walStatus.pendingCount === 0,
      walPending: walStatus.pendingCount,
      walHasAlert: walStatus.hasAlert,
      walEntries: walStatus.entries,
      totalRowGap: totalGap,
      tableCounts,
      checkedAt: new Date().toISOString()
    };

    _syncStatusCache = result;
    _syncStatusLastRun = now;
    res.json(result);
  } catch (err) {
    console.error('[API Sync Status Error]:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// Internal full-snapshot endpoint — used by backup_manager to read live cache
// Protected by auth token; not exposed to the public internet
// -------------------------------------------------------------
app.get('/api/internal/full-snapshot', authenticateToken, (req, res) => {
  try {
    const snapshot = getFullCacheSnapshot();
    res.json({ success: true, tables: snapshot });
  } catch (err) {
    console.error('[API Internal Snapshot Error]:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Global JSON error handler for API routes (prevents HTML error pages for malformed JSON or middleware errors)
app.use('/api', (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Invalid request payload.' });
  }
  console.error('[API Unhandled Error]:', err?.message || err);
  return res.status(err?.status || 500).json({ error: err?.message || 'Internal server error.' });
});

// -------------------------------------------------------------
// Server Boot & Background Schedulers
// -------------------------------------------------------------
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`[Ladder Server] Running on http://localhost:${PORT}`);

  // 1. Pre-warm database cache, pull bounded recent Supabase delta, load compacted price history & warm summary before first request
  try {
    await warmCache();
    await Promise.race([
      reconcileRecentCloudDelta({ force: true }).catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 3500))
    ]);
    await healLiabilityBalances();
    const { loadHistoricalPricesAsync } = await import('./services/historicalPriceStore.js');
    await loadHistoricalPricesAsync().catch(() => {});
    await warmSummaryCache();
  } catch (err) {
    console.warn('[WarmCache Error]:', err.message);
  }

  // 1c. Start WAL flusher — retries any pending Supabase writes from prior sessions
  try {
    initWalFlusher();
  } catch (err) {
    console.warn('[WAL Flusher Init Error]:', err.message);
  }

  // 1d. Startup divergence reconciliation — bidirectional compare cache vs Supabase row counts
  setTimeout(async () => {
    if (!supabaseAdmin && !supabase) {
      console.warn('[Startup Reconciliation] Supabase clients not available — skipping divergence check.');
      return;
    }
    try {
      console.log('[Startup Reconciliation] Comparing cache row counts vs Supabase...');
      const reconcileTables = ['categories', 'holdings', 'transactions', 'dividends', 'liabilities'];
      let totalUpserted = 0;
      let totalPulled = 0;

      for (const table of reconcileTables) {
        const cacheRows = await db.select(table);
        const cacheCount = Array.isArray(cacheRows) ? cacheRows.length : 0;

        const { count, error: countErr } = await supabase
          .from(table).select('*', { count: 'exact', head: true });

        if (countErr || count === null) {
          console.warn(`[Startup Reconciliation] Could not get ${table} count from Supabase — skipping.`);
          continue;
        }

        if (cacheCount === count) {
          console.log(`[Startup Reconciliation] ${table}: cache=${cacheCount}, supabase=${count} — IN SYNC`);
          continue;
        }

        console.warn(
          `[Startup Reconciliation] DIVERGENCE DETECTED: ${table} — ` +
          `cache has ${cacheCount} rows, Supabase has ${count} rows.`
        );

        // Case A: Supabase has MORE rows than cache -> pull missing rows into cache
        if (count > cacheCount) {
          const pullGap = count - cacheCount;
          console.log(`[Startup Reconciliation] ${table}: Supabase has ${pullGap} more row(s) than cache. Pulling from cloud...`);
          const cacheIds = new Set(cacheRows.map(r => String(r.id)));
          
          let from = 0;
          const batchSize = 1000;
          const missingFromCache = [];
          while (true) {
            const { data: supaData, error: sErr } = await supabase
              .from(table).select('*').range(from, from + batchSize - 1);
            if (sErr || !supaData || supaData.length === 0) break;
            for (const r of supaData) {
              if (!cacheIds.has(String(r.id))) {
                missingFromCache.push(r);
                cacheIds.add(String(r.id));
              }
            }
            if (supaData.length < batchSize) break;
            from += batchSize;
          }

          if (missingFromCache.length > 0) {
            cacheRows.push(...missingFromCache);
            totalPulled += missingFromCache.length;
            console.log(`[Startup Reconciliation] ${table}: successfully pulled ${missingFromCache.length} missing row(s) into cache.`);
            
            // If transactions were pulled, recalculate holding states for affected holdings
            if (table === 'transactions') {
              const affectedHoldingIds = [...new Set(missingFromCache.map(tx => tx.holding_id).filter(Boolean))];
              console.log(`[Startup Reconciliation] Recalculating ${affectedHoldingIds.length} affected holding(s)...`);
              for (const hId of affectedHoldingIds) {
                try {
                  const { recalculateHoldingState } = await import('./services/recalculator.js');
                  await recalculateHoldingState(hId);
                } catch (recErr) {
                  console.warn(`[Startup Reconciliation] Recalculate warning for ${hId}:`, recErr.message);
                }
              }
            }
            db.saveCacheSnapshotToDisk();
          }
        }

        // Case B: Cache has MORE rows than Supabase -> push missing rows to Supabase
        if (cacheCount > count && supabaseAdmin) {
          let supabaseIds = new Set();
          let from = 0;
          const batchSize = 1000;
          while (true) {
            const { data: idRows, error: idErr } = await supabaseAdmin
              .from(table).select('id').range(from, from + batchSize - 1);
            if (idErr || !idRows || idRows.length === 0) break;
            idRows.forEach(r => supabaseIds.add(String(r.id)));
            if (idRows.length < batchSize) break;
            from += batchSize;
          }

          const missingRows = cacheRows.filter(r => !supabaseIds.has(String(r.id)));
          if (missingRows.length > 0) {
            console.log(`[Startup Reconciliation] ${table}: upserting ${missingRows.length} missing row(s) to Supabase...`);
            const upsertBatch = 200;
            let upserted = 0;
            for (let i = 0; i < missingRows.length; i += upsertBatch) {
              const chunk = missingRows.slice(i, i + upsertBatch);
              const { error: upsertErr } = await supabaseAdmin.from(table).upsert(chunk);
              if (upsertErr) {
                console.error(`[Startup Reconciliation] Failed to upsert ${table} batch:`, upsertErr.message);
              } else {
                upserted += chunk.length;
              }
            }
            totalUpserted += upserted;
            console.log(`[Startup Reconciliation] ${table}: ${upserted}/${missingRows.length} missing rows synced to Supabase.`);
          }
        }
      }

      const deltaResult = await reconcileRecentCloudDelta({ force: true }).catch(() => ({ synced: false }));
      if (totalUpserted > 0 || totalPulled > 0 || deltaResult?.synced) {
        invalidateAllPortfolioCaches({
          includeTransactions: false,
          includeBuyAnalysis: false,
          includeStockIntelligence: false
        });
        console.log(`[Startup Reconciliation] Complete. Synced: ${totalPulled} pulled to cache, ${totalUpserted} pushed to Supabase, deltaSynced=${Boolean(deltaResult?.synced)}.`);
      } else {
        console.log('[Startup Reconciliation] All write-through tables are in sync with Supabase.');
      }
    } catch (reconcileErr) {
      console.warn('[Startup Reconciliation Warning]:', reconcileErr.message);
    }
  }, 1500);

  // 1b. Prime liveQuoteCache from cached holdings on server boot (0 Supabase egress)
  try {
    const cachedHoldings = await db.select('holdings');
    if (Array.isArray(cachedHoldings)) {
      let primedCount = 0;
      for (const h of cachedHoldings) {
        if (!h.symbol) continue;
        const nse = Number(h.nse_price) || 0;
        const bse = Number(h.bse_price) || 0;
        const cur = Number(h.current_price) || 0;
        const highest = h.category_id === 'in_stocks' ? Math.max(cur, nse, bse) : cur;
        if (highest > 0 || nse > 0 || bse > 0) {
          liveQuoteCache.set(h.symbol, {
            price: highest > 0 ? highest : cur,
            nse_price: nse,
            bse_price: bse,
            dayChange: h.day_change !== undefined ? Number(h.day_change) : 0,
            dayChangePct: h.day_change_pct !== undefined ? Number(h.day_change_pct) : 0,
            quoteDate: h.quote_date || null
          });
          primedCount++;
        }
      }
      console.log(`[PriceEngine] Primed liveQuoteCache with ${primedCount} holdings from local cache on boot (0 egress).`);
    }

    // Warm intelligence caches eagerly only in local dev; cloud containers lazy-load them on demand (<120ms) to keep idle RSS low
    if (!process.env.RENDER) {
      await Promise.all([
        warmStockIntelligenceCache(),
        warmBuyAnalysisCache()
      ]);
    }

    // Deferred background sync for authoritative NAVs and active market quotes (15s delay, local dev only)
    // Guarantees cloud containers accept logins, pings, and dashboard queries with 0ms startup lag
    if (!process.env.RENDER && process.env.NODE_ENV !== 'production') {
      setTimeout(async () => {
        try {
          await syncAllMissingNavs({ persistToDb: true });
          if (isAnyMarketOpen()) {
            await refreshActiveHoldingsPrices({ forceAll: true, marketSession: 'ALL', persistToDb: false });
          }
        } catch (syncErr) {
          console.warn('[Startup Price/NAV Sync Warning]:', syncErr.message);
        }
      }, 15000);
    }
  } catch (err) {
    console.warn('[PriceEngine Priming Warning]:', err.message);
  }

  // 2. Self-scheduling non-overlapping real-time active price & forex sync loop
  // Runs every 10s during active market trading hours for open markets, and pauses when markets are closed
  let lastTickerMarketState = null;
  const runLiveTicker = async () => {
    let nextDelay = 30000;
    try {
      const inOpen = isIndianMarketOpen();
      const usOpen = isUsMarketOpen();
      const open = inOpen || usOpen;
      if (!open) {
        if (lastTickerMarketState !== 'CLOSED') {
          console.log('[LiveTicker] Markets are currently closed. Live price polling is paused.');
          lastTickerMarketState = 'CLOSED';
        }
        nextDelay = 30000;
      } else {
        if (lastTickerMarketState !== 'OPEN') {
          console.log(`[LiveTicker] Market session is active (IN: ${inOpen ? 'OPEN' : 'CLOSED'}, US: ${usOpen ? 'OPEN' : 'CLOSED'}). Polling live quotes every 10s.`);
          lastTickerMarketState = 'OPEN';
        }
        const marketSession = (inOpen && usOpen) ? 'ALL' : (inOpen ? 'IN' : 'US');
        await refreshActiveHoldingsPrices({ marketSession, persistToDb: false });
        nextDelay = 10000;
      }
    } catch (err) {
      console.warn('[LiveTicker Warning]:', err.message);
      nextDelay = 15000;
    }
    setTimeout(runLiveTicker, nextDelay);
  };

  // Start ticker runner after initial boot delay
  setTimeout(runLiveTicker, 3000);

  // 3. Startup self-healing: scan and resolve any data gaps once after warm-up (local dev only)
  // Cloud containers remain 100% dedicated to serving incoming API requests with 0ms lag and minimal RAM
  if (!process.env.RENDER && process.env.NODE_ENV !== 'production') {
    setTimeout(async () => {
      try {
        console.log('[Self-Healing Engine] Running single startup background self-healing scan...');
        await runComprehensiveSelfHealing();
      } catch (err) {
        console.warn('[Self-Healing Engine Warning]:', err.message);
      }
    }, 10000);
  }

  // 4. Daily midnight self-healing scheduler: runs strictly once per day at 00:05 AM IST (18:35 UTC)
  const scheduleDailySelfHealing = () => {
    const getNextMidnightDelay = () => {
      const now = new Date();
      // 18:35 UTC is exactly 00:05 AM IST next day
      const nextTarget = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        18, 35, 0, 0
      ));
      if (nextTarget.getTime() <= now.getTime()) {
        nextTarget.setUTCDate(nextTarget.getUTCDate() + 1);
      }
      return nextTarget.getTime() - now.getTime();
    };

    const armNextHealing = () => {
      const delay = getNextMidnightDelay();
      console.log(`[Self-Healing Scheduler] Next automated daily self-healing scheduled in ${(delay / 3600000).toFixed(2)}h`);
      setTimeout(async () => {
        const startTime = Date.now();
        try {
          console.log('[Self-Healing Scheduler] Running scheduled daily self-healing scan...');
          const result = await runComprehensiveSelfHealing();
          logSyncEvent({
            jobType: 'SELF_HEALING',
            jobName: 'Midnight Comprehensive Self-Healing',
            scheduledTime: '00:05 AM IST',
            runTime: new Date().toISOString(),
            status: 'SUCCESS',
            durationMs: Date.now() - startTime,
            details: `Self-healing completed. Healed FX dates: ${result.fxHealed?.updated || 0}, Healed Prices: ${result.pricesHealed?.updated || 0}.`
          });
        } catch (err) {
          console.warn('[Self-Healing Scheduler Warning]:', err.message);
          logSyncEvent({
            jobType: 'SELF_HEALING',
            jobName: 'Midnight Comprehensive Self-Healing',
            scheduledTime: '00:05 AM IST',
            runTime: new Date().toISOString(),
            status: 'FAILED',
            durationMs: Date.now() - startTime,
            details: err.message,
            error: err.message
          });
        } finally {
          armNextHealing();
        }
      }, delay);
    };

    armNextHealing();
  };

  scheduleDailySelfHealing();

  // 5. Full comprehensive portfolio sync (every 10 minutes)
  // EGRESS GUARD: persistToDb is strictly FALSE to update RAM with 0 Supabase egress.
  // On non-trading days (weekends/holidays), skip when markets are closed to protect egress.
  setInterval(async () => {
    try {
      const today = getTodayIST();
      const anyOpen = isAnyMarketOpen();
      const isTodayTrading = isTradingDay(today, 'NSE') || isTradingDay(today, 'NYSE');
      if (!anyOpen && !isTodayTrading) {
        // Non-trading day or markets closed. Equity prices cannot change,
        // but check for newly published NPS / Mutual Fund NAVs (e.g. Saturday Protean publication of Friday's NAV).
        try {
          const syncRes = await syncAllMissingNavs({ persistToDb: true });
          if (syncRes && syncRes.npsUpdated > 0) {
            console.log(`[FullPriceSync] Daytime/weekend NPS NAV publication detected: ${syncRes.npsUpdated} schemes updated. Syncing EOD valuations...`);
            await syncRecentNpsEodValuations();
          }
        } catch (_) {}
        return;
      }
      await refreshAllHoldingsPrices({ persistToDb: false });
    } catch (err) {
      console.warn('[FullPriceSync Warning]:', err.message);
    }
  }, 10 * 60 * 1000);

  // Automated daily cloud backup scheduler: runs everyday at 08:25 AM IST (02:55 UTC)
  const scheduleDailyCloudBackup = () => {
    const getNextBackupDelay = () => {
      const now = new Date();
      // 02:55:00 UTC is exactly 08:25:00 AM IST (UTC + 5:30)
      const nextTarget = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        2, 55, 0, 0
      ));
      if (nextTarget.getTime() <= now.getTime()) {
        nextTarget.setUTCDate(nextTarget.getUTCDate() + 1);
      }
      return nextTarget.getTime() - now.getTime();
    };

    const armNext = () => {
      const delay = getNextBackupDelay();
      const targetTime = new Date(Date.now() + delay);
      console.log(`[Backup Scheduler] Next automated 08:25 AM IST cloud backup scheduled for ${targetTime.toISOString()} (in ${(delay / 3600000).toFixed(2)}h)`);
      setTimeout(async () => {
        console.log('[Backup Scheduler] Running daily 08:25 AM IST cloud backup...');
        const startBackup = Date.now();
        try {
          const res = await createCloudBackup();
          console.log('[Backup Scheduler] Daily backup finished successfully.');
          logSyncEvent({
            jobType: 'CLOUD_BACKUP',
            jobName: 'Automated Daily Cloud Backup',
            scheduledTime: '08:25 AM IST',
            runTime: new Date().toISOString(),
            status: 'SUCCESS',
            durationMs: Date.now() - startBackup,
            details: `Lossless gzip backup saved to Supabase Storage (${res.filename || 'success'}).`
          });
        } catch (err) {
          console.error('[Backup Scheduler] Daily backup error:', err.message);
          logSyncEvent({
            jobType: 'CLOUD_BACKUP',
            jobName: 'Automated Daily Cloud Backup',
            scheduledTime: '08:25 AM IST',
            runTime: new Date().toISOString(),
            status: 'FAILED',
            durationMs: Date.now() - startBackup,
            details: err.message,
            error: err.message
          });
        } finally {
          armNext();
        }
      }, delay);
    };

    armNext();
  };

  scheduleDailyCloudBackup();

  // Sweep due SIPs periodically so automation continues when the UI is closed.
  // If any SIPs execute for past dates, trigger an EOD rebuild to sync Calendar entries.
  const runSipSweep = async () => {
    try {
      const result = await processDueSips();
      if (result && result.processedCount > 0) {
        const today = getTodayIST();
        const pastDatedSips = (result.processedSips || []).filter(p => p.executedDate && p.executedDate < today);
        if (pastDatedSips.length > 0) {
          console.log(`[SIP Scheduler] ${pastDatedSips.length} past-dated SIP(s) executed. Triggering EOD rebuild for Calendar sync...`);
          triggerEodRebuildIfPastDate(pastDatedSips[0].executedDate);
        }
      }
    } catch (err) {
      console.warn('[SIP Scheduler Warning]:', err.message);
    }
  };
  setTimeout(runSipSweep, 2000);
  setInterval(runSipSweep, 15 * 60 * 1000);

  // Automated daily EOD rebuild scheduler: runs across 4 target checkpoints
  // 1. 06:30 PM IST (13:00 UTC) — post Indian market close & NAV settlement
  // 2. 11:45 PM IST (18:15 UTC) — post AMFI & Protean late-night NAV publications
  // 3. 00:05 AM IST (18:35 UTC) — post midnight rollover to immediately persist yesterday's session
  // 4. 07:00 AM IST (01:30 UTC) — post US market close
  const scheduleDailyEodRebuild = () => {
    const getNextRebuildDelay = () => {
      const now = new Date();
      const targets = [
        { hour: 1, minute: 30, label: '07:00 AM IST' },
        { hour: 5, minute: 0, label: '10:30 AM IST' },
        { hour: 8, minute: 0, label: '01:30 PM IST' },
        { hour: 11, minute: 0, label: '04:30 PM IST' },
        { hour: 13, minute: 0, label: '06:30 PM IST' },
        { hour: 18, minute: 15, label: '11:45 PM IST' },
        { hour: 18, minute: 35, label: '00:05 AM IST' }
      ].map(t => {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), t.hour, t.minute, 0, 0));
        if (d.getTime() <= now.getTime()) {
          d.setUTCDate(d.getUTCDate() + 1);
        }
        return { time: d.getTime(), label: t.label, date: d };
      });
      targets.sort((a, b) => a.time - b.time);
      const next = targets[0];
      return { delay: next.time - now.getTime(), label: next.label, date: next.date };
    };

    const armNextRebuild = () => {
      const { delay, label, date } = getNextRebuildDelay();
      console.log(`[EOD Scheduler] Next automated EOD rebuild (${label}) scheduled for ${date.toISOString()} (in ${(delay / 3600000).toFixed(2)}h)`);
      setTimeout(async () => {
        console.log(`[EOD Scheduler] Triggering scheduled EOD rebuild (${label})...`);
        const startRebuild = Date.now();
        try {
          // Persist official closing prices to Supabase holdings table once at session close
          await persistHoldingClosingPrices();
        } catch (e) {
          console.warn('[EOD Scheduler] Closing price persist warning:', e.message);
        }

        if (process.env.RENDER || process.env.NODE_ENV === 'production') {
          console.log(`[EOD Scheduler] Cloud container detected: running lightweight in-process EOD catch-up for ${label}...`);
          const cloudCatchup = await checkAndTriggerMissedEodRebuild({ force: true }).catch(err => ({ error: err.message }));
          logSyncEvent({
            jobType: 'EOD_REBUILD',
            jobName: `EOD Valuation Rebuild (${label})`,
            scheduledTime: label,
            runTime: new Date().toISOString(),
            status: cloudCatchup?.error ? 'FAILED' : 'SUCCESS',
            durationMs: Date.now() - startRebuild,
            details: cloudCatchup?.error
              ? `Cloud EOD catch-up error: ${cloudCatchup.error}`
              : `Persisted closing prices & ran in-process cloud EOD catch-up (${cloudCatchup?.synthesized || 0} day(s)).`,
            error: cloudCatchup?.error || null
          });
          armNextRebuild();
          return;
        }

        const child = fork('./scripts/rebuild_portfolio_eod.mjs', ['--incremental']);
        child.on('exit', (code) => {
          console.log(`[EOD Scheduler] Scheduled rebuild (${label}) completed with exit code ${code}`);
          logSyncEvent({
            jobType: 'EOD_REBUILD',
            jobName: `EOD Valuation Rebuild (${label})`,
            scheduledTime: label,
            runTime: new Date().toISOString(),
            status: code === 0 ? 'SUCCESS' : 'FAILED',
            durationMs: Date.now() - startRebuild,
            details: code === 0 
              ? `Rebuilt portfolio EOD logs and synchronized historical valuations.`
              : `Rebuild failed with exit code ${code}.`,
            error: code === 0 ? null : `Exit code ${code}`
          });
          if (code === 0) {
            invalidateAllPortfolioCaches({
              includeTransactions: false,
              includeBuyAnalysis: false,
              includeStockIntelligence: false
            });
            Promise.all([
              runDailyStockAnalysisAudit({ trigger: label }).catch(err => console.warn('[Stock Analysis] EOD audit warning:', err.message)),
              runBuyAnalysisEngine({ forceRefresh: false }).catch(err => console.warn('[Buy Analysis] EOD audit warning:', err.message))
            ]).then(() => {
              uploadStockIntelligenceSnapshotsToCloud().catch(() => {});
            });
          }
          armNextRebuild();
        });
        child.on('error', (err) => {
          console.error(`[EOD Scheduler] Error forking rebuild script:`, err.message);
          logSyncEvent({
            jobType: 'EOD_REBUILD',
            jobName: `EOD Valuation Rebuild (${label})`,
            scheduledTime: label,
            runTime: new Date().toISOString(),
            status: 'FAILED',
            durationMs: Date.now() - startRebuild,
            details: err.message,
            error: err.message
          });
          armNextRebuild();
        });
      }, delay);
    };

    armNextRebuild();
  };

  scheduleDailyEodRebuild();

  // Check on boot if previous completed trading session's EOD log was missed (e.g. server was stopped or machine slept)
  checkAndTriggerMissedEodRebuild().catch(e => console.warn('[Startup EOD Check Warning]:', e.message));

  // Periodic resume check: whenever machine wakes from sleep or continues running, check once per hour
  setInterval(() => {
    checkAndTriggerMissedEodRebuild().catch(() => {});
  }, 60 * 60 * 1000);

  // Trigger daily Stock Analysis and Buy Analysis audit after initial dashboard settles (local development only)
  // Cloud containers restore latest compressed EOD snapshots from Supabase storage (~675 KB, < 0.5% egress)
  if (!process.env.RENDER && process.env.NODE_ENV !== 'production') {
    setTimeout(() => {
      Promise.all([
        runDailyStockAnalysisAudit({ trigger: 'BOOT' }).catch(err => console.warn('[Stock Analysis] Boot audit warning:', err.message)),
        runBuyAnalysisEngine({ forceRefresh: false }).catch(err => console.warn('[Buy Analysis] Boot audit warning:', err.message))
      ]).then(() => {
        uploadStockIntelligenceSnapshotsToCloud().catch(() => {});
      });
    }, 20000);
  } else {
    setTimeout(async () => {
      try {
        const res = await restoreStockIntelligenceSnapshotsFromCloud();
        if (res.restored > 0) {
          invalidateStockIntelligenceCache();
          invalidateBuyCache();
          await warmStockIntelligenceCache();
          if (!process.env.RENDER) {
            await warmBuyAnalysisCache();
          }
        }
      } catch (_) {}
    }, 10000);
  }
});
