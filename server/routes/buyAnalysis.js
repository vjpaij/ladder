/**
 * buyAnalysis.js — Express Router for Buy Analysis API endpoints
 *
 * Endpoints:
 *   GET  /api/buy-analysis          — Full buy signal evaluation
 *   GET  /api/buy-universe          — Current filtered stock universe
 *   GET  /api/earnings-calendar     — Earnings dates for all tracked stocks
 *   GET  /api/news-intel/:symbol    — News signals for a specific stock
 *   GET  /api/sip-plan/:symbol      — SIP accumulation plan for a symbol
 *   POST /api/buy-watchlist         — Add a symbol to the buy watchlist
 *   DELETE /api/buy-watchlist/:sym  — Remove from watchlist
 */

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import db from '../db.js';
import { authenticateToken } from '../middleware/auth.js';
import { getTodayIST, getLastTradingDay } from '../services/marketCalendar.js';
import { loadHistoricalPricesAsync, ensureHistoricalPricesForSymbol } from '../services/historicalPriceStore.js';
import { fetchChartinkBreakouts } from '../services/stockIntelligence/chartinkScanner.js';
import { liveQuoteCache, resolveHoldingPrice } from '../services/priceEngine.js';
import { buildStockAnalyses } from '../services/stockIntelligence/analysisService.js';
import { buildBuyAnalyses, buildBuyPortfolioSummary } from '../services/stockIntelligence/buyAnalysisService.js';
import { registerCacheInvalidator } from '../services/cacheCoordinator.js';
import { buildCandidateUniverse, addToWatchlist, removeFromWatchlist, loadWatchlist, loadUniverseCache, saveUniverseCache } from '../services/stockIntelligence/buyUniverseProvider.js';
import { batchComputeEarningsCatalysts, getFullEarningsCalendar } from '../services/stockIntelligence/earningsCatalystService.js';
import { fetchNewsSignals, loadNewsCache, buildUniverseNewsMap } from '../services/stockIntelligence/newsIntelService.js';
import { loadSipPlan, buildSipPlan, shouldGenerateSipPlan } from '../services/stockIntelligence/sipPositionBuilder.js';
import { fetchCompanyFundamentals, isFundamentalsUsable, buildScreenerFundamentalsBundle, loadScreenerBundleMap, upsertScreenerBundleEntry } from '../services/stockIntelligence/screenerFundamentalsProvider.js';
import { logSyncEvent } from '../services/syncLogService.js';

const router = express.Router();

// In-memory buy analysis cache (15-minute TTL)
let _buyAnalysisCache = null;
let _buyAnalysisCacheTimestamp = 0;
let _buyAnalysisInFlightPromise = null;
const BUY_CACHE_TTL_MS = 15 * 60 * 1000;
const SNAPSHOT_FILE = path.join(process.cwd(), 'data', 'buy_analysis_snapshot.json');

export const BUY_ANALYSIS_RULE_VERSION = 'v8.6.1';

function saveBuySnapshotToDisk(snapshotObj) {
  try {
    if (!fs.existsSync(path.dirname(SNAPSHOT_FILE))) fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    const serialized = JSON.stringify(snapshotObj);
    fs.writeFileSync(SNAPSHOT_FILE, serialized, 'utf8');
    fs.writeFileSync(`${SNAPSHOT_FILE}.gz`, zlib.gzipSync(serialized));
  } catch (_) {}
}

export function invalidateBuyCache() {
  _buyAnalysisCache = null;
  _buyAnalysisCacheTimestamp = 0;
  _fundamentalsCacheMap = null;
}

registerCacheInvalidator('buyAnalysis', invalidateBuyCache);

// In-memory fundamentals cache to avoid hundreds of synchronous disk reads per evaluation
let _fundamentalsCacheMap = null;

