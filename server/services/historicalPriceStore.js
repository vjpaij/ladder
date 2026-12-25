import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import YF from 'yahoo-finance2';
import { resolveCanonicalTicker, getCleanSymbol } from './stockIntelligence/symbolAliasService.js';
import { getLastTradingDay, getTodayIST } from './marketCalendar.js';

const yahooFinance = new YF();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HISTORICAL_PRICES_FILE = path.join(__dirname, '../../data/historical_prices.json');

/**
 * Stream-parses `historical_prices.json` one top-level `"SYMBOL": { ... }` entry at a time
 * and compacts unheld universe symbols immediately before moving to the next entry.
 * Avoids `JSON.parse()` on the full 24 MB dictionary allocating ~350 MB of temporary V8 objects
 * simultaneously under 512 MB cloud containers (e.g. Render).
 */
export async function parseCompactedHistoricalPricesStream(filePath, keepFull = new Set(), cutoffDate = '') {
  const result = {};
  const stream = fs.createReadStream(filePath, { encoding: 'utf-8', highWaterMark: 64 * 1024 });

  let state = 'SEEK_ROOT_OPEN';
  let keyParts = [];
  let valParts = [];
  let currentKey = '';
  let inStr = false;
  let escaped = false;
  let valDepth = 0;

  const commitEntry = (sym, rawObjText) => {
    const series = JSON.parse(rawObjText);
    if (!series || typeof series !== 'object') return;
    const isProtected =
      sym.startsWith('^') ||
      /^(SM|POP)\d+/i.test(sym) ||
      /^\d{5,7}$/.test(sym) ||
      keepFull.has(sym);
    if (isProtected) {
      result[sym] = series;
      return;
    }
    const keys = Object.keys(series);
    if (keys.length <= 320 || !cutoffDate) {
      result[sym] = series;
      return;
    }
    const trimmed = {};
    for (const d of keys) {
      if (d >= cutoffDate) trimmed[d] = series[d];
    }
    result[sym] = trimmed;
  };

  for await (const chunk of stream) {
    let sliceStart = 0;
    const len = chunk.length;

    for (let i = 0; i < len; i++) {
      const ch = chunk[i];

      if (state === 'SEEK_ROOT_OPEN') {
        if (ch === '{') state = 'SEEK_KEY_OR_END';
        continue;
      }

      if (state === 'SEEK_KEY_OR_END') {
        if (ch === '}') {
          state = 'DONE';
          break;
        }
        if (ch === '"') {
          keyParts = [];
          sliceStart = i;
          escaped = false;
          state = 'IN_KEY';
        }
        continue;
      }

      if (state === 'IN_KEY') {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          keyParts.push(chunk.slice(sliceStart, i + 1));
          currentKey = JSON.parse(keyParts.join(''));
          keyParts = [];
          state = 'SEEK_COLON';
        }
        continue;
      }

      if (state === 'SEEK_COLON') {
        if (ch === ':') state = 'SEEK_VAL_START';
        continue;
      }

      if (state === 'SEEK_VAL_START') {
        if (ch === '{') {
          valParts = [];
          sliceStart = i;
          valDepth = 1;
          inStr = false;
          escaped = false;
          state = 'IN_VAL';
        } else if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
          throw new Error(`Unexpected top-level JSON value token '${ch}' for key ${currentKey}`);
        }
        continue;
      }

      if (state === 'IN_VAL') {
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
        } else if (ch === '"') {
          inStr = true;
        } else if (ch === '{') {
          valDepth++;
        } else if (ch === '}') {
          valDepth--;
          if (valDepth === 0) {
            valParts.push(chunk.slice(sliceStart, i + 1));
            commitEntry(currentKey, valParts.join(''));
            valParts = [];
            currentKey = '';
            state = 'SEEK_KEY_OR_END';
          }
        }
      }
    }

    if (state === 'IN_KEY') {
      keyParts.push(chunk.slice(sliceStart));
    } else if (state === 'IN_VAL') {
      valParts.push(chunk.slice(sliceStart));
    }
    if (state === 'DONE') break;
  }

  return result;
}

let historicalPricesCache = {};
let isLoaded = false;
let loadPromise = null;
let isSaving = false;
let _needsSaveAgain = false;
let _saveDebounceTimer = null;
let _pendingSaveResolvers = [];
let lastLoadedMtime = 0;

