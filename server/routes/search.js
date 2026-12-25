import express from 'express';
import { invalidateEodLogsCache, invalidateTxDatesCache, invalidateCalendarValuationCache } from './calendar.js';
import { invalidateSummaryCache } from './summary.js';
import { invalidateHoldingsResponseCache } from './holdings.js';
import axios from 'axios';
import db from '../db.js';
import { supabase } from '../supabaseClient.js';
import { refreshAllHoldingsPrices, refreshActiveHoldingsPrices, fetchFxRate, fetchNpsHistoricalNav, syncAllMissingNavs, clearProteanCache, fetchProteanNpsNavBatch, isProteanNavStale, formatCleanQuoteDate, isAnyMarketOpen } from '../services/priceEngine.js';
import { loadHistoricalPricesAsync, getHistoricalPricesMap } from '../services/historicalPriceStore.js';
import { runComprehensiveSelfHealing, syncRecentNpsEodValuations, healRecentHistoricalPrices, healLiabilityBalances, healMissingHistoricalFxRates } from '../services/selfHealingService.js';
import { getTodayIST, getLastTradingDay } from '../services/marketCalendar.js';
import { invalidateBuyCache } from './buyAnalysis.js';
import { invalidateStockIntelligenceCache } from './stockIntelligence.js';
import { processDueSips } from '../services/sipEngine.js';
import { checkAndTriggerMissedEodRebuild, reconcileRecentCloudDelta } from '../services/eodSync.js';
import { authenticateToken } from '../middleware/auth.js';
import { logSyncEvent } from '../services/syncLogService.js';
import { invalidateAllPortfolioCaches } from '../services/cacheCoordinator.js';

let _loginSyncState = { active: false, lastCompletedAt: 0, updatedCount: 0, missedEodRebuilt: false };

const router = express.Router();