function loadCachedFundamentalsForSymbols(symbols = []) {
  // Single fast in-memory bundle lookup (<80ms cold once, 0ms warm) instead of 3,265 synchronous disk reads
  _fundamentalsCacheMap = loadScreenerBundleMap();
  if (!symbols || symbols.length === 0) return { ..._fundamentalsCacheMap };

  const result = {};
  for (const sym of symbols) {
    const clean = String(sym).toUpperCase().replace(/\.(NS|BO)$/i, '');
    if (_fundamentalsCacheMap[clean]) {
      result[clean] = _fundamentalsCacheMap[clean];
    }
  }
  return result;
}

// Non-blocking autonomous background worker for continuous universe warming
let _isWarmingInProgress = false;
let _backgroundQueue = [];
let _warmingTimeout = null;
let _warmingUpdatedCount = 0;
const _attemptedWarmingSymbols = new Set();

function triggerBackgroundWarming(candidates = []) {
  // Never spawn background Screener/historical scraping queues inside Render containers or node:test runs
  if (process.env.RENDER || process.env.NODE_TEST_CONTEXT) return;
  for (const c of candidates) {
    if (_backgroundQueue.length >= 30) break;
    if (c?.symbol && !_attemptedWarmingSymbols.has(c.symbol) && !_backgroundQueue.some(q => q.symbol === c.symbol)) {
      _backgroundQueue.push(c);
    }
  }
  processNextWarmingItem();
}

async function processNextWarmingItem() {
  if (process.env.RENDER || process.env.NODE_TEST_CONTEXT || _isWarmingInProgress || _backgroundQueue.length === 0) return;
  _isWarmingInProgress = true;

  try {
    const candidate = _backgroundQueue.shift();
    if (candidate?.symbol) {
      const sym = candidate.symbol;
      _attemptedWarmingSymbols.add(sym);
      try {
        await ensureHistoricalPricesForSymbol(sym, 'in_stocks', { forceRefresh: true });
      } catch (_) {}
      try {
        const f = await fetchCompanyFundamentals(sym);
        if (f && ['AVAILABLE', 'PARTIAL'].includes(f.status)) {
          upsertScreenerBundleEntry(sym, f);
          if (_fundamentalsCacheMap) _fundamentalsCacheMap[sym] = f;
          _warmingUpdatedCount++;
        }
      } catch (_) {}
    }
  } catch (_) {
  } finally {
    _isWarmingInProgress = false;
    if (_backgroundQueue.length > 0) {
      _warmingTimeout = setTimeout(processNextWarmingItem, 1500);
      if (_warmingTimeout?.unref) _warmingTimeout.unref();
    } else {
      if (_warmingUpdatedCount > 0) {
        _warmingUpdatedCount = 0;
        try { buildScreenerFundamentalsBundle(); } catch (_) {}
        _buyAnalysisCacheTimestamp = 0; // Trigger SWR refresh on next read so warmed fundamentals surface
      }
      console.log('[Buy Analysis] Background warming queue completed.');
    }
  }
}

let _warmBuyPromise = null;

export async function warmBuyAnalysisCache() {
  if (_buyAnalysisCache && _buyAnalysisCache.ruleVersion === BUY_ANALYSIS_RULE_VERSION) {
    return true;
  }
  if (_warmBuyPromise) return _warmBuyPromise;
  _warmBuyPromise = (async () => {
    try {
      let raw = null;
      if (fs.existsSync(SNAPSHOT_FILE)) {
        raw = await fs.promises.readFile(SNAPSHOT_FILE, 'utf8');
      } else {
        const gzPath = SNAPSHOT_FILE + '.gz';
        if (fs.existsSync(gzPath)) {
          const gzBuf = await fs.promises.readFile(gzPath);
          const unzipped = await new Promise((resolve, reject) =>
            zlib.gunzip(gzBuf, (err, out) => (err ? reject(err) : resolve(out)))
          );
          raw = unzipped.toString('utf8');
          if (!process.env.RENDER) {
            await fs.promises.writeFile(SNAPSHOT_FILE, raw, 'utf8').catch(() => {});
          }
          console.log('[Buy Analysis] Restored buy_analysis_snapshot.json from seed gz archive.');
        }
      }
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.analyses) && parsed.analyses.length > 0 && parsed.ruleVersion === BUY_ANALYSIS_RULE_VERSION) {
          _buyAnalysisCache = parsed;
          _buyAnalysisCacheTimestamp = Date.now();
          console.log(`[Buy Analysis] Warmed verified snapshot (${parsed.ruleVersion}, ${parsed.analyses.length} candidates)`);
          return true;
        }
      }
    } catch (err) {
      console.warn('[Buy Analysis] Async snapshot warmup warning:', err.message);
    }
    return false;
  })().finally(() => {
    _warmBuyPromise = null;
  });
  return _warmBuyPromise;
}