/**
 * Asynchronously loads the historical prices file without blocking the event loop.
 * Automatically detects if the disk file has been updated via file mtime and reloads.
 */
export async function loadHistoricalPricesAsync(forceReload = false) {
  if (loadPromise && !forceReload) return loadPromise;

  if (isLoaded && !forceReload) {
    try {
      if (fs.existsSync(HISTORICAL_PRICES_FILE)) {
        const stats = fs.statSync(HISTORICAL_PRICES_FILE);
        if (stats.mtimeMs > (lastLoadedMtime + 1000) && !isSaving) {
          forceReload = true;
        } else {
          return historicalPricesCache;
        }
      } else {
        return historicalPricesCache;
      }
    } catch (_) {
      return historicalPricesCache;
    }
  }

  const currentPromise = (async () => {
    try {
      // Remove orphaned atomic temp files left behind by interrupted writes (> 5 minutes old)
      try {
        const dataDir = path.dirname(HISTORICAL_PRICES_FILE);
        if (fs.existsSync(dataDir)) {
          const cutoff = Date.now() - 5 * 60 * 1000;
          for (const entry of fs.readdirSync(dataDir)) {
            if (entry.startsWith('historical_prices.json.') && entry.endsWith('.tmp')) {
              const fullTmp = path.join(dataDir, entry);
              const st = fs.statSync(fullTmp);
              if (st.size === 0 || st.mtimeMs < cutoff) {
                fs.unlinkSync(fullTmp);
              }
            }
          }
        }
      } catch (_) {}

      if (fs.existsSync(HISTORICAL_PRICES_FILE)) {
        const stats = await fs.promises.stat(HISTORICAL_PRICES_FILE);
        let parsed;

        if (process.env.RENDER) {
          // 512 MB Cloud Container Protection (e.g. Render Free Tier):
          // Stream-parse and compact non-portfolio universe entries immediately so V8 never
          // materializes all ~3M nested JSON entries (~350 MB spike) during cold load.
          const keepFull = new Set();
          try {
            const ovFile = path.join(path.dirname(HISTORICAL_PRICES_FILE), 'stock_intelligence_overview.json');
            if (fs.existsSync(ovFile)) {
              const ov = JSON.parse(fs.readFileSync(ovFile, 'utf-8'));
              for (const a of [...(ov.analyses || []), ...(ov.usAnalyses || [])]) {
                if (a?.symbol) {
                  const clean = String(a.symbol).replace(/\.(NS|BO)$/i, '').toUpperCase();
                  keepFull.add(a.symbol);
                  keepFull.add(clean);
                  keepFull.add(`${clean}.NS`);
                  keepFull.add(`${clean}.BO`);
                }
              }
            }
          } catch (_) {}
          const cutoffDate = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
          parsed = await parseCompactedHistoricalPricesStream(HISTORICAL_PRICES_FILE, keepFull, cutoffDate);
        } else {
          const raw = await fs.promises.readFile(HISTORICAL_PRICES_FILE, 'utf-8');
          parsed = JSON.parse(raw);
        }

        historicalPricesCache = parsed;
        lastLoadedMtime = stats.mtimeMs;
        isLoaded = true;
        console.log(`[Historical Pricing] Async-loaded cache for ${Object.keys(historicalPricesCache).length} assets${process.env.RENDER ? ' (stream-compacted)' : ''}.`);
      } else {
        historicalPricesCache = {};
        lastLoadedMtime = 0;
        isLoaded = true;
      }
    } catch (e) {
      console.error('[Historical Pricing] Failed to async-load cache:', e.message);
      historicalPricesCache = {};
      isLoaded = true;
    } finally {
      if (loadPromise === currentPromise) loadPromise = null;
    }
    return historicalPricesCache;
  })();

  loadPromise = currentPromise;
  return currentPromise;
}

/**
 * Force reload cache from disk
 */
export async function reloadHistoricalPricesCache() {
  lastLoadedMtime = 0;
  isLoaded = false;
  return loadHistoricalPricesAsync(true);
}

/**
 * Explicitly invalidate historical price cache
 */
export function invalidateHistoricalPriceCache() {
  lastLoadedMtime = 0;
  isLoaded = false;
}