// -------------------------------------------------------------
// Stock Search Proxy (Yahoo Finance)
// -------------------------------------------------------------
router.get('/search/stocks', async (req, res) => {
  try {
    const { q, market } = req.query;
    if (!q || q.length < 1) return res.json([]);

    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0&enableFuzzyQuery=true`;
    const response = await axios.get(url, {
      timeout: 5000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });

    const quotes = response.data?.quotes || [];
    let results = [];

    if (market === 'india') {
      const inQuotes = quotes.filter(q => 
        (q.quoteType === 'EQUITY' || q.quoteType === 'MUTUALFUND' || q.quoteType === 'ETF') &&
        (q.exchange === 'NSI' || q.exchange === 'BSE' || q.exchange === 'NSE' ||
         (q.symbol && (q.symbol.endsWith('.NS') || q.symbol.endsWith('.BO'))))
      );

      // Separate into NSE and BSE candidates
      const nseBaseMap = new Map();
      const nseNameMap = new Map();
      const bseList = [];

      for (const q of inQuotes) {
        const isNse = q.symbol?.endsWith('.NS') || q.exchange === 'NSI' || q.exchange === 'NSE' || q.exchDisp === 'NSE';
        const baseSymbol = (q.symbol || '').replace(/\.(NS|BO)$/i, '').toUpperCase();
        const rawName = q.longname || q.shortname || baseSymbol;
        const normName = rawName.toLowerCase().replace(/\s+(ltd|limited|corp|corporation|inc|industries|ind)\.?$/i, '').trim();

        if (isNse) {
          if (!nseBaseMap.has(baseSymbol)) {
            nseBaseMap.set(baseSymbol, q);
            if (normName) nseNameMap.set(normName, q);
          }
        } else {
          bseList.push({ q, baseSymbol, normName });
        }
      }

      // Start with NSE quotes
      const finalQuotes = Array.from(nseBaseMap.values());

      // Only add BSE quotes if the company / base symbol is NOT in NSE
      const seenBseSymbols = new Set();
      for (const { q, baseSymbol, normName } of bseList) {
        if (!nseBaseMap.has(baseSymbol) && (!normName || !nseNameMap.has(normName)) && !seenBseSymbols.has(baseSymbol)) {
          seenBseSymbols.add(baseSymbol);
          finalQuotes.push(q);
        }
      }

      // Map to clean results: no exchange text, clean symbol, clean company name
      results = finalQuotes.map(q => {
        const cleanSymbol = (q.symbol || '').replace(/\.(NS|BO)$/i, '');
        const rawName = q.longname || q.shortname || cleanSymbol;
        const cleanName = rawName.replace(/\s*[\(\[]?(NSE|BSE|NSI)[\)\]]?\s*$/i, '').trim();
        return {
          symbol: cleanSymbol,
          name: cleanName,
          exchange: '', // Never display whether it is NSE or BSE
          type: q.quoteType
        };
      });
    } else {
      let filtered = quotes.filter(q => q.quoteType === 'EQUITY' || q.quoteType === 'MUTUALFUND' || q.quoteType === 'ETF');
      if (market === 'us') {
        filtered = filtered.filter(q => ['NMS', 'NYQ', 'NGM', 'NCM', 'PCX', 'BTS'].includes(q.exchange) ||
          q.exchDisp === 'NASDAQ' || q.exchDisp === 'NYSE');
      }
      results = filtered.map(q => ({
        symbol: q.symbol,
        name: q.longname || q.shortname || q.symbol,
        exchange: q.exchDisp || q.exchange,
        type: q.quoteType
      }));
    }

    res.json(results);
  } catch (err) {
    console.error('[Search Stocks Error]:', err.message);
    res.json([]);
  }
});

// -------------------------------------------------------------
// AMFI Mutual Fund Search Proxy
// -------------------------------------------------------------
let amfiMasterCache = null;
let amfiCacheTime = 0;
const AMFI_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

async function getAmfiMaster() {
  if (amfiMasterCache && Date.now() - amfiCacheTime < AMFI_CACHE_TTL) return amfiMasterCache;
  try {
    const res = await axios.get('https://api.mfapi.in/mf', { timeout: 10000 });
    if (res.data && Array.isArray(res.data)) {
      amfiMasterCache = res.data;
      amfiCacheTime = Date.now();
      console.log(`[AMFI] Cached ${amfiMasterCache.length} mutual fund schemes`);
    }
  } catch (err) {
    console.error('[AMFI Master Fetch Error]:', err.message);
  }
  return amfiMasterCache || [];
}

router.get('/search/mutual-funds', async (req, res) => {
  try {
    const { q } = req.query;
    if (!q || q.length < 2) return res.json([]);

    const master = await getAmfiMaster();
    const queryTerms = q.toLowerCase().split(/\s+/);

    const matches = master
      .filter(m => {
        const name = (m.schemeName || '').toLowerCase();
        return queryTerms.every(term => name.includes(term));
      })
      .slice(0, 15)
      .map(m => ({
        schemeCode: String(m.schemeCode),
        schemeName: m.schemeName
      }));

    res.json(matches);
  } catch (err) {
    console.error('[Search MF Error]:', err.message);
    res.json([]);
  }
});

router.get('/nav/mutual-funds/:schemeCode', async (req, res) => {
  try {
    const { date } = req.query;
    const mfRes = await axios.get(`https://api.mfapi.in/mf/${req.params.schemeCode}`, { timeout: 8000 });
    const dataArray = mfRes.data?.data;

    if (dataArray && dataArray.length > 0) {
      let match = dataArray[0];
      if (date) {
        const targetDateObj = new Date(date);
        match = dataArray.find(d => {
          const [dDD, dMM, dYYYY] = d.date.split('-');
          const dObj = new Date(`${dYYYY}-${dMM}-${dDD}`);
          return dObj <= targetDateObj;
        }) || dataArray[0];
      }
      res.json({ nav: parseFloat(match.nav), date: match.date });
    } else {
      res.status(404).json({ error: 'NAV not found' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// NPS NAV Lookup by Scheme Code and Date
// -------------------------------------------------------------
router.get('/nav/nps/:schemeCode', async (req, res) => {
  try {
    const { schemeCode } = req.params;
    const { date } = req.query;
    const cleanDate = date || new Date().toISOString().split('T')[0];

    // 1. Try database table nps_daily_navs first (Protean verified)
    const { data: dbRows } = await supabase
      .from('nps_daily_navs')
      .select('*')
      .eq('scheme_code', schemeCode)
      .lte('nav_date', cleanDate)
      .order('nav_date', { ascending: false })
      .limit(1);

    if (dbRows && dbRows.length > 0) {
      return res.json({ nav: Number(dbRows[0].nav), date: dbRows[0].nav_date, source: 'protean_db' });
    }

    // 2. Fallback to historical cache
    const histMap = await fetchNpsHistoricalNav(schemeCode);
    if (histMap && histMap.size > 0) {
      if (histMap.has(cleanDate)) {
        return res.json({ nav: histMap.get(cleanDate), date: cleanDate, source: 'historical_archive' });
      }
      const dates = Array.from(histMap.keys()).filter(d => d <= cleanDate).sort().reverse();
      if (dates.length > 0) {
        return res.json({ nav: histMap.get(dates[0]), date: dates[0], source: 'historical_archive' });
      }
    }

    res.status(404).json({ error: 'NPS NAV not found for given date' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Universal On-Demand NAV Catch-Up Endpoint (Mutual Funds + NPS)
router.post('/refresh-navs', authenticateToken, async (req, res) => {
  try {
    const results = await syncAllMissingNavs();
    const sipProcessing = await processDueSips();
    res.json({
      success: true,
      message: `Sync complete: ${results.npsUpdated} NPS schemes & ${results.mfUpdated} Mutual Funds updated.`,
      results,
      sipProcessing
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/refresh-prices/status', authenticateToken, (req, res) => {
  res.json(_loginSyncState);
});

// Live Price Engine API Refresh
export function hasStaleActiveHistoricalPrices(holdings = [], hp = {}, todayISO = getTodayIST()) {
  const prevD = new Date(`${todayISO}T00:00:00Z`);
  prevD.setUTCDate(prevD.getUTCDate() - 1);
  const prevISO = prevD.toISOString().slice(0, 10);
  const lastCompletedNseDay = getLastTradingDay(prevISO, 'NSE');
  const lastCompletedNyseDay = getLastTradingDay(prevISO, 'NYSE');

  for (const h of holdings) {
    if (Number(h.quantity) <= 0) continue;
    if (!['in_stocks', 'us_stocks', 'mutual_funds'].includes(h.category_id)) continue;
    const clean = String(h.symbol || '').replace(/\.(NS|BO)$/i, '');
    const series = hp[h.symbol] || hp[clean] || hp[`${clean}.NS`] || hp[`${clean}.BO`] || {};
    const dates = Object.keys(series).sort();
    const latest = dates.length > 0 ? dates[dates.length - 1] : '';
    const targetDay = h.category_id === 'us_stocks' ? lastCompletedNyseDay : lastCompletedNseDay;
    if (!latest || latest < targetDay) return true;
  }
  return false;
}

router.post('/refresh-prices', authenticateToken, async (req, res) => {
  const startTime = Date.now();
  const isLogin = req.body?.trigger === 'LOGIN' || req.query?.trigger === 'LOGIN';

  if (isLogin) {
    _loginSyncState = { ..._loginSyncState, active: true, updatedCount: 0, missedEodRebuilt: false };
    // Fast-path: Return immediately so login and dashboard render are 100% unblocked (0ms latency)
    res.json({
      success: true,
      message: 'Background login asset auto-sync initiated',
      queued: true,
      startedAt: startTime
    });

    // Execute cloud delta sync, live quote refresh, missed candle healing, and missed EOD catch-up synchronously inside login worker
    setImmediate(async () => {
      let totalUpdated = 0;
      let missedEodRebuilt = false;
      let ranHistHeal = false;
      try {
        // 1. Pull any missed pnl_history, transactions, or updated holdings from Supabase first (<200ms delta)
        const deltaResult = await reconcileRecentCloudDelta({ force: true }).catch(() => ({ synced: false }));
        if (deltaResult?.synced) {
          totalUpdated += (Number(deltaResult.pnlPulled) || 0) + (Number(deltaResult.txPulled) || 0) + (Number(deltaResult.holdingsUpdated) || 0) + (Number(deltaResult.liabilitiesUpdated) || 0);
        }

        // 1a. Backfill any missing daily USD/INR FX closes so the USD chart and valuations never stay stuck on old dates
        try {
          const fxHeal = await healMissingHistoricalFxRates().catch(() => ({ updated: 0 }));
          totalUpdated += Number(fxHeal?.updated) || 0;
          await fetchFxRate({ force: true }).catch(() => {});
        } catch (_) {}

        // 2. Refresh live market prices & NAVs into RAM (Rule 18: persist closing prices ONLY once off-market when stale)
        await loadHistoricalPricesAsync();
        const shouldPersistClosing = !isAnyMarketOpen();
        const result = await refreshActiveHoldingsPrices({ forceAll: isAnyMarketOpen(), marketSession: 'ALL', persistToDb: shouldPersistClosing });
        totalUpdated += Number(result?.updatedCount) || 0;

        // 2a. Check & sync latest published NPS/MF NAVs on login (ensures same-day login reflects newly published Protean CRA NAVs immediately)
        try {
          const navSyncResult = await syncAllMissingNavs({ persistToDb: true }).catch(() => null);
          if (navSyncResult?.npsUpdated > 0) {
            totalUpdated += navSyncResult.npsUpdated;
            await syncRecentNpsEodValuations().catch(() => {});
          }
          if (navSyncResult?.mfUpdated > 0) {
            totalUpdated += navSyncResult.mfUpdated;
          }
        } catch (_) {}

        // 2b. Bridge any missed multi-day historical closing candles (e.g. skipped login on prior trading days) BEFORE EOD catch-up & chart render
        const holdings = await db.select('holdings');
        const hp = getHistoricalPricesMap();
        if (hasStaleActiveHistoricalPrices(holdings, hp)) {
          ranHistHeal = true;
          const histHeal = await healRecentHistoricalPrices({ triggerEodSync: false }).catch(() => ({ updated: 0 }));
          totalUpdated += Number(histHeal?.updated) || 0;
        }

        // 3. Fast in-process EOD catch-up for any missed days (safe for both Cloud & Local, ~2s)
        let missedEodStatus = null;
        try {
          missedEodStatus = await checkAndTriggerMissedEodRebuild({ waitForCompletion: true });
          if (missedEodStatus?.rebuilt || missedEodStatus?.triggeredAsync) {
            missedEodRebuilt = Boolean(missedEodStatus?.rebuilt);
            totalUpdated++;
          }
        } catch (_) {}

        // Only invalidate summary/holdings/daily-pnl caches when prices/balances/EOD actually changed; never wipe Buy/Stock Intelligence caches
        if (totalUpdated > 0 || missedEodRebuilt) {
          invalidateAllPortfolioCaches({
            includeTransactions: false,
            includeBuyAnalysis: false,
            includeStockIntelligence: false,
            includeBenchmark: false
          });
        }

        const durationMs = Date.now() - startTime;
        logSyncEvent({
          jobType: 'LOGIN_SYNC',
          jobName: 'Webpage Login Asset Auto-Sync',
          scheduledTime: 'On Webpage Login',
          runTime: new Date().toISOString(),
          status: 'SUCCESS',
          durationMs,
          details: `Checked live quotes, cloud delta & EOD (${totalUpdated} change(s)).${missedEodRebuilt ? ' Missed EOD dates synced.' : ''}`
        });
      } catch (bgErr) {
        console.warn('[RefreshPrices:LoginBackground] Warning:', bgErr.message);
      } finally {
        const prevCompletedAt = _loginSyncState.lastCompletedAt;
        _loginSyncState = { active: false, lastCompletedAt: Date.now(), updatedCount: totalUpdated, missedEodRebuilt };

        // 4. Defer heavy local liability audit (and historical audit if skipped above) after UI login sync settles (15m throttle)
        const shouldDeepHeal = !prevCompletedAt || (Date.now() - prevCompletedAt > 15 * 60 * 1000);
        if (shouldDeepHeal && !process.env.RENDER && process.env.NODE_ENV !== 'production') {
          setImmediate(async () => {
            try {
              const liabHeal = await healLiabilityBalances().catch(() => ({ healed: 0 }));
              const histHeal = ranHistHeal
                ? { updated: 0 }
                : await healRecentHistoricalPrices({ triggerEodSync: true }).catch(() => ({ updated: 0 }));
              if (liabHeal.healed > 0 && !(histHeal.updated > 0)) {
                const lastDay = getLastTradingDay(getTodayIST(), 'NSE');
                try {
                  const { fork } = await import('node:child_process');
                  const scriptPath = (await import('node:path')).default.join(process.cwd(), 'scripts', 'rebuild_portfolio_eod.mjs');
                  const child = fork(scriptPath, [`--from=${lastDay}`, '--no-heal'], { stdio: 'ignore' });
                  await new Promise(resolve => child.on('exit', resolve));
                } catch (_) {}
              }
              if ((Number(liabHeal.healed) || 0) + (Number(histHeal.updated) || 0) > 0) {
                invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false, includeBenchmark: false });
              }
            } catch (_) {}
          });
        }
      }
    });
    return;
  }

  if (req.body?.equityOnly) {
    // Fast equity-only quote refresh: polls NSE/BSE & US quotes via Yahoo Finance in ~1.2s
    // Skips heavy AMFI/Protean scrapers and full-year EOD cascades
    try {
      await loadHistoricalPricesAsync();
      const result = await refreshActiveHoldingsPrices({ forceAll: true, marketSession: 'ALL', persistToDb: false });
      invalidateStockIntelligenceCache();
      invalidateSummaryCache();
      invalidateHoldingsResponseCache();
      return res.json({
        success: true,
        equityOnly: true,
        updatedCount: result?.updatedCount || 0,
        durationMs: Date.now() - startTime
      });
    } catch (err) {
      console.warn('[RefreshPrices:EquityOnly] Warning:', err.message);
      return res.status(500).json({ error: 'Failed to refresh equity quotes: ' + err.message });
    }
  }

  try {
    await loadHistoricalPricesAsync();

    // Clear 1-hour Protean cache on manual refresh so fresh CRA lookups are never blocked
    if (!isLogin) {
      clearProteanCache();
    }
    // 1. Backfill missing historical FX closes & force-refresh live USD/INR rate (so USD chart updates immediately on Sync!)
    const fxHeal = await healMissingHistoricalFxRates().catch(e => {
      console.warn('[RefreshPrices] FX history heal warning:', e.message);
      return { updated: 0 };
    });
    await fetchFxRate({ force: true }).catch(() => {});

    // 2. Fast refresh all active holdings (US, IN, MF, NPS) with top priority (~1-2s response);
    // off-market sync persists newly settled closing quotes once so Supabase never stays days behind
    const result = await refreshActiveHoldingsPrices({ forceAll: true, marketSession: 'ALL', persistToDb: !isAnyMarketOpen() });

    // 2a. Heal missed historical daily candles if any active holding lags completed sessions
    const holdingsNow = await db.select('holdings');
    if (hasStaleActiveHistoricalPrices(holdingsNow, getHistoricalPricesMap())) {
      await healRecentHistoricalPrices({ triggerEodSync: false }).catch(e => {
        console.warn('[RefreshPrices] Historical candle heal warning:', e.message);
      });
    }

    // 2b. Authoritative NPS & Mutual Fund NAV sync: persist fresh NAVs to DB and update EOD logs on manual refresh
    if (!isLogin) {
      const navSyncResult = await syncAllMissingNavs({ persistToDb: true }).catch(e => {
        console.warn('[RefreshPrices] NAV sync warning:', e.message);
        return null;
      });
      if (navSyncResult?.npsUpdated > 0) {
        await syncRecentNpsEodValuations().catch(e => {
          console.warn('[RefreshPrices] NPS EOD valuation sync warning:', e.message);
        });
      }
    }

    // 2c. For manual triggers or in the background, refresh inactive holdings only if explicitly requested
    if (!isLogin && req.body?.refreshInactive) {
      refreshAllHoldingsPrices({ persistToDb: false }).catch(err => console.warn('[RefreshAll Inactive Warning]:', err.message));
    }

    // 3. Check & synchronously catch up missed EOD trading sessions (e.g. user logged in after a couple of days away)
    let missedEodStatus = null;
    try {
      missedEodStatus = await checkAndTriggerMissedEodRebuild({ waitForCompletion: true });
      if (missedEodStatus?.needed) {
        console.log(`[RefreshPrices] Missed EOD detected on manual sync (Latest: ${missedEodStatus.latestLogDate}, Last trading: ${missedEodStatus.lastCompletedTradingDay}, rebuilt=${missedEodStatus.rebuilt}).`);
      }
    } catch (eodErr) {
      console.warn('[RefreshPrices Missed EOD Check Warning]:', eodErr.message);
    }

    const durationMs = Date.now() - startTime;
    logSyncEvent({
      jobType: isLogin ? 'LOGIN_SYNC' : 'MANUAL_SYNC',
      jobName: isLogin ? 'Webpage Login Asset Auto-Sync' : 'Live Asset Price Refresh',
      scheduledTime: isLogin ? 'On Webpage Login' : 'Manual / UI Trigger',
      runTime: new Date().toISOString(),
      status: 'SUCCESS',
      durationMs,
      details: `Refreshed live quotes, FX (${fxHeal?.updated || 0} dates), and NAVs (${result?.updatedCount || 0} holdings updated).${missedEodStatus?.rebuilt ? ' Missed EOD dates rebuilt.' : ''}`
    });
    // Capture precise NPS CRA publication status
    let npsStatus = null;
    try {
      const npsBatch = await fetchProteanNpsNavBatch();
      const sampleItem = npsBatch && npsBatch.size > 0 ? [...npsBatch.values()][0] : null;
      const expectedNpsDate = formatCleanQuoteDate(getLastTradingDay(getTodayIST(), 'NSE'));
      const latestPublishedDate = sampleItem?.quoteDate || expectedNpsDate;
      const isAwaiting = isProteanNavStale();
      npsStatus = {
        latestPublishedDate,
        awaitingDate: expectedNpsDate,
        isAwaitingPublication: isAwaiting,
        message: isAwaiting 
          ? `Checked Protean CRA: Latest published archive is ${latestPublishedDate}. Official CRA ${expectedNpsDate} archive is awaited and will auto-sync on publication.`
          : `NPS NAVs updated to ${latestPublishedDate}!`
      };
    } catch (npsErr) {
      console.warn('[RefreshPrices NPS Status Warning]:', npsErr.message);
    }

    // Invalidate portfolio/calendar caches cleanly without destroying precomputed Stock/Buy Analysis snapshots (they reconcile live prices dynamically)
    invalidateAllPortfolioCaches({
      includeTransactions: true,
      includeBuyAnalysis: false,
      includeStockIntelligence: false,
      includeBenchmark: true
    });
    res.json({ success: true, ...result, missedEodStatus, npsStatus });
  } catch (err) {
    const durationMs = Date.now() - startTime;
    logSyncEvent({
      jobType: isLogin ? 'LOGIN_SYNC' : 'MANUAL_SYNC',
      jobName: isLogin ? 'Webpage Login Asset Auto-Sync' : 'Live Asset Price Refresh',
      scheduledTime: isLogin ? 'On Webpage Login' : 'Manual / UI Trigger',
      runTime: new Date().toISOString(),
      status: 'FAILED',
      durationMs,
      details: 'Sync failed: ' + err.message,
      error: err.message
    });
    res.status(500).json({ error: err.message });
  }
});

// Comprehensive Data Self-Healing Endpoint (FX, Prices, NAVs, Holding Parity)
router.post('/self-heal', authenticateToken, async (req, res) => {
  try {
    const result = await runComprehensiveSelfHealing();
    res.json({ success: true, message: 'Self-healing scan complete.', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// NPS scheme master list
let npsSchemeMasterCache = null;
let npsCacheTime = 0;

router.get('/search/nps-schemes', async (req, res) => {
  try {
    if (!npsSchemeMasterCache || Date.now() - npsCacheTime > AMFI_CACHE_TTL) {
      const npsHoldings = await db.selectWhere('holdings', { category_id: 'nps' });
      const schemeSet = new Map();

      npsHoldings.forEach(h => {
        schemeSet.set(h.symbol, { schemeCode: h.symbol, schemeName: h.name });
      });

      const masterSchemes = [
        { schemeCode: 'SM008001', schemeName: 'SBI Pension - Scheme E Tier I' },
        { schemeCode: 'SM008002', schemeName: 'SBI Pension - Scheme C Tier I' },
        { schemeCode: 'SM008003', schemeName: 'SBI Pension - Scheme G Tier I' },
        { schemeCode: 'SM001001', schemeName: 'HDFC Pension - Scheme E Tier I' },
        { schemeCode: 'SM001002', schemeName: 'HDFC Pension - Scheme C Tier I' },
        { schemeCode: 'SM001003', schemeName: 'HDFC Pension - Scheme G Tier I' },
        { schemeCode: 'SM002001', schemeName: 'ICICI Pru Pension - Scheme E Tier I' },
        { schemeCode: 'SM002002', schemeName: 'ICICI Pru Pension - Scheme C Tier I' },
        { schemeCode: 'SM002003', schemeName: 'ICICI Pru Pension - Scheme G Tier I' },
        { schemeCode: 'SM003001', schemeName: 'Kotak Pension - Scheme E Tier I' },
        { schemeCode: 'SM003002', schemeName: 'Kotak Pension - Scheme C Tier I' },
        { schemeCode: 'SM003003', schemeName: 'Kotak Pension - Scheme G Tier I' },
        { schemeCode: 'SM004001', schemeName: 'Aditya Birla SL Pension - Scheme E Tier I' },
        { schemeCode: 'SM004002', schemeName: 'Aditya Birla SL Pension - Scheme C Tier I' },
        { schemeCode: 'SM004003', schemeName: 'Aditya Birla SL Pension - Scheme G Tier I' },
        { schemeCode: 'SM005001', schemeName: 'LIC Pension - Scheme E Tier I' },
        { schemeCode: 'SM005002', schemeName: 'LIC Pension - Scheme C Tier I' },
        { schemeCode: 'SM005003', schemeName: 'LIC Pension - Scheme G Tier I' },
        { schemeCode: 'SM006001', schemeName: 'UTI Pension - Scheme E Tier I' },
        { schemeCode: 'SM006002', schemeName: 'UTI Pension - Scheme C Tier I' },
        { schemeCode: 'SM006003', schemeName: 'UTI Pension - Scheme G Tier I' },
        { schemeCode: 'SM007001', schemeName: 'Tata Pension - Scheme E Tier I' },
        { schemeCode: 'SM007002', schemeName: 'Tata Pension - Scheme C Tier I' },
        { schemeCode: 'SM007003', schemeName: 'Tata Pension - Scheme G Tier I' },
        { schemeCode: 'SM010001', schemeName: 'Max Life Pension - Scheme E Tier I' },
        { schemeCode: 'SM010002', schemeName: 'Max Life Pension - Scheme C Tier I' },
        { schemeCode: 'SM010003', schemeName: 'Max Life Pension - Scheme G Tier I' },
        { schemeCode: 'SM001004', schemeName: 'HDFC Pension - Scheme A Tier I' },
        { schemeCode: 'SM002004', schemeName: 'ICICI Pru Pension - Scheme A Tier I' },
        { schemeCode: 'SM008004', schemeName: 'SBI Pension - Scheme A Tier I' }
      ];

      masterSchemes.forEach(s => {
        if (!schemeSet.has(s.schemeCode)) schemeSet.set(s.schemeCode, s);
      });

      npsSchemeMasterCache = Array.from(schemeSet.values());
      npsCacheTime = Date.now();
    }

    const { q } = req.query;
    if (q && q.length > 0) {
      const query = q.toLowerCase();
      const filtered = npsSchemeMasterCache.filter(s =>
        s.schemeName.toLowerCase().includes(query) || s.schemeCode.toLowerCase().includes(query)
      );
      return res.json(filtered);
    }

    res.json(npsSchemeMasterCache);
  } catch (err) {
    console.error('[NPS Schemes Error]:', err.message);
    res.json([]);
  }
});

// -------------------------------------------------------------
// Fetch Existing Accounts (for Bank, Loan, EPF, CC dropdowns)
// -------------------------------------------------------------
router.get('/accounts', authenticateToken, async (req, res) => {
  try {
    const banks = await db.selectWhere('holdings', { category_id: 'bank' });
    const epf = await db.selectWhere('holdings', { category_id: 'epf' });
    const loans = await db.selectWhere('liabilities', { category_id: 'loans' });
    const creditCards = await db.selectWhere('liabilities', { category_id: 'credit_cards' });

    res.json({
      banks: banks.map(b => b.name),
      epf: epf.map(e => e.name),
      loans: loans.map(l => l.name),
      creditCards: creditCards.map(c => c.name)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