export function reloadBuySnapshotFromDisk() {
  try {
    if (!fs.existsSync(SNAPSHOT_FILE)) {
      const gzPath = SNAPSHOT_FILE + '.gz';
      if (fs.existsSync(gzPath)) {
        const unzipped = zlib.gunzipSync(fs.readFileSync(gzPath));
        fs.writeFileSync(SNAPSHOT_FILE, unzipped);
        console.log('[Buy Analysis] Restored buy_analysis_snapshot.json from seed gz archive.');
      }
    }
    if (fs.existsSync(SNAPSHOT_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.analyses) && parsed.analyses.length > 0 && parsed.ruleVersion === BUY_ANALYSIS_RULE_VERSION) {
        _buyAnalysisCache = parsed;
        _buyAnalysisCacheTimestamp = Date.now();
        console.log(`[Buy Analysis] Loaded verified snapshot (${parsed.ruleVersion}, ${parsed.analyses.length} candidates)`);
        return true;
      } else if (parsed && parsed.ruleVersion !== BUY_ANALYSIS_RULE_VERSION) {
        console.log(`[Buy Analysis] Discarded outdated snapshot (${parsed.ruleVersion || 'legacy'} !== ${BUY_ANALYSIS_RULE_VERSION}). Recomputation required.`);
        try { fs.unlinkSync(SNAPSHOT_FILE); } catch (_) {}
      }
    }
  } catch (_) {}
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/buy-analysis/sync-status
// Real-time background sync and universe health monitor
// ─────────────────────────────────────────────────────────────────────────────
router.get('/buy-analysis/sync-status', authenticateToken, (req, res) => {
  res.json({
    isWarming: _isWarmingInProgress,
    queueRemaining: _backgroundQueue.length,
    generatedAt: _buyAnalysisCache?.generatedAt || null,
    totalEvaluated: _buyAnalysisCache?.analyses?.length || 0,
    summary: _buyAnalysisCache?.summary || null
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/buy-analysis
// Returns the full buy signal evaluation across the stock universe.
// ─────────────────────────────────────────────────────────────────────────────
// runBuyAnalysisEngine — Core calculation engine for buy opportunity radar
// Can be invoked by HTTP route, EOD rebuild scheduler, or server boot
// ─────────────────────────────────────────────────────────────────────────────
async function reconcileBuyAnalysisWithLiveHoldings(payload) {
  if (!payload || !Array.isArray(payload.analyses)) return payload;
  try {
    const holdings = await db.select('holdings');
    const holdingMap = new Map();
    for (const h of (holdings || [])) {
      if (h.category_id !== 'in_stocks' || Number(h.quantity) <= 0 || String(h.status || '').toUpperCase() === 'REDEEMED') continue;
      const clean = String(h.symbol || '').replace(/\.(NS|BO)$/i, '').toUpperCase();
      if (clean) holdingMap.set(clean, h);
    }

    const updatedAnalyses = payload.analyses.map(item => {
      const clean = String(item.symbol || '').replace(/\.(NS|BO)$/i, '').toUpperCase();
      const held = holdingMap.get(clean);
      const quote = liveQuoteCache?.get(clean) || liveQuoteCache?.get(`${clean}.NS`) || liveQuoteCache?.get(`${clean}.BO`);
      const livePrice = held
        ? (resolveHoldingPrice(held, quote) || Number(quote?.price) || 0)
        : (Number(quote?.price || quote?.nse_price || quote?.bse_price) || 0);

      const cmp = livePrice > 0 ? Math.round(livePrice * 100) / 100 : (Number(item.cmp ?? item.currentPrice) || 0);
      const inPortfolio = Boolean(held);
      const ema50 = Number(item.ema50) || 0;
      const ema50DistancePct = ema50 > 0 && cmp > 0 ? Number((((cmp - ema50) / ema50) * 100).toFixed(2)) : item.ema50DistancePct;

      if (cmp === item.cmp && inPortfolio === item.inPortfolio && (!held || Number(held.quantity) === Number(item.portfolioQuantity))) {
        return item;
      }

      return {
        ...item,
        cmp,
        currentPrice: cmp,
        ema50DistancePct,
        inPortfolio,
        portfolioQuantity: held ? Number(held.quantity) || 0 : 0,
        portfolioAvgPrice: held ? Number(held.avg_buy_price) || 0 : 0
      };
    });

    return {
      ...payload,
      reconciledAt: new Date().toISOString(),
      analyses: updatedAnalyses
    };
  } catch (err) {
    console.warn('[Buy Analysis] Live reconcile warning:', err.message);
    return payload;
  }
}

export async function runBuyAnalysisEngine({ forceRefresh = false } = {}) {
  const now = Date.now();

  if (!_buyAnalysisCache) {
    await warmBuyAnalysisCache();
  }

  // 1. Instant serve from in-memory cache if fresh (< 15ms live-reconciled)
  if (!forceRefresh && _buyAnalysisCache && _buyAnalysisCache.ruleVersion === BUY_ANALYSIS_RULE_VERSION && (now - _buyAnalysisCacheTimestamp < BUY_CACHE_TTL_MS)) {
    return await reconcileBuyAnalysisWithLiveHoldings(_buyAnalysisCache);
  }

  // 2. Stale-While-Revalidate: serve reconciled snapshot immediately; revalidate quietly in background (never block HTTP; skip background heavy loop in 512MB Render unless >6h stale)
  if (!forceRefresh && _buyAnalysisCache && _buyAnalysisCache.ruleVersion === BUY_ANALYSIS_RULE_VERSION) {
    const ageMs = now - _buyAnalysisCacheTimestamp;
    const allowBgRefresh = !process.env.RENDER || ageMs > 6 * 60 * 60 * 1000;
    if (allowBgRefresh && !_buyAnalysisInFlightPromise) {
      _buyAnalysisInFlightPromise = _executeBuyAnalysisEngine({ forceRefresh: false })
        .catch(err => console.warn('[Buy Analysis] Background revalidation warning:', err.message))
        .finally(() => { _buyAnalysisInFlightPromise = null; });
    }
    return await reconcileBuyAnalysisWithLiveHoldings(_buyAnalysisCache);
  }

  // 3. Deduplicate in-flight requests (prevent duplicate concurrent calculation passes)
  if (_buyAnalysisInFlightPromise) {
    return _buyAnalysisInFlightPromise;
  }

  _buyAnalysisInFlightPromise = _executeBuyAnalysisEngine({ forceRefresh })
    .catch(async err => {
      // Never cascade a 502/500 when a verified cached snapshot can be reconciled cleanly
      if (_buyAnalysisCache && _buyAnalysisCache.ruleVersion === BUY_ANALYSIS_RULE_VERSION) {
        console.warn('[Buy Analysis] Recomputation failed, serving live-reconciled cache:', err.message);
        return await reconcileBuyAnalysisWithLiveHoldings(_buyAnalysisCache);
      }
      throw err;
    })
    .finally(() => { _buyAnalysisInFlightPromise = null; });

  return _buyAnalysisInFlightPromise;
}

async function _executeBuyAnalysisEngine({ forceRefresh = false } = {}) {
  const startTime = Date.now();

  const chartinkPromise = Promise.race([
    fetchChartinkBreakouts({ forceRefresh }).catch(() => []),
    new Promise(resolve => setTimeout(() => resolve([]), 3500))
  ]);

  // Load holdings, price history, bounded Chartink breakouts, and transactions
  const [holdings, history, chartinkCandidates, transactions] = await Promise.all([
    db.select('holdings'),
    loadHistoricalPricesAsync(),
    chartinkPromise,
    db.select('transactions')
  ]);

  // Enrich holdings with live prices
  const enrichedHoldings = holdings.map(h => {
    if (h.category_id !== 'in_stocks') return h;
    const quote = liveQuoteCache?.get(h.symbol);
    const resolved = resolveHoldingPrice(h, quote);
    const clean = String(h.symbol).replace(/\.(NS|BO)$/i, '');
    const series = history[h.symbol] || history[clean] || history[`${clean}.NS`] || {};
    const dates = Object.keys(series).sort();
    const latestClose = dates.length > 0 ? series[dates[dates.length - 1]] : 0;
    return {
      ...h,
      current_price: resolved > 0 ? resolved : (latestClose > 0 ? latestClose : Number(h.current_price) || 0)
    };
  });

  const today = getTodayIST();

  // Load fundamentals from in-memory bundle first so universe builder reuses it with 0 extra disk reads
  const fundamentalsBundle = loadScreenerBundleMap();

  // Build candidate universe (active portfolio + recently sold in past 90d + NSE500 + watchlist)
  const candidates = buildCandidateUniverse(enrichedHoldings, chartinkCandidates, transactions, {
    asOfDate: today,
    historyMap: history,
    fundamentalsMap: fundamentalsBundle
  });

  // For portfolio stocks, use live prices from enriched holdings; for all candidates, check liveQuoteCache
  const enrichedCandidates = candidates.map(c => {
    if (c.inPortfolio) {
      const holding = enrichedHoldings.find(h =>
        h.category_id === 'in_stocks' &&
        String(h.symbol).toUpperCase().replace(/\.(NS|BO)$/i, '') === c.symbol
      );
      if (holding && Number(holding.current_price) > 0) {
        return { ...c, currentPrice: Number(holding.current_price) };
      }
    }
    const quote = liveQuoteCache?.get(c.symbol) || liveQuoteCache?.get(`${c.symbol}.NS`);
    if (quote && Number(quote.price) > 0) {
      return { ...c, currentPrice: Number(quote.price) };
    }
    return c;
  });

  // Filter fundamentals map for candidate symbols (fast O(1) per symbol in RAM)
  const symbols = enrichedCandidates.map(c => c.symbol);
  const fundamentalsMap = loadCachedFundamentalsForSymbols(symbols);

  // Non-blocking background warming: prioritize portfolio stocks and breakout candidates with incomplete or stale data
  const lastTradingDay = getLastTradingDay(today, 'NSE');
  const candidatesNeedingData = enrichedCandidates.filter(c => {
    if (_attemptedWarmingSymbols.has(c.symbol)) return false;
    const series = history[c.symbol] || history[`${c.symbol}.NS`];
    const dates = series ? Object.keys(series).sort() : [];
    const latestDate = dates.length > 0 ? dates[dates.length - 1] : null;
    const isPriceStale = !latestDate || latestDate < lastTradingDay;
    const f = fundamentalsMap[c.symbol];
    const hasCompleteFund = f && Array.isArray(f.annualSales) && f.annualSales.length >= 4;
    return isPriceStale || !hasCompleteFund;
  });
  candidatesNeedingData.sort((a, b) => {
    if (a.inPortfolio && !b.inPortfolio) return -1;
    if (!a.inPortfolio && b.inPortfolio) return 1;
    const aPri = a.source.includes('Chartink') || a.source.includes('Watchlist') ? 1 : 0;
    const bPri = b.source.includes('Chartink') || b.source.includes('Watchlist') ? 1 : 0;
    return bPri - aPri;
  });
  if (candidatesNeedingData.length > 0) {
    // Bound warming to top 20 candidates per cycle to prevent memory bloat and API flooding
    triggerBackgroundWarming(candidatesNeedingData.slice(0, 20));
  }

  // Compute earnings catalysts for all symbols
  const earningsCatalystsMap = batchComputeEarningsCatalysts(symbols, fundamentalsMap, today);

  // Compute live filtered news intelligence dynamically across all candidates
  const newsMap = await buildUniverseNewsMap(enrichedCandidates);

  // Evaluate portfolio Sell Analysis to enforce 100% mutual exclusivity
  let sellAnalyses = [];
  try {
    const [divs, meta] = await Promise.all([
      db.select('dividends'),
      db.select('asset_metadata')
    ]);
    sellAnalyses = buildStockAnalyses(enrichedHoldings, history, {
      today,
      transactions,
      dividends: divs,
      metadata: meta,
      fundamentalsMap,
      categoryId: 'in_stocks'
    });
  } catch (err) {
    console.warn('[Buy Analysis] Could not pre-evaluate sell analyses for mutual exclusivity:', err.message);
  }

  // Build buy analyses across candidate universe, strictly excluding any sell/trim flagged stocks
  const rawAnalyses = buildBuyAnalyses(
    enrichedCandidates,
    history,
    fundamentalsMap,
    earningsCatalystsMap,
    newsMap,
    { today, maxResults: 2500, includeSipPlans: true, sellAnalyses }
  );

  // Filter institutional quality: strictly exclude penny stocks (< ₹20) and microcaps (< ₹1,000 Cr)
  const analyses = rawAnalyses.filter(a => {
    const mcap = Number(a.marketCapCr ?? a.marketCap) || 0;
    const price = Number(a.currentPrice ?? a.cmp) || 0;
    if (price > 0 && price < 20.00) return false;
    if (mcap > 0 && mcap < 1000) return false;
    return true;
  });

  const summary = buildBuyPortfolioSummary(analyses);

  const result = {
    generatedAt: new Date().toISOString(),
    today,
    ruleVersion: BUY_ANALYSIS_RULE_VERSION,
    summary,
    candidateCount: enrichedCandidates.length,
    analyses,
    executionMs: Date.now() - startTime,
    dataNote: 'Local fundamentals are usable only when current and complete. No authorized historical buy-strategy dataset is configured.',
    backtestStatus: 'BLOCKED_DATA',
    backtestBlockers: ['Point-in-time fundamentals and filing dates', 'Licensed adjusted OHLCV and corporate-action history', 'Complete historical universe including delisted securities', 'Portfolio sizing and transaction-cost assumptions']
  };

  // Cache in RAM and persist snapshot + gzipped archive to disk
  _buyAnalysisCache = result;
  _buyAnalysisCacheTimestamp = Date.now();
  saveBuySnapshotToDisk(result);

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/buy-analysis
// Returns the full buy signal evaluation across the stock universe.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/buy-analysis', authenticateToken, async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const signalFilter = req.query.signal || null; // 'STRONG_BUY' | 'BUY' | 'WATCH' | 'MONITOR'
    const sourceFilter = req.query.source || null; // 'Portfolio' | 'NSE500' | 'Watchlist'

    const cachedOrFresh = await runBuyAnalysisEngine({ forceRefresh });

    // Defensive output gate: Ensure no disqualified microcaps (< ₹1000 Cr) or penny stocks (< ₹20) escape to UI without mutating cache
    const validAnalyses = (cachedOrFresh?.analyses || []).filter(a => {
      const mcap = Number(a.marketCapCr ?? a.marketCap) || 0;
      const price = Number(a.currentPrice ?? a.cmp) || 0;
      if (mcap > 0 && mcap < 1000) return false;
      if (price > 0 && price < 20.00) return false;
      return true;
    });
    const baseResponse = {
      ...cachedOrFresh,
      analyses: validAnalyses,
      summary: cachedOrFresh?.summary
        ? { ...cachedOrFresh.summary, totalAnalyzed: validAnalyses.length }
        : cachedOrFresh?.summary
    };

    // Apply optional filters on the fly
    if (signalFilter || sourceFilter) {
      const filtered = validAnalyses.filter(a => {
        const matchSignal = !signalFilter || a.buySignal === signalFilter;
        const matchSource = !sourceFilter || a.source.includes(sourceFilter);
        return matchSignal && matchSource;
      });
      return res.json({ ...baseResponse, analyses: filtered, filteredCount: filtered.length });
    }
    return res.json(baseResponse);
  } catch (error) {
    console.error('[Buy Analysis] Failed:', error.message);
    res.status(500).json({ error: 'Buy analysis could not be loaded.', details: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/buy-analysis/refresh-fundamentals
// Triggers background fundamentals refresh for universe symbols.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/buy-analysis/refresh-fundamentals', authenticateToken, async (req, res) => {
  try {
    const symbol = req.body?.symbol;
    if (symbol) {
      const clean = String(symbol).toUpperCase().replace(/\.(NS|BO)$/i, '');
      await ensureHistoricalPricesForSymbol(clean, 'in_stocks', { forceRefresh: true }).catch(() => {});
      const fund = await fetchCompanyFundamentals(clean, { forceRefresh: true });
      if (_fundamentalsCacheMap) {
        _fundamentalsCacheMap[clean] = fund;
      }
      try { buildScreenerFundamentalsBundle(); } catch (_) {}

      // Fast single-symbol update without running a full universe recalculation
      if (_buyAnalysisCache && Array.isArray(_buyAnalysisCache.analyses)) {
        const existingItem = _buyAnalysisCache.analyses.find(a => a.symbol === clean);
        const candidate = {
          symbol: clean,
          name: fund.name || existingItem?.name || clean,
          source: existingItem?.source || 'Manual Refresh',
          inPortfolio: Boolean(existingItem?.inPortfolio),
          currentPrice: existingItem?.currentPrice
        };
        const history = await loadHistoricalPricesAsync();
        const singleAnalysis = buildBuyAnalyses([candidate], history, { [clean]: fund }, {}, {}, { today: getTodayIST() });
        const updatedItem = singleAnalysis[0];
        if (updatedItem) {
          const idx = _buyAnalysisCache.analyses.findIndex(a => a.symbol === clean);
          if (idx >= 0) {
            _buyAnalysisCache.analyses[idx] = updatedItem;
          } else {
            _buyAnalysisCache.analyses.unshift(updatedItem);
          }
          _buyAnalysisCache.summary = buildBuyPortfolioSummary(_buyAnalysisCache.analyses);
          _buyAnalysisCacheTimestamp = Date.now();
          saveBuySnapshotToDisk(_buyAnalysisCache);
          return res.json({ symbol: clean, fundamentals: fund, analysis: updatedItem, summary: _buyAnalysisCache.summary });
        }
      }

      invalidateBuyCache();
      const freshResult = await runBuyAnalysisEngine({ forceRefresh: false });
      const updatedAnalysis = freshResult.analyses?.find(a => a.symbol === clean);
      return res.json({ symbol: clean, fundamentals: fund, analysis: updatedAnalysis, summary: freshResult.summary });
    }

    invalidateBuyCache();

    // Background refresh for top candidates (portfolio + watchlist + leading buy setups)
    const [holdings] = await Promise.all([db.select('holdings')]);
    const watchlist = loadWatchlist();
    const portfolioSymbols = holdings
      .filter(h => h.category_id === 'in_stocks' && Number(h.quantity) > 0)
      .map(h => String(h.symbol).replace(/\.(NS|BO)$/i, '').toUpperCase());
    const topBuySymbols = (_buyAnalysisCache?.analyses || [])
      .filter(a => ['STRONG_BUY', 'BUY'].includes(a.buySignal))
      .slice(0, 30)
      .map(a => a.symbol);
    const allSymbols = [...new Set([...portfolioSymbols, ...watchlist, ...topBuySymbols])];

    // Async background refresh (don't block response)
    (async () => {
      for (const sym of allSymbols.slice(0, 50)) {
        try {
          await ensureHistoricalPricesForSymbol(sym, 'in_stocks', { forceRefresh: true });
          await fetchCompanyFundamentals(sym, { forceRefresh: true });
          await new Promise(r => setTimeout(r, 400));
        } catch { /* ignore */ }
      }
      invalidateBuyCache();
      await runBuyAnalysisEngine({ forceRefresh: true }).catch(() => {});
    })().catch(err => console.warn('[Buy Analysis] Fundamentals refresh error:', err.message));

    res.json({ message: `Refreshing fundamentals for ${allSymbols.length} symbols in background.`, symbols: allSymbols.slice(0, 10) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/buy-universe
// Returns the raw candidate universe without full analysis.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/buy-universe', authenticateToken, async (req, res) => {
  try {
    const [holdings, transactions] = await Promise.all([
      db.select('holdings'),
      db.select('transactions')
    ]);
    const candidates = buildCandidateUniverse(holdings, [], transactions, { asOfDate: getTodayIST() });
    const watchlist = loadWatchlist();
    res.json({
      totalCandidates: candidates.length,
      portfolioCount: candidates.filter(c => c.inPortfolio).length,
      watchlistCount: watchlist.length,
      candidates,
      watchlist
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/earnings-calendar
// Returns earnings dates for all tracked symbols.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/earnings-calendar', authenticateToken, (req, res) => {
  try {
    const calendar = getFullEarningsCalendar();
    const today = getTodayIST();
    // Enrich with daysToResult
    const enriched = {};
    for (const [sym, entry] of Object.entries(calendar)) {
      const daysToResult = entry.nextResultDate
        ? Math.round((new Date(`${entry.nextResultDate}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) / 86400000)
        : null;
      enriched[sym] = { ...entry, daysToResult };
    }
    res.json({ today, calendar: enriched, count: Object.keys(enriched).length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/news-intel/:symbol
// Returns news signals for a specific stock.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/news-intel/:symbol', authenticateToken, async (req, res) => {
  try {
    const { symbol } = req.params;
    const name = req.query.name || symbol;
    const newsSignal = await fetchNewsSignals(symbol, name);
    res.json(newsSignal);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/sip-plan/:symbol
// Returns the SIP accumulation plan for a symbol.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/sip-plan/:symbol', authenticateToken, async (req, res) => {
  try {
    const { symbol } = req.params;
    const clean = String(symbol).toUpperCase().replace(/\.(NS|BO)$/i, '');

    // Try loading saved plan first
    const savedPlan = loadSipPlan(clean);
    if (savedPlan) {
      return res.json(savedPlan);
    }

    // If cached buy analysis has this stock's plan, return it
    if (_buyAnalysisCache) {
      const analysis = _buyAnalysisCache.analyses?.find(a => a.symbol === clean);
      if (analysis?.sipPlan) {
        return res.json(analysis.sipPlan);
      }
    }

    res.status(404).json({ error: `No SIP plan generated for ${clean}. Run buy analysis first.` });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/buy-watchlist
// Add a symbol to the buy watchlist.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/buy-watchlist', authenticateToken, (req, res) => {
  try {
    const { symbol } = req.body || {};
    if (!symbol) return res.status(400).json({ error: 'symbol is required' });
    const updated = addToWatchlist(symbol);
    invalidateBuyCache();
    res.json({ message: `${symbol.toUpperCase()} added to watchlist`, watchlist: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/buy-watchlist/:symbol
// Remove a symbol from the buy watchlist.
// ─────────────────────────────────────────────────────────────────────────────
router.delete('/buy-watchlist/:symbol', authenticateToken, (req, res) => {
  try {
    const { symbol } = req.params;
    const updated = removeFromWatchlist(symbol);
    invalidateBuyCache();
    res.json({ message: `${symbol.toUpperCase()} removed from watchlist`, watchlist: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