/**
 * Get full cache map (or empty object if not yet loaded)
 */
export function getHistoricalPricesMap() {
  return historicalPricesCache;
}

/**
 * Persist historical prices cache to disk atomically with automatic debouncing.
 * Batches frequent symbol updates into a single write to prevent disk thrashing and memory pressure.
 */
export async function saveHistoricalPricesToFile(options = {}) {
  const debounce = options.debounce !== false;
  const delayMs = options.delayMs || 3000;

  if (debounce) {
    return new Promise((resolve, reject) => {
      _pendingSaveResolvers.push({ resolve, reject });
      if (_saveDebounceTimer) clearTimeout(_saveDebounceTimer);
      _saveDebounceTimer = setTimeout(() => {
        _saveDebounceTimer = null;
        _flushHistoricalPricesToFile();
      }, delayMs);
    });
  }

  return _flushHistoricalPricesToFile();
}

async function _flushHistoricalPricesToFile() {
  if (isSaving) {
    _needsSaveAgain = true;
    return;
  }
  isSaving = true;
  _needsSaveAgain = false;
  const resolvers = _pendingSaveResolvers;
  _pendingSaveResolvers = [];

  const tempPath = `${HISTORICAL_PRICES_FILE}.${Date.now()}.tmp`;
  try {
    // Monotonic disk merge: read existing disk file to ensure we never drop symbols or historical dates written by other processes
    let diskData = {};
    if (fs.existsSync(HISTORICAL_PRICES_FILE)) {
      try {
        const raw = await fs.promises.readFile(HISTORICAL_PRICES_FILE, 'utf-8');
        diskData = JSON.parse(raw);
      } catch (_) {}
    }
    // Merge: union of disk data and memory cache (memory updates matching dates, but older/extra disk dates are never lost)
    const merged = { ...diskData };
    for (const [sym, series] of Object.entries(historicalPricesCache)) {
      if (!merged[sym]) {
        merged[sym] = series;
      } else {
        merged[sym] = { ...merged[sym], ...series };
      }
    }

    // Tiered dataset governance (Rule 23 & Memory Protection):
    // 1. Portfolio holdings & benchmark indices retain 100% full multi-year history.
    // 2. Non-portfolio market candidates retain a rolling 250 trading days (1 full year)
    //    guaranteeing 100% data for 50-EMA, 30w-SMA, 126d RS, and 52w highs while keeping RAM safe.
    let portfolioSyms = null;
    try {
      const dbModule = await import('../db.js');
      const holdings = await dbModule.default.select('holdings');
      portfolioSyms = new Set();
      for (const h of (holdings || [])) {
        if (h.symbol) {
          const clean = h.symbol.replace(/\.(NS|BO)$/i, '').toUpperCase();
          portfolioSyms.add(clean);
          portfolioSyms.add(h.symbol.toUpperCase());
        }
      }
    } catch (_) {}

    const tieredMerged = {};
    for (const [sym, series] of Object.entries(merged)) {
      if (!series || typeof series !== 'object') continue;
      const clean = sym.replace(/\.(NS|BO)$/i, '').toUpperCase();
      const isPortfolio = portfolioSyms && (portfolioSyms.has(clean) || portfolioSyms.has(sym.toUpperCase()));
      const isBenchmark = sym.startsWith('^');

      if (isPortfolio || isBenchmark || !portfolioSyms) {
        tieredMerged[sym] = series;
      } else {
        const dates = Object.keys(series).sort();
        if (dates.length > 250) {
          const trimmed = {};
          for (const d of dates.slice(-250)) {
            trimmed[d] = series[d];
          }
          tieredMerged[sym] = trimmed;
        } else {
          tieredMerged[sym] = series;
        }
      }
    }
    historicalPricesCache = tieredMerged;
    await fs.promises.writeFile(tempPath, JSON.stringify(historicalPricesCache), 'utf-8');
    try {
      await fs.promises.rename(tempPath, HISTORICAL_PRICES_FILE);
    } catch (renameErr) {
      // Windows EPERM / EBUSY fallback
      await fs.promises.copyFile(tempPath, HISTORICAL_PRICES_FILE);
      await fs.promises.unlink(tempPath).catch(() => {});
    }
    try {
      const stats = await fs.promises.stat(HISTORICAL_PRICES_FILE);
      lastLoadedMtime = stats.mtimeMs;
    } catch (_) {
      lastLoadedMtime = Date.now();
    }
    resolvers.forEach(r => r.resolve());
  } catch (e) {
    console.error('[Historical Pricing] Failed to save historical prices to disk:', e.message);
    resolvers.forEach(r => r.reject(e));
    try {
      if (fs.existsSync(tempPath)) await fs.promises.unlink(tempPath);
    } catch (_) {}
  } finally {
    isSaving = false;
    if (_needsSaveAgain) {
      _needsSaveAgain = false;
      saveHistoricalPricesToFile({ debounce: true, delayMs: 1500 });
    }
  }
}

/**
 * Detects upstream feed partial corporate-action back-adjustment anomalies
 * (e.g., Yahoo Finance dividing Dec 15-23 closes of SBCL by 3 for a 2:1 bonus
 * while leaving Dec 14 and earlier unadjusted and omitting events.splits).
 *
 * Returns a Set of ISO dates where the upstream `officialMap` value MUST NOT
 * overwrite clean stored pre-ex-date closes in `storedSeries`.
 */
export function detectHalfAdjustedDates(officialMap = {}, storedSeries = {}, splitEventDates = new Set()) {
  const blockedDates = new Set();
  const offDates = Object.keys(officialMap).filter(d => Number(officialMap[d]) > 0).sort();
  if (offDates.length < 2) return blockedDates;

  for (let i = 1; i < offDates.length; i++) {
    const prevDate = offDates[i - 1];
    const curDate = offDates[i];
    const prevOff = Number(officialMap[prevDate]);
    const curOff = Number(officialMap[curDate]);
    if (!(prevOff > 0 && curOff > 0)) continue;

    const stepRatio = prevOff / curOff; // ~3.0 for 2:1 bonus, ~2.0 for 1:1 bonus / 2:1 split, etc.
    const isDrop = stepRatio >= 1.35; // >26% single-day drop in upstream feed
    if (!isDrop) continue;

    const hasConfirmedSplitEvent = splitEventDates && splitEventDates.has(curDate);
    const storedPrev = Number(storedSeries[prevDate]);
    const storedCur = Number(storedSeries[curDate]);

    // Case 1: Stored series agrees with upstream BEFORE the drop, AND disagrees by ~stepRatio AFTER the drop
    const prevMatches = storedPrev > 0 && Math.abs(storedPrev - prevOff) / prevOff <= 0.12;
    const curOnPreScale = storedCur > 0 && Math.abs((storedCur / curOff) - stepRatio) / stepRatio <= 0.18;

    if (prevMatches && curOnPreScale) {
      // Upstream only back-adjusted starting at curDate (or premature window).
      // Block overwriting every date from curDate forward that stays on the depressed ~1/stepRatio scale
      // while matching either stored pre-drop bars or staying disconnected from prevOff.
      for (let j = i; j < offDates.length; j++) {
        const d = offDates[j];
        const oVal = Number(officialMap[d]);
        if (!(oVal > 0)) continue;
        const sVal = Number(storedSeries[d]);
        const storedMatchesUnadjusted = sVal > 0 && Math.abs((sVal / oVal) - stepRatio) / stepRatio <= 0.22;
        const stillDepressed = !hasConfirmedSplitEvent && oVal <= prevOff * (1.25 / stepRatio);
        if (storedMatchesUnadjusted || (sVal > 0 && stillDepressed && Math.abs(sVal - prevOff) / prevOff <= 0.35)) {
          blockedDates.add(d);
        } else if (!hasConfirmedSplitEvent && !sVal && stillDepressed) {
          blockedDates.add(d);
        } else {
          break;
        }
      }
      if (blockedDates.size > 0) {
        return blockedDates;
      }
    }

    // Case 2: Single-day unexplained drop with NO split event where storedCur is already clean near storedPrev
    if (!hasConfirmedSplitEvent && storedCur > 0 && storedPrev > 0) {
      const storedDelta = Math.abs(storedCur - storedPrev) / storedPrev;
      if (storedDelta <= 0.18 && Math.abs(storedPrev - prevOff) / prevOff <= 0.12) {
        blockedDates.add(curDate);
      }
    }
  }

  return blockedDates;
}

/**
 * Fetch historical prices for a specific symbol from official sources
 */
export async function fetchHistoricalPricesForSymbol(symbol, category = 'in_stocks', startDate = null) {
  if (!symbol) return {};
  const prices = {};

  try {
    if (category === 'mutual_funds' || /^\d{5,7}$/.test(String(symbol).trim())) {
      const res = await axios.get(`https://api.mfapi.in/mf/${symbol}`, { timeout: 10000 });
      if (res.data && Array.isArray(res.data.data)) {
        res.data.data.forEach(item => {
          if (!item.date || item.nav == null) return;
          const parts = item.date.split('-');
          if (parts.length === 3) {
            const dStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
            const nav = parseFloat(item.nav);
            if (!isNaN(nav) && nav > 0) prices[dStr] = nav;
          }
        });
      }
      return prices;
    }

    if (category === 'nps' || String(symbol).startsWith('SM') || String(symbol).startsWith('POP')) {
      const res = await axios.get(`https://npsnav.in/api/historical/${symbol}`, { timeout: 10000 });
      if (res.data && Array.isArray(res.data.data)) {
        res.data.data.forEach(item => {
          if (!item.date || item.nav == null) return;
          const parts = item.date.split('-');
          if (parts.length === 3) {
            const dStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
            const nav = parseFloat(item.nav);
            if (!isNaN(nav) && nav > 0) prices[dStr] = nav;
          }
        });
      }
      return prices;
    }

    // Equity (Indian & US stocks)
    const isIndian = category === 'in_stocks' || (category !== 'us_stocks' && !symbol.includes('.') && !['AAPL', 'MSFT', 'GOOG', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA', 'PLTR', 'AVGO', 'ANET', 'CRM', 'TSM'].includes(symbol.toUpperCase()));
    const symbolMap = {
      'TATAMOTORS': 'TMPV.NS',
      'TATAMTRDVR': 'TMPV.NS',
      'SWANENERGY': '503310.BO',
      'RINFRA': 'RELINFRA.NS',
      'GMRINFRA': 'GMRAIRPORT.NS',
      'BARBEQUE': '543283.BO',
      'DRONEACHARYA': 'DRONACHARYA.BO',
      'ADORWELD': 'ADOR.NS'
    };

    const resolved = resolveCanonicalTicker(symbol);
    let fetchSym = (resolved && resolved !== symbol) ? resolved : (symbolMap[symbol] || symbol);
    if (isIndian && !fetchSym.endsWith('.NS') && !fetchSym.endsWith('.BO')) {
      fetchSym = `${fetchSym}.NS`;
    }

    const startMs = startDate ? new Date(startDate).getTime() - (86400000 * 5) : new Date('2024-01-01T00:00:00Z').getTime();
    const endMs = Date.now() + 86400000;
    const p1 = new Date(startMs).toISOString().split('T')[0];
    const p2 = new Date(endMs).toISOString().split('T')[0];

    let quotesFound = false;
    let earliestQuoteTime = Infinity;

    const fetchYahooUrl = async (s) => {
      const result = await yahooFinance.chart(s, {
        period1: p1,
        period2: p2,
        interval: '1d'
      });
      
      if (result && result.quotes && result.quotes.length > 0) {
        result.quotes.forEach(quote => {
          if (!quote.date) return;
          const offsetDate = new Date(quote.date.getTime() - (quote.date.getTimezoneOffset() * 60000));
          const dStr = offsetDate.toISOString().split('T')[0];
          // Always prioritize actual market closing price (quote.close) matching GoCharting, TradingView, and exchange executions
          // If close/adjclose is null (e.g. circuit freeze or post-market), gracefully fall back to open, high, or regularMarketPrice
          const val = (quote.close !== null && quote.close !== undefined && !isNaN(quote.close) && quote.close > 0)
            ? quote.close
            : (quote.adjclose !== null && quote.adjclose !== undefined && !isNaN(quote.adjclose) && quote.adjclose > 0)
              ? quote.adjclose
              : (quote.open !== null && quote.open !== undefined && !isNaN(quote.open) && quote.open > 0)
                ? quote.open
                : (quote.high !== null && quote.high !== undefined && !isNaN(quote.high) && quote.high > 0)
                  ? quote.high
                  : (Number(result?.meta?.regularMarketPrice) > 0 ? Number(result.meta.regularMarketPrice) : null);

          if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
            if (!prices[dStr]) prices[dStr] = Number(Number(val).toFixed(2));
            const qTime = quote.date.getTime();
            if (qTime < earliestQuoteTime) earliestQuoteTime = qTime;
          }
        });
        if (Object.keys(prices).length > 0) quotesFound = true;
      }
    };

    try {
      await fetchYahooUrl(fetchSym);

      // If no quotes found, OR if the earliest quote is significantly later than requested start date (e.g. recently listed on NSE but traded on BSE before)
      const isIncompleteCoverage = quotesFound && (earliestQuoteTime - startMs > 86400000 * 15);
      
      if ((!quotesFound || isIncompleteCoverage) && fetchSym.endsWith('.NS')) {
        const cleanBase = symbol.replace(/\.(NS|BO)$/i, '');
        if (!fetchSym.includes('-SM')) {
          try {
            await fetchYahooUrl(`${cleanBase}-SM.NS`);
          } catch (eSme) {
            // SME fallback did not match
          }
        }
        if (!quotesFound) {
          const boSym = fetchSym.replace(/\.NS$/, '.BO');
          try {
            await fetchYahooUrl(boSym);
          } catch (e2) {
            console.warn(`[Yahoo Fallback] Failed for ${boSym}:`, e2.message);
          }
        }
      }
    } catch (err) {
      // If .NS failed, fallback to SME or .BO for Indian stocks
      if (isIndian && fetchSym.endsWith('.NS')) {
        const cleanBase = symbol.replace(/\.(NS|BO)$/i, '');
        if (!fetchSym.includes('-SM')) {
          try {
            await fetchYahooUrl(`${cleanBase}-SM.NS`);
          } catch (eSme) {
            // SME fallback did not match
          }
        }
        if (!quotesFound) {
          const boSym = fetchSym.replace(/\.NS$/, '.BO');
          try {
            await fetchYahooUrl(boSym);
          } catch (e2) {
            console.warn(`[Yahoo Fallback] Failed for ${boSym}:`, e2.message);
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[Historical Pricing] Fetch error for ${symbol}:`, err.message);
  }

  return prices;
}

/**
 * Ensure historical prices exist for a symbol, automatically fetching and caching if missing.
 * Supports options object { forceRefresh: boolean, startDate: string } or startDate string for backwards compatibility.
 */
export async function ensureHistoricalPricesForSymbol(symbol, category = 'in_stocks', optionsOrStartDate = null) {
  if (!symbol) return {};
  await loadHistoricalPricesAsync();

  const options = typeof optionsOrStartDate === 'object' && optionsOrStartDate !== null
    ? optionsOrStartDate
    : { startDate: optionsOrStartDate, forceRefresh: false };
  const forceRefresh = Boolean(options.forceRefresh);
  const startDate = options.startDate || null;

  const cleanSym = symbol.replace(/\.(NS|BO)$/i, '');
  const canonicalTicker = resolveCanonicalTicker(symbol);
  const cleanCanonical = getCleanSymbol(canonicalTicker);

  const existingKey = [symbol, cleanSym, `${cleanSym}.NS`, `${cleanSym}.BO`, canonicalTicker, cleanCanonical, `${cleanCanonical}.NS`, `${cleanCanonical}.BO`].find(k => k && historicalPricesCache[k] && Object.keys(historicalPricesCache[k]).length > 0);
  const existing = existingKey ? historicalPricesCache[existingKey] : {};

  const isIndian = category === 'in_stocks' || (category !== 'us_stocks' && !symbol.includes('.') && !['AAPL', 'MSFT', 'GOOG', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA', 'PLTR', 'AVGO', 'ANET', 'CRM', 'TSM'].includes(symbol.toUpperCase()));
  const lastTradingDay = getLastTradingDay(getTodayIST(), isIndian ? 'NSE' : 'NYSE');
  const neededStart = startDate ? String(startDate).slice(0, 10) : '2024-01-01';

  const dates = Object.keys(existing).sort();
  const latestDate = dates.length > 0 ? dates[dates.length - 1] : null;
  const earliestDate = dates.length > 0 ? dates[0] : null;

  const isUpToDate = Boolean(latestDate && latestDate >= lastTradingDay);
  const hasHistoryBaseline = Boolean((earliestDate && earliestDate <= neededStart) || dates.length >= 200);

  const hasCoverage = !forceRefresh && isUpToDate && hasHistoryBaseline;

  if (hasCoverage) {
    return existing;
  }

  // If we already have a long baseline history, we only need to fetch from a few days before latestDate to bridge the gap
  let fetchStart = neededStart;
  if (!forceRefresh && hasHistoryBaseline && latestDate) {
    const fetchStartDateObj = new Date(`${latestDate}T00:00:00Z`);
    fetchStartDateObj.setUTCDate(fetchStartDateObj.getUTCDate() - 5);
    fetchStart = fetchStartDateObj.toISOString().slice(0, 10);
  }

  console.log(`[Historical Pricing] Auto-fetching historical prices for ${symbol} (${category}) from ${fetchStart} (forceRefresh=${forceRefresh}, latestCached=${latestDate || 'none'}, lastTradingDay=${lastTradingDay})...`);
  const fresh = await fetchHistoricalPricesForSymbol(symbol, category, fetchStart);

  if (Object.keys(fresh).length > 0) {
    const targetKey = cleanSym;
    const prevSeries = historicalPricesCache[targetKey] || {};
    const combinedPreview = { ...prevSeries, ...fresh };
    const blocked = detectHalfAdjustedDates(fresh, prevSeries);
    const safeFresh = {};
    for (const [d, p] of Object.entries(fresh)) {
      if (blocked.has(d) && prevSeries[d] !== undefined) continue;
      if (blocked.has(d) && prevSeries[d] === undefined) continue;
      safeFresh[d] = p;
    }
    if (blocked.size > 0) {
      console.warn(`[Historical Pricing] Skipped ${blocked.size} half-adjusted upstream date(s) for ${symbol}: ${[...blocked].slice(0, 5).join(', ')}`);
    }
    historicalPricesCache[targetKey] = { ...prevSeries, ...safeFresh };
    if (Object.keys(historicalPricesCache[targetKey]).length === 0) {
      historicalPricesCache[targetKey] = combinedPreview;
    }
    if (symbol !== targetKey) {
      historicalPricesCache[symbol] = historicalPricesCache[targetKey];
    }
    if (cleanCanonical && cleanCanonical !== targetKey) {
      historicalPricesCache[cleanCanonical] = { ...(historicalPricesCache[cleanCanonical] || {}), ...safeFresh };
    }
    const freshDates = Object.keys(safeFresh).sort();
    if (freshDates.length > 0) {
      console.log(`[Historical Pricing] Auto-populated ${freshDates.length} historical quotes for ${symbol}. Latest: ${freshDates[freshDates.length - 1]}`);
      // Save to disk atomically
      await saveHistoricalPricesToFile();
    }
    return historicalPricesCache[targetKey];
  }

  return existing;
}

/**
 * Get historical price for symbol on a date
 */
export function getHistoricalPrice(symbol, dateStr) {
  if (!symbol || !dateStr) return null;
  const cleanSym = symbol.replace(/\.(NS|BO)$/i, '');
  const canonicalTicker = resolveCanonicalTicker(symbol);
  const cleanCanonical = getCleanSymbol(canonicalTicker);
  const hist = historicalPricesCache[symbol] || 
               historicalPricesCache[cleanSym] || 
               historicalPricesCache[`${cleanSym}.NS`] || 
               historicalPricesCache[`${cleanSym}.BO`] ||
               (cleanCanonical && historicalPricesCache[cleanCanonical]) ||
               {};
  return hist[dateStr] ?? null;
}

/**
 * Helper to format date string to DD-MM-YYYY
 */
export function formatDateDDMMYYYY(dateStr) {
  if (!dateStr) return '—';
  const str = String(dateStr).trim();
  if (/^\d{2}-\d{2}-\d{4}$/.test(str)) return str;

  try {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${day}-${month}-${year}`;
    }
  } catch (e) {
    console.warn('[HistoricalPriceStore] Date parsing error for', dateStr, e.message);
  }

  const parts = str.split(/[-T /]/);
  if (parts.length >= 3) {
    if (parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
    }
  }
  return str;
}

// Start loading asynchronously on module load
loadHistoricalPricesAsync();
