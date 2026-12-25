import fs from 'fs';
import axios from 'axios';
import AdmZip from 'adm-zip';
import { db, updateCacheRow, getCacheEntry } from '../db.js';
import { supabase } from '../supabaseClient.js';
import { storeRate, getPersistedRate, getPersistedRateInfo, getHistoricalFxRate, getHistoricalFxRatesMap, scheduleRetry, registerFetchFunction, recordDailyFxRate } from './fxRateStore.js';
import { getHistoricalPricesMap } from './historicalPriceStore.js';
import { resolveCanonicalTicker, getCleanSymbol } from './stockIntelligence/symbolAliasService.js';
import { invalidateAllPortfolioCaches } from './cacheCoordinator.js';

export const liveQuoteCache = new Map();

/**
 * Canonical helper to resolve a holding's current price with NSE/BSE MAX comparison for Indian stocks.
 * Zero-divergence calculation across all endpoints, modals, and summary engines.
 */
export function resolveHoldingPrice(h, liveQuote = null) {
  if (!h) return 0;
  // Balance-based holdings (Bank, EPF, Debt) are invariant to market quotes; their value is strictly the ledger balance in holding.current_price
  if (h.category_id === 'bank' || h.category_id === 'epf' || h.category_id === 'loans' || h.category_id === 'credit_cards') {
    return Number(h.current_price) || 0;
  }
  const quote = liveQuote || liveQuoteCache.get(h.symbol);
  let price = (quote && quote.price > 0) ? Number(quote.price) : (Number(h.current_price) || 0);

  if (h.category_id === 'in_stocks') {
    const nse = (quote && quote.nse_price > 0) ? Number(quote.nse_price) : (Number(h.nse_price) || 0);
    const bse = (quote && quote.bse_price > 0) ? Number(quote.bse_price) : (Number(h.bse_price) || 0);
    const maxEx = Math.max(nse, bse);
    // When either exchange has a quote, the canonical price must come from
    // those exchange quotes. A stale persisted current_price must never win.
    if (maxEx > 0) price = maxEx;
  }
  return price;
}

/**
 * Single Canonical Source of Truth for building Live Price Map and Effective US FX Rate.
 * Enforces Weekend & Non-Trading Session Invariance (Rules 2, 5, and 27) with 100% mathematical
 * parity across Dashboard (/api/summary), Calendar (/api/daily-pnl), Category pages, and verification tests.
 */
export function buildCanonicalLivePriceMap({
  holdings = [],
  transactions = [],
  liabilities = [],
  todayStr = null,
  fxRate = null,
  historicalPricesCache = null,
  pastEodLogs = []
} = {}) {
  const currentTodayStr = todayStr || getTodayIST();
  const usStocksStatus = getAssetSessionStatus('us_stocks', currentTodayStr);
  const inStocksStatus = getAssetSessionStatus('in_stocks', currentTodayStr);
  const mfStatus = getAssetSessionStatus('mutual_funds', currentTodayStr);
  const npsStatus = getAssetSessionStatus('nps', currentTodayStr);

  const holdingById = new Map((holdings || []).map(h => [String(h.id), h]));
  const todayUsTxs = (transactions || []).filter(t => t.currency === 'USD' && t.date === currentTodayStr);
  const todayTxs = (transactions || []).filter(t => t.date === currentTodayStr);

  const hasCategoryTransactionToday = (categoryId) => todayTxs.some(t => {
    const holding = holdingById.get(String(t.holding_id));
    if (holding?.category_id === categoryId) return true;
    const liability = (liabilities || []).find(l => String(l.id) === String(t.liability_id));
    return liability?.category_id === categoryId;
  });

  const isInStocksInvariant = !hasCategoryTransactionToday('in_stocks') &&
    ['NON_TRADING_DAY', 'PRE_MARKET'].includes(inStocksStatus.status);
  const isUsStocksInvariant = !hasCategoryTransactionToday('us_stocks') &&
    ['NON_TRADING_DAY', 'PRE_MARKET'].includes(usStocksStatus.status);
  const isMfInvariant = !hasCategoryTransactionToday('mutual_funds') &&
    ['NON_TRADING_DAY', 'PRE_MARKET'].includes(mfStatus.status);
  const isNpsInvariant = !hasCategoryTransactionToday('nps') &&
    ['NON_TRADING_DAY', 'PRE_MARKET'].includes(npsStatus.status);

  const histCache = historicalPricesCache || getHistoricalPricesMap();
  let effectiveUsFx = fxRate || (getPersistedRate('USD_INR') || 1.0);
  if (isUsStocksInvariant) {
    const refUsDate = usStocksStatus?.status === 'PRE_MARKET'
      ? new Date(Date.parse(`${currentTodayStr}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
      : currentTodayStr;
    const settledUsFx = getHistoricalFxRate(getLastTradingDay(refUsDate, 'US'));
    if (settledUsFx && settledUsFx > 0) {
      effectiveUsFx = settledUsFx;
    }
  }

  const livePriceMap = {};
  holdings.forEach(h => {
    const liveQuote = liveQuoteCache.get(h.symbol);
    let price = resolveHoldingPrice(h, liveQuote);
    const isHoldingInvariant = (isInStocksInvariant && h.category_id === 'in_stocks') ||
      (isUsStocksInvariant && h.category_id === 'us_stocks') ||
      (isMfInvariant && h.category_id === 'mutual_funds') ||
      (isNpsInvariant && h.category_id === 'nps');
    if (isHoldingInvariant) {
      const cleanSymbol = (h.symbol || '').replace(/\.(NS|BO)$/i, '');
      const priceHistory = histCache[h.symbol] || histCache[cleanSymbol] ||
        histCache[`${cleanSymbol}.NS`] || {};
      const previousDates = Object.keys(priceHistory).filter(date => date < currentTodayStr && Number(priceHistory[date]) > 0).sort();
      const assetStatus = h.category_id === 'us_stocks' ? usStocksStatus
        : h.category_id === 'mutual_funds' ? mfStatus
        : h.category_id === 'nps' ? npsStatus
        : inStocksStatus;
      const refDate = assetStatus?.status === 'PRE_MARKET'
        ? new Date(Date.parse(`${currentTodayStr}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
        : currentTodayStr;
      const lastTradingDay = getLastTradingDay(refDate, h.category_id === 'us_stocks' ? 'US' : 'NSE');
      if (previousDates.length > 0 && previousDates.at(-1) >= lastTradingDay) {
        price = Number(priceHistory[previousDates.at(-1)]);
      } else if (Number(h.current_price) > 0) {
        price = Number(h.current_price);
      } else if (previousDates.length > 0) {
        price = Number(priceHistory[previousDates.at(-1)]);
      } else {
        price = Number(h.current_price) || 0;
      }
    }
    livePriceMap[h.symbol] = price;
  });

  return { livePriceMap, effectiveUsFx, isInStocksInvariant, isMfInvariant, isNpsInvariant };
}

/**
 * Helper to delay execution for exponential backoff
 */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Fetches the live USD/INR FX rate with retry, exponential backoff, and self-healing persistence.
 * On success: persists the rate to disk so future failures use it.
 * On failure: returns the last persisted rate. Never returns a hardcoded number.
 * If no rate has ever been persisted (first-ever boot with no connectivity),
 * logs a critical warning and returns null -- callers must handle this gracefully.
 */
let inFlightFxPromise = null;

export async function fetchFxRate(options = {}) {
  const force = Boolean(options?.force);
  const todayIST = getTodayIST();
  const lastFxTradingDay = getLastTradingDay(todayIST, 'NYSE');
  const histMap = getHistoricalFxRatesMap();
  const hasLatestSettledFx = Boolean(histMap && histMap[lastFxTradingDay] > 0);
  const isHolidayOrWeekend = !isAnyMarketOpen() && !isTradingDay(todayIST, 'NYSE') && !isTradingDay(todayIST, 'NSE');

  // On non-trading days, return settled last-trading-day FX ONLY if we actually have it recorded.
  // Never freeze forever on an older date (e.g., Dec 17 when Dec 24 is already closed).
  if (!force && isHolidayOrWeekend && hasLatestSettledFx) {
    const settledWeekendFx = getHistoricalFxRate(lastFxTradingDay);
    if (settledWeekendFx && settledWeekendFx > 0) {
      liveQuoteCache.set('USDINR', { price: settledWeekendFx, updated: new Date().toISOString(), quoteDate: lastFxTradingDay });
      return settledWeekendFx;
    }
  }

  const cachedQuote = liveQuoteCache.get('USDINR');
  if (!force && cachedQuote && cachedQuote.price > 0 && cachedQuote.updated && hasLatestSettledFx) {
    const ageMs = Date.now() - new Date(cachedQuote.updated).getTime();
    // Cache for 15 minutes during active hours, 6 hours off-hours
    const ttlMs = isAnyMarketOpen() ? (15 * 60 * 1000) : (6 * 60 * 60 * 1000);
    if (ageMs < ttlMs) {
      return cachedQuote.price;
    }
  }

  // Check persisted rate using its REAL updatedAt timestamp (never overwrite updatedAt with "now"!)
  const persistedInfo = getPersistedRateInfo('USD_INR');
  const persisted = persistedInfo?.rate || null;
  const persistedDate = persistedInfo?.updatedAt ? String(persistedInfo.updatedAt).slice(0, 10) : null;
  const ttlMs = isAnyMarketOpen() ? (15 * 60 * 1000) : (6 * 60 * 60 * 1000);
  const isPersistedFresh = Boolean(
    !force &&
    persisted && persisted > 0 &&
    persistedInfo.ageMs < ttlMs &&
    hasLatestSettledFx &&
    persistedDate && persistedDate >= lastFxTradingDay
  );
  if (isPersistedFresh) {
    liveQuoteCache.set('USDINR', { price: persisted, updated: persistedInfo.updatedAt, quoteDate: persistedDate });
    return persisted;
  }

  if (inFlightFxPromise) {
    return inFlightFxPromise;
  }

  inFlightFxPromise = (async () => {
    try {
      const todayStr = getTodayIST();
      const targetRecordDate = isTradingDay(todayStr, 'NYSE') ? todayStr : getLastTradingDay(todayStr, 'NYSE');
      // Attempt 1: Yahoo Finance (primary) with retry & exponential backoff
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const quote = await fetchStockQuote('INR=X');
          if (quote && quote.price > 0) {
            liveQuoteCache.set('USDINR', quote);
            storeRate('USD_INR', quote.price, 'yahoo-finance');
            if (isTradingDay(todayStr, 'NYSE')) {
              recordDailyFxRate(todayStr, quote.price);
            } else if (!hasLatestSettledFx) {
              recordDailyFxRate(targetRecordDate, quote.price);
            }
            return quote.price;
          }
        } catch (err) {
          console.warn(`[FX Rate] Yahoo Finance USD/INR attempt ${attempt} failed:`, err.message);
        }
        if (attempt < 2) await sleep(attempt * 300);
      }

      // Attempt 2: Open Exchange Rates API (secondary) with retry & exponential backoff
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await axios.get('https://open.er-api.com/v6/latest/USD', { timeout: 4000 });
          if (res.data && res.data.rates && res.data.rates.INR) {
            const rate = Number(res.data.rates.INR);
            liveQuoteCache.set('USDINR', { price: rate, updated: new Date().toISOString(), quoteDate: targetRecordDate });
            storeRate('USD_INR', rate, 'open-exchange-rates');
            if (isTradingDay(todayStr, 'NYSE')) {
              recordDailyFxRate(todayStr, rate);
            } else if (!hasLatestSettledFx) {
              recordDailyFxRate(targetRecordDate, rate);
            }
            return rate;
          }
        } catch (err) {
          console.warn(`[FX Rate] Open Exchange Rates API attempt ${attempt} failed:`, err.message);
        }
        if (attempt < 2) await sleep(attempt * 500);
      }

      // Fallback: Last known good persisted rate (no hardcoded values)
      if (persisted) {
        console.warn(`[FX Rate] All live sources failed. Using last persisted rate: ${persisted}`);
        scheduleRetry('USD_INR');
        return persisted;
      }

      // Critical: No rate has ever been persisted (first boot with no internet)
      console.error('[FX Rate] CRITICAL: No live FX rate available and no persisted rate found. USD valuations will be unavailable.');
      scheduleRetry('USD_INR');
      return null;
    } finally {
      inFlightFxPromise = null;
    }
  })();

  // If forced or missing settled FX date, wait for the real live fetch instead of returning stale Dec-17 data
  if (!force && hasLatestSettledFx && cachedQuote && cachedQuote.price > 0) {
    return cachedQuote.price;
  }

  return inFlightFxPromise;
}

// Register the fetch function for background retry
registerFetchFunction('USD_INR', fetchFxRate);

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatCleanQuoteDate(dateStr, timeZone) {
  if (!dateStr) return null;
  if (typeof dateStr === 'number') {
    const ms = dateStr < 1e11 ? dateStr * 1000 : dateStr;
    const d = new Date(ms);
    if (timeZone) {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone,
          day: '2-digit',
          month: 'short',
          year: 'numeric'
        }).formatToParts(d);
        const day = parts.find(p => p.type === 'day')?.value || String(d.getDate()).padStart(2, '0');
        const monthRaw = parts.find(p => p.type === 'month')?.value || MONTH_NAMES[d.getMonth()];
        const month = monthRaw.slice(0, 3);
        const year = parts.find(p => p.type === 'year')?.value || d.getFullYear();
        return `${day} ${month} ${year}`;
      } catch (e) {
        // Fallback to UTC if timezone invalid
      }
    }
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = MONTH_NAMES[d.getUTCMonth()];
    const year = d.getUTCFullYear();
    return `${day} ${month} ${year}`;
  }
  if (typeof dateStr === 'string') {
    const cleanStr = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr.trim();
    const parts = cleanStr.split(/[-/ ]/);
    if (parts.length === 3) {
      let day, month, year;
      if (parts[0].length === 4) {
        year = parts[0];
        month = parts[1];
        day = parts[2];
      } else {
        day = parts[0];
        month = parts[1];
        year = parts[2];
      }
      const mNum = parseInt(month, 10);
      if (!isNaN(mNum) && mNum >= 1 && mNum <= 12) {
        return `${String(day).padStart(2, '0')} ${MONTH_NAMES[mNum - 1]} ${year}`;
      }
    }
    const parsed = new Date(dateStr);
    if (!isNaN(parsed.getTime())) {
      const day = String(parsed.getDate()).padStart(2, '0');
      const month = MONTH_NAMES[parsed.getMonth()];
      const year = parsed.getFullYear();
      return `${day} ${month} ${year}`;
    }
  }
  return dateStr;
}

/**
 * Normalizes any quoteDate string ('04 Dec 2026', '04-12-2026', '2026-12-04')
 * to ISO 'YYYY-MM-DD' for exact chronological date comparison.
 */
export function parseQuoteDateToISO(dateStr) {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{2}-\d{2}-\d{4}$/.test(s)) {
    const [d, m, y] = s.split('-');
    return `${y}-${m}-${d}`;
  }
  const ddMmmYyyy = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (ddMmmYyyy) {
    const mIdx = MONTH_NAMES.findIndex(m => m.toLowerCase() === ddMmmYyyy[2].toLowerCase());
    if (mIdx >= 0) {
      return `${ddMmmYyyy[3]}-${String(mIdx + 1).padStart(2, '0')}-${ddMmmYyyy[1].padStart(2, '0')}`;
    }
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

// -------------------------------------------------------------
// Yahoo Finance Circuit Breaker & Resilient Fetching
// -------------------------------------------------------------
const yfCircuitBreaker = {
  state: 'CLOSED', // 'CLOSED' | 'OPEN' | 'HALF_OPEN'
  failureCount: 0,
  failureThreshold: 5,
  cooldownPeriodMs: 30000,
  nextAttemptTime: 0,
  recordSuccess() {
    if (this.state !== 'CLOSED') {
      console.log('[Yahoo Finance Circuit Breaker] Service recovered. Resetting circuit to CLOSED.');
    }
    this.failureCount = 0;
    this.state = 'CLOSED';
  },
  recordFailure() {
    this.failureCount++;
    if (this.failureCount >= this.failureThreshold && this.state !== 'OPEN') {
      this.state = 'OPEN';
      this.nextAttemptTime = Date.now() + this.cooldownPeriodMs;
      console.warn(`[Yahoo Finance Circuit Breaker] Circuit tripped to OPEN (${this.failureCount} consecutive failures). Backing off for ${this.cooldownPeriodMs / 1000}s.`);
    }
  },
  canAttempt() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() >= this.nextAttemptTime) {
        this.state = 'HALF_OPEN';
        console.log('[Yahoo Finance Circuit Breaker] Cooldown elapsed. Entering HALF_OPEN state to probe service.');
        return true;
      }
      return false;
    }
    // HALF_OPEN allows single probe
    return true;
  }
};

export async function fetchStockQuote(symbol) {
  if (!symbol) return null;

  // Resolve alias if symbol has a known canonical ticker
  const clean = getCleanSymbol(symbol);
  const canonical = resolveCanonicalTicker(clean);
  let effectiveSymbol = symbol;
  if (canonical && canonical !== clean) {
    if (symbol.endsWith('.NS') && canonical.endsWith('.NS')) effectiveSymbol = canonical;
    else if (symbol.endsWith('.BO') && canonical.endsWith('.BO')) effectiveSymbol = canonical;
    else if (!symbol.includes('.')) effectiveSymbol = canonical;
  }

  // If circuit breaker is OPEN, serve from cache if available or bail early
  if (!yfCircuitBreaker.canAttempt()) {
    const cached = liveQuoteCache.get(symbol) || liveQuoteCache.get(effectiveSymbol);
    if (cached) return cached;
    return null;
  }

  const maxRetries = 2;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${effectiveSymbol}?interval=1d&range=1d`;
      const res = await axios.get(url, {
        timeout: 5000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      });
      const result = res.data?.chart?.result?.[0];
      if (result && result.meta && result.meta.regularMarketPrice) {
        const price = Number(result.meta.regularMarketPrice) || 0;
        const prevClose = Number(result.meta.previousClose || result.meta.chartPreviousClose || price);
        const dayChange = price - prevClose;
        const dayChangePct = prevClose > 0 ? Number(((dayChange / prevClose) * 100).toFixed(2)) : 0;
        const quoteObj = result.indicators?.quote?.[0] || {};
        const openPrice = Number(quoteObj.open?.[0] || result.meta.regularMarketPrice);
        const dayHigh = Number(result.meta.regularMarketDayHigh || quoteObj.high?.[0] || price);
        const dayLow = Number(result.meta.regularMarketDayLow || quoteObj.low?.[0] || price);
        const closePrice = Number(quoteObj.close?.[0] || price);
        const fiftyTwoWeekHigh = Number(result.meta.fiftyTwoWeekHigh || dayHigh * 1.15);
        const fiftyTwoWeekLow = Number(result.meta.fiftyTwoWeekLow || dayLow * 0.85);

        const quoteTime = result.meta.regularMarketTime || Math.floor(Date.now() / 1000);
        // Derive exchange timezone so US stocks reflect US trading date and Indian stocks reflect Indian date
        const exchangeTz = result.meta.exchangeTimezoneName || (effectiveSymbol.endsWith('.NS') || effectiveSymbol.endsWith('.BO') ? 'Asia/Kolkata' : 'America/New_York');
        const quoteDate = formatCleanQuoteDate(quoteTime, exchangeTz);

        const quote = {
          price,
          adjustedClose: (result.indicators?.quote?.[0]?.adjclose?.[0]) || price,
          previousClose: prevClose,
          dayChange: Number(dayChange.toFixed(2)),
          dayChangePct,
          open: Number(openPrice.toFixed(2)),
          high: Number(dayHigh.toFixed(2)),
          low: Number(dayLow.toFixed(2)),
          close: Number(closePrice.toFixed(2)),
          fiftyTwoWeekHigh: Number(fiftyTwoWeekHigh.toFixed(2)),
          fiftyTwoWeekLow: Number(fiftyTwoWeekLow.toFixed(2)),
          currency: result.meta.currency || 'INR',
          quoteDate,
          exchangeTimezone: exchangeTz,
          updated: new Date().toISOString()
        };

        yfCircuitBreaker.recordSuccess();
        return quote;
      }
    } catch (err) {
      const isNotFound = err.response?.status === 404;
      if (isNotFound) {
        // If an Indian .NS ticker wasn't found, probe SME (-SM.NS)
        if (effectiveSymbol.endsWith('.NS') && !effectiveSymbol.includes('-SM') && !effectiveSymbol.includes('-RR')) {
          try {
            const smeSym = `${clean}-SM.NS`;
            const smeRes = await axios.get(`https://query1.finance.yahoo.com/v8/finance/chart/${smeSym}?interval=1d&range=1d`, {
              timeout: 5000,
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
            });
            const smeResult = smeRes.data?.chart?.result?.[0];
            if (smeResult && smeResult.meta && smeResult.meta.regularMarketPrice) {
              const price = Number(smeResult.meta.regularMarketPrice) || 0;
              const prevClose = Number(smeResult.meta.previousClose || smeResult.meta.chartPreviousClose || price);
              const dayChange = price - prevClose;
              const dayChangePct = prevClose > 0 ? Number(((dayChange / prevClose) * 100).toFixed(2)) : 0;
              const quoteObj = smeResult.indicators?.quote?.[0] || {};
              const openPrice = Number(quoteObj.open?.[0] || price);
              const dayHigh = Number(smeResult.meta.regularMarketDayHigh || quoteObj.high?.[0] || price);
              const dayLow = Number(smeResult.meta.regularMarketDayLow || quoteObj.low?.[0] || price);
              const closePrice = Number(quoteObj.close?.[0] || price);
              const fiftyTwoWeekHigh = Number(smeResult.meta.fiftyTwoWeekHigh || dayHigh * 1.15);
              const fiftyTwoWeekLow = Number(smeResult.meta.fiftyTwoWeekLow || dayLow * 0.85);
              const quoteTime = smeResult.meta.regularMarketTime || Math.floor(Date.now() / 1000);
              const quoteDate = formatCleanQuoteDate(quoteTime, 'Asia/Kolkata');

              const smeQuote = {
                price,
                adjustedClose: (smeResult.indicators?.quote?.[0]?.adjclose?.[0]) || price,
                previousClose: prevClose,
                dayChange: Number(dayChange.toFixed(2)),
                dayChangePct,
                open: Number(openPrice.toFixed(2)),
                high: Number(dayHigh.toFixed(2)),
                low: Number(dayLow.toFixed(2)),
                close: Number(closePrice.toFixed(2)),
                fiftyTwoWeekHigh: Number(fiftyTwoWeekHigh.toFixed(2)),
                fiftyTwoWeekLow: Number(fiftyTwoWeekLow.toFixed(2)),
                currency: 'INR',
                quoteDate,
                exchangeTimezone: 'Asia/Kolkata',
                updated: new Date().toISOString()
              };
              yfCircuitBreaker.recordSuccess();
              return smeQuote;
            }
          } catch (eSme) {
            // SME probe did not match
          }
        }
        return liveQuoteCache.get(symbol) || liveQuoteCache.get(effectiveSymbol) || null;
      }
      if (attempt === maxRetries) {
        yfCircuitBreaker.recordFailure();
        console.warn(`[Yahoo Finance] Quote error for ${symbol} (attempt ${attempt}/${maxRetries}):`, err.message);
      } else {
        await sleep(250 * attempt);
      }
    }
  }

  // Fallback to cache if available
  return liveQuoteCache.get(symbol) || null;
}

// In-memory cache for official AMFI NAV batch: { navMap, cachedAt }
let amfiNavBatchCache = null;
let amfiBatchPromise = null;
const AMFI_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// In-memory cache for mfapi.in historical stats/records: schemeCode -> { records, cachedAt }
const mfApiStatsCache = new Map();
const MF_API_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export async function fetchAmfiNavBatch() {
  if (amfiNavBatchCache && (Date.now() - amfiNavBatchCache.cachedAt < AMFI_CACHE_TTL_MS)) {
    return amfiNavBatchCache.navMap;
  }
  if (amfiBatchPromise) return amfiBatchPromise;

  amfiBatchPromise = (async () => {
    try {
      const res = await axios.get('https://www.amfiindia.com/spages/NAVAll.txt', { timeout: 10000 });
      const lines = res.data.split('\n');
      const navMap = new Map();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('Scheme Code')) continue;
        const parts = trimmed.split(';');
        if (parts.length >= 5 && /^\d+$/.test(parts[0].trim())) {
          const code = parts[0].trim();
          const dateStr = parts[parts.length - 1].trim();
          let nav = null;
          for (let i = parts.length - 2; i >= 1; i--) {
            const val = parseFloat(parts[i].trim());
            if (!isNaN(val) && val > 0) {
              nav = val;
              break;
            }
          }
          if (nav !== null) {
            navMap.set(code, {
              code,
              name: parts[3]?.trim() || '',
              nav,
              date: dateStr
            });
          }
        }
      }
      amfiNavBatchCache = { navMap, cachedAt: Date.now() };
      return navMap;
    } catch (err) {
      console.warn('[AMFI Batch] Fetch warning:', err.message);
      return amfiNavBatchCache?.navMap || null;
    } finally {
      amfiBatchPromise = null;
    }
  })();

  return amfiBatchPromise;
}

export async function fetchMutualFundNav(schemeCode, targetDate = null) {
  try {
    // First check real-time official AMFI NAVAll batch
    let amfiItem = null;
    try {
      const amfiMap = await fetchAmfiNavBatch();
      if (amfiMap && amfiMap.has(schemeCode)) {
        amfiItem = amfiMap.get(schemeCode);
      }
    } catch (e) {
      console.warn(`[AMFI Batch Error for ${schemeCode}]:`, e.message);
    }

    let mfApiRecords = null;
    if (!targetDate && mfApiStatsCache.has(schemeCode)) {
      const cached = mfApiStatsCache.get(schemeCode);
      if (Date.now() - cached.cachedAt < MF_API_CACHE_TTL_MS) {
        mfApiRecords = cached.records;
      }
    }

    if (!mfApiRecords) {
      try {
        const res = await axios.get(`https://api.mfapi.in/mf/${schemeCode}`, { timeout: 5000 });
        if (res.data && res.data.data && res.data.data.length > 0) {
          if (!targetDate) {
            mfApiStatsCache.set(schemeCode, { records: res.data.data, cachedAt: Date.now() });
          }
          mfApiRecords = targetDate
            ? res.data.data.filter(record => {
                const [day, month, year] = String(record.date || '').split('-');
                return `${year}-${month}-${day}` <= targetDate;
              })
            : res.data.data;
        }
      } catch (e) {
        // mfapi fallback warning
      }
    }

    // Normalize AMFI date (e.g., '15-Oct-2026') to ISO format ('2026-10-15') for date comparison
    let amfiIsoDate = null;
    if (amfiItem && amfiItem.date) {
      const parts = amfiItem.date.split('-');
      if (parts.length === 3) {
        const mIdx = MONTH_NAMES.indexOf(parts[1]);
        const mStr = mIdx >= 0 ? String(mIdx + 1).padStart(2, '0') : parts[1];
        amfiIsoDate = `${parts[2]}-${mStr}-${parts[0].padStart(2, '0')}`;
      } else {
        amfiIsoDate = amfiItem.date;
      }
    }

    if (amfiItem && (!targetDate || amfiIsoDate === targetDate)) {
      const nav = Number(amfiItem.nav);
      let prevNav = nav;
      let fiftyTwoWeekHigh = nav;
      let fiftyTwoWeekLow = nav;

      if (mfApiRecords && mfApiRecords.length > 0) {
        const latestMfApi = mfApiRecords[0];
        const latestMfApiNav = parseFloat(latestMfApi.nav);
        if (Math.abs(latestMfApiNav - nav) > 0.0001) {
          prevNav = latestMfApiNav;
        } else if (mfApiRecords.length > 1) {
          prevNav = parseFloat(mfApiRecords[1].nav);
        }
        const yearRecords = mfApiRecords.slice(0, 252).map(r => parseFloat(r.nav)).filter(n => !isNaN(n));
        if (yearRecords.length > 0) {
          fiftyTwoWeekHigh = Math.max(...yearRecords, nav);
          fiftyTwoWeekLow = Math.min(...yearRecords, nav);
        }
      }

      const dayChange = Number((nav - prevNav).toFixed(4));
      const dayChangePct = prevNav > 0 ? Number(((dayChange / prevNav) * 100).toFixed(2)) : 0;
      const quoteDate = formatCleanQuoteDate(amfiItem.date);

      return {
        nav,
        date: amfiItem.date,
        quoteDate,
        previousNav: prevNav,
        previousClose: prevNav,
        dayChange,
        dayChangePct,
        open: prevNav,
        high: nav,
        low: prevNav,
        close: nav,
        fiftyTwoWeekHigh: Number(fiftyTwoWeekHigh.toFixed(4)),
        fiftyTwoWeekLow: Number(fiftyTwoWeekLow.toFixed(4))
      };
    }

    if (mfApiRecords && mfApiRecords.length > 0) {
      const latest = mfApiRecords[0];
      const prev = mfApiRecords[1] || latest;
      const nav = parseFloat(latest.nav);
      const prevNav = parseFloat(prev.nav);
      const dayChange = nav - prevNav;
      const dayChangePct = prevNav > 0 ? Number(((dayChange / prevNav) * 100).toFixed(2)) : 0;

      const yearRecords = mfApiRecords.slice(0, 252).map(r => parseFloat(r.nav)).filter(n => !isNaN(n));
      const fiftyTwoWeekHigh = yearRecords.length > 0 ? Math.max(...yearRecords) : nav;
      const fiftyTwoWeekLow = yearRecords.length > 0 ? Math.min(...yearRecords) : nav;
      const quoteDate = formatCleanQuoteDate(latest.date);

      return {
        nav,
        date: latest.date,
        quoteDate,
        previousNav: prevNav,
        previousClose: prevNav,
        dayChange: Number(dayChange.toFixed(4)),
        dayChangePct,
        open: prevNav,
        high: nav,
        low: prevNav,
        close: nav,
        fiftyTwoWeekHigh: Number(fiftyTwoWeekHigh.toFixed(4)),
        fiftyTwoWeekLow: Number(fiftyTwoWeekLow.toFixed(4))
      };
    }
  } catch (err) {
    console.warn(`[AMFI NAV] Fetch error for ${schemeCode}:`, err.message);
  }
  return null;
}

// ---------------------------------------------------------------------------
// NPS NAV Pipeline — Robust Protean CRA scraper with dynamic multi-asset
// holiday calendar awareness, already-synced detection, and npsnav.in fallback.
// ---------------------------------------------------------------------------

import { 
  isTradingDay, 
  getLastTradingDay, 
  getNextTradingDay, 
  getTodayIST, 
  getYesterdayIST,
  getHolidaysForYear,
  isIndianMarketOpen,
  isUsMarketOpen,
  isAnyMarketOpen,
  getAssetSessionStatus
} from './marketCalendar.js';

export { 
  isTradingDay, 
  getLastTradingDay, 
  getNextTradingDay, 
  getTodayIST, 
  getYesterdayIST,
  getHolidaysForYear,
  isIndianMarketOpen,
  isUsMarketOpen,
  isAnyMarketOpen,
  getAssetSessionStatus
};

// In-memory cache for the Protean NAV batch: { navMap, navDate, cachedAt }
let proteanBatchCache = null;
let proteanBatchPromise = null;
const PROTEAN_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

// In-memory cache tracking whether NPS NAVs for a given date are already synced to Supabase
const npsSyncStatusCache = new Map();

/**
 * Checks whether today's NAVs are already persisted in Supabase nps_daily_navs
 * for all provided scheme codes. Returns true if every scheme has a row for today.
 */
async function areTodayNavsAlreadySynced(schemeCodes, targetDate) {
  if (!schemeCodes || schemeCodes.length === 0) return false;
  if (!targetDate) return false;

  // In-memory check: if already confirmed synced for this targetDate, return true immediately with 0 egress
  if (npsSyncStatusCache.get(targetDate) === true) {
    return true;
  }

  // Non-trading day guard: On weekends/holidays, NAV does not change from last trading day
  if (!isTradingDay(targetDate, 'NSE')) {
    const lastValidTradingDay = getLastTradingDay(targetDate, 'NSE');
    if (npsSyncStatusCache.get(lastValidTradingDay) === true) {
      npsSyncStatusCache.set(targetDate, true);
      return true;
    }
  }

  try {
    const { data, error } = await supabase
      .from('nps_daily_navs')
      .select('scheme_code')
      .in('scheme_code', schemeCodes)
      .eq('nav_date', targetDate);
    if (error || !data) return false;
    const isSynced = data.length >= schemeCodes.length;
    if (isSynced) {
      npsSyncStatusCache.set(targetDate, true);
    }
    return isSynced;
  } catch (e) {
    return false;
  }
}

/**
 * Scrapes the latest Protean CRA NAV ZIP.
 * - Reads the embedded NAV date from the ZIP content (not the filename).
 * - Only upserts to Supabase if the NAV date matches the expected trading day.
 * - Returns { navMap, navDate } or null on failure.
 */
export async function fetchProteanNpsNavBatch() {
  const lastTradingDay = getLastTradingDay(getTodayIST(), 'NSE');
  // Serve from in-memory cache if fresh within TTL
  if (
    proteanBatchCache &&
    (Date.now() - proteanBatchCache.cachedAt < PROTEAN_CACHE_TTL_MS)
  ) {
    return proteanBatchCache.navMap;
  }
  if (proteanBatchPromise) return proteanBatchPromise;

  proteanBatchPromise = (async () => {
    try {
    const pageRes = await axios.get('https://www.npscra.proteantech.in/nav-search.php', {
      timeout: 10000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });
    const html = pageRes.data;

    // Find all NAV_File_DDMMYYYY.zip links and sort by embedded date descending
    const zipMatches = [...html.matchAll(/(?:href=["'])?([^"'\s<>]+\/NAV_File_(\d{2})(\d{2})(\d{4})\.zip)/gi)];
    if (!zipMatches || zipMatches.length === 0) {
      console.warn('[Protean Scraper] No ZIP links found on nav-search.php');
      return null;
    }

    zipMatches.sort((a, b) => {
      const dateA = `${a[4]}${a[3]}${a[2]}`;
      const dateB = `${b[4]}${b[3]}${b[2]}`;
      return dateB.localeCompare(dateA);
    });

    let zipUrl = zipMatches[0][1];
    if (!zipUrl.startsWith('http')) {
      zipUrl = `https://www.npscra.proteantech.in/${zipUrl.replace(/^\//, '')}`;
    }

    const zipRes = await axios.get(zipUrl, {
      timeout: 20000,
      responseType: 'arraybuffer',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });

    const zip = new AdmZip(Buffer.from(zipRes.data));
    const entries = zip.getEntries();
    const outEntry = entries.find(e => e.entryName.endsWith('.out'));
    if (!outEntry) {
      console.warn('[Protean Scraper] No .out file found inside ZIP');
      return null;
    }

    const csvContent = outEntry.getData().toString('utf8');
    const lines = csvContent.split(/\r?\n/).filter(l => l.trim());

    const navMap = new Map();
    const dbRows = [];
    let zipNavDate = null; // The actual NAV date embedded in the CSV data

    for (const line of lines) {
      const parts = line.split(',');
      if (parts.length >= 6) {
        const rawDate = parts[0].trim();
        const schemeCode = parts[3].trim();
        const schemeName = parts[4].trim();
        const nav = parseFloat(parts[5].trim());

        let isoDate = rawDate;
        const dParts = rawDate.split('/');
        if (dParts.length === 3) {
          isoDate = `${dParts[2]}-${dParts[0].padStart(2, '0')}-${dParts[1].padStart(2, '0')}`;
        }

        // Capture the NAV date from the first valid row
        if (!zipNavDate && isoDate && isoDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
          zipNavDate = isoDate;
        }

        if (schemeCode && !isNaN(nav) && nav > 0) {
          navMap.set(schemeCode, {
            nav,
            date: isoDate,
            name: schemeName,
            quoteDate: formatCleanQuoteDate(isoDate)
          });
          dbRows.push({
            scheme_code: schemeCode,
            scheme_name: schemeName,
            nav: nav,
            nav_date: isoDate
          });
        }
      }
    }

    // EGRESS GUARD: Only persist NAV rows for schemes actively tracked in user holdings.
    // Prevents inserting hundreds of untracked schemes across all of India and avoids thousands of POST calls.
    let rowsToPersist = dbRows;
    try {
      const cachedHoldings = getCacheEntry('holdings') || [];
      const heldSymbols = new Set(cachedHoldings.filter(h => h.category_id === 'nps' && h.symbol).map(h => h.symbol));
      if (heldSymbols.size > 0) {
        rowsToPersist = dbRows.filter(r => heldSymbols.has(r.scheme_code));
      } else {
        rowsToPersist = dbRows.filter(r => r.scheme_code.startsWith('SM00') || r.scheme_code.startsWith('SM01') || r.scheme_code.startsWith('SM008') || r.scheme_code.startsWith('SM003'));
      }
    } catch (e) {
      rowsToPersist = dbRows.slice(0, 20);
    }

    if (rowsToPersist.length > 0) {
      try {
        const { error } = await supabase
          .from('nps_daily_navs')
          .upsert(rowsToPersist, { onConflict: 'scheme_code,nav_date' });
        if (error) throw error;
        console.log(`[Protean Scraper] Persisted ${rowsToPersist.length} held NAV rows for ${zipNavDate} to Supabase.`);
      } catch (e) {
        console.warn('[NPS DB Upsert Warning]:', e.message);
      }
    }

    if (zipNavDate && zipNavDate !== lastTradingDay) {
      console.log(
        `[Protean Scraper] Latest ZIP NAV date is ${zipNavDate} (expected today/latest session: ${lastTradingDay}). ` +
        'Protean has not published today yet; cached for live quote use.'
      );
    }

    proteanBatchCache = { navMap, navDate: zipNavDate || lastTradingDay, cachedAt: Date.now() };
    return navMap;
  } catch (err) {
    console.warn('[Protean Scraper Warning]:', err.message);
    return null;
  } finally {
    proteanBatchPromise = null;
  }
  })();

  return proteanBatchPromise;
}

/**
 * Returns true if the last in-memory Protean batch is stale (not today's trading date).
 */
export function isProteanNavStale() {
  if (!proteanBatchCache) return true;
  return proteanBatchCache.navDate !== getLastTradingDay();
}

/**
 * Clears all in-memory NPS NAV caches (Protean batch, sync status, and historical).
 * Must be called before EOD rebuilds to force fresh data fetches and prevent stale T+1 data.
 */
export function clearProteanCache() {
  proteanBatchCache = null;
  npsSyncStatusCache.clear();
  npsHistoricalCache.clear();
}

/**
 * Scrapes latest Protean CRA NAVs and saves all schemes to Supabase nps_daily_navs
 */
export async function syncDailyNpsNavs() {
  const navMap = await fetchProteanNpsNavBatch();
  return navMap ? navMap.size : 0;
}

/**
 * Continuous Gap-Filling Engine for Mutual Funds and NPS Schemes.
 * Features:
 * - Trading-day awareness: skips weekends and NSE holidays.
 * - Already-synced detection: skips Supabase upsert if today's NAVs are all present.
 * - Date-verified Protean fetch: uses npsnav.in only when Protean ZIP is confirmed stale.
 */
export async function syncAllMissingNavs(options = {}) {
  const { persistToDb = false } = options;
  const results = { npsUpdated: 0, mfUpdated: 0, totalChecked: 0, skipped: false, skipReason: null };

  const today = getTodayIST();
  const lastTradingDay = getLastTradingDay(today, 'NSE');

  // 1. Fetch active MF & NPS holdings from cached db.select (0 egress)
  const allHoldings = await db.select('holdings');
  const holdings = allHoldings.filter(h => 
    (h.category_id === 'mutual_funds' || h.category_id === 'nps') && Number(h.quantity) > 0
  );

  if (!holdings || holdings.length === 0) return results;
  results.totalChecked = holdings.length;

  const npsHoldings = holdings.filter(h => h.category_id === 'nps' && h.symbol);
  const mfHoldings = holdings.filter(h => h.category_id === 'mutual_funds' && h.symbol);

  // 2. Sync NPS via Supabase authoritative store -> Protean -> fallback
  if (npsHoldings.length > 0) {
    const npsSchemeCodes = npsHoldings.map(h => h.symbol);
    
    // Always check what latest NAVs exist in Supabase nps_daily_navs table first
    let latestDbNavs = [];
    try {
      const { data } = await supabase
        .from('nps_daily_navs')
        .select('scheme_code,nav,nav_date')
        .in('scheme_code', npsSchemeCodes)
        .order('nav_date', { ascending: false });
      latestDbNavs = data || [];
    } catch (e) {
      console.warn('[syncAllMissingNavs] nps_daily_navs fetch warning:', e.message);
    }

    const latestNavMapByScheme = new Map();
    latestDbNavs.forEach(r => {
      if (!latestNavMapByScheme.has(r.scheme_code)) {
        latestNavMapByScheme.set(r.scheme_code, r);
      }
    });

    // Check if any held schemes are missing or older than lastTradingDay
    const missingOrStaleCodes = npsSchemeCodes.filter(code => {
      const row = latestNavMapByScheme.get(code);
      return !row || row.nav_date < lastTradingDay;
    });

    if (missingOrStaleCodes.length > 0) {
      const proteanMap = await fetchProteanNpsNavBatch();
      const isStale = isProteanNavStale();

      await Promise.all(missingOrStaleCodes.map(async (code) => {
        const h = npsHoldings.find(item => item.symbol === code);
        try {
          let item = (!isStale && proteanMap) ? proteanMap.get(code) : null;
          if (!item || isStale) {
            const fallback = await fetchNpsNavFallback(code);
            if (fallback && (fallback.date === lastTradingDay || fallback.date > (item?.date || ''))) {
              item = { nav: fallback.nav, date: fallback.date, quoteDate: fallback.quoteDate };
              try {
                await supabase.from('nps_daily_navs').upsert({
                  scheme_code: code,
                  scheme_name: h ? h.name : code,
                  nav: fallback.nav,
                  nav_date: fallback.date
                }, { onConflict: 'scheme_code,nav_date' });
              } catch (e) {
                console.warn(`[syncAllMissingNavs] Supabase upsert error for ${code}:`, e.message);
              }
            } else if (!item && proteanMap?.get(code)) {
              item = proteanMap.get(code);
            }
          }
          if (item) {
            latestNavMapByScheme.set(code, {
              scheme_code: code,
              nav: item.nav,
              nav_date: item.date
            });
          }
        } catch (e) {
          console.warn(`[syncAllMissingNavs] NPS fetch error for ${code}:`, e.message);
        }
      }));
    }

    // Apply latest NAVs to liveQuoteCache and holdings
    for (const h of npsHoldings) {
      const latest = latestNavMapByScheme.get(h.symbol);
      if (latest && latest.nav > 0) {
        const navNum = Number(latest.nav);
        const qDate = formatCleanQuoteDate(latest.nav_date);
        liveQuoteCache.set(h.symbol, {
          price: navNum,
          quoteDate: qDate
        });
        if (navNum !== Number(h.current_price)) {
          updateCacheRow('holdings', h.id, {
            current_price: navNum,
            updated_at: new Date().toISOString()
          });
          if (persistToDb) {
            await db.update('holdings', h.id, {
              current_price: navNum,
              updated_at: new Date().toISOString()
            });
          }
        }
        results.npsUpdated++;
      }
    }
  }

  // 3. Sync Mutual Funds in parallel
  await Promise.all(mfHoldings.map(async (h) => {
    try {
      const q = await fetchMutualFundNav(h.symbol);
      if (q) {
        liveQuoteCache.set(h.symbol, q);
        if (Number(h.current_price) !== Number(q.nav)) {
          updateCacheRow('holdings', h.id, {
            current_price: q.nav,
            updated_at: new Date().toISOString()
          });
          if (persistToDb) {
            await db.update('holdings', h.id, {
              current_price: q.nav,
              updated_at: new Date().toISOString()
            });
          }
        }
        results.mfUpdated++;
      }
    } catch (e) {
      console.warn(`[syncAllMissingNavs] MF ${h.symbol} error:`, e.message);
    }
  }));

  if (results.npsUpdated > 0 || results.mfUpdated > 0) {
    invalidateAllPortfolioCaches({ includeTransactions: false, includeStockIntelligence: false });
  }

  return results;
}

export async function fetchNpsNav(schemeCode) {
  try {
    const navMap = await fetchProteanNpsNavBatch();
    if (navMap && navMap.has(schemeCode)) {
      const item = navMap.get(schemeCode);
      return {
        price: item.nav,
        date: item.date,
        quoteDate: item.quoteDate,
        change: 0,
        changePercent: 0,
        open: item.nav,
        high: item.nav,
        low: item.nav,
        close: item.nav
      };
    }
  } catch (e) {
    console.warn(`[NPS Nav] Protean batch lookup error for ${schemeCode}:`, e.message);
  }
  return await fetchNpsNavFallback(schemeCode);
}

export async function fetchNpsNavFallback(schemeCode) {
  try {
    const res = await axios.get(`https://npsnav.in/api/historical/${schemeCode}`, { timeout: 3000 });
    if (res.data && Array.isArray(res.data.data) && res.data.data.length > 0) {
      const latest = res.data.data[0];
      const nav = parseFloat(latest.nav);
      if (!isNaN(nav) && nav > 0) {
        let isoDate = latest.date;
        if (/^\d{2}-\d{2}-\d{4}$/.test(isoDate)) {
          const [d, m, y] = isoDate.split('-');
          isoDate = `${y}-${m}-${d}`;
        }
        return { 
          nav, 
          date: isoDate, 
          rawDate: latest.date,
          quoteDate: formatCleanQuoteDate(isoDate) 
        };
      }
    }
  } catch (err) {
    console.warn(`[NPS Nav Fallback] Error fetching fallback NAV for ${schemeCode}:`, err.message);
  }
  return null;
}

// In-memory cache for historical NAV series: schemeCode -> { navMap: Map<YYYY-MM-DD, number>, cachedAt: timestamp }
const npsHistoricalCache = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export async function fetchNpsHistoricalNav(schemeCode) {
  const cached = npsHistoricalCache.get(schemeCode);
  if (cached && (Date.now() - cached.cachedAt < CACHE_TTL_MS)) {
    return cached.navMap;
  }

  const navMap = new Map();

  // 1. Seed from in-memory historical prices cache (0 disk I/O, 0 memory spike)
  let latestDateInLocal = null;
  const hp = getHistoricalPricesMap();
  if (hp && hp[schemeCode]) {
    Object.entries(hp[schemeCode]).forEach(([d, p]) => {
      if (p != null && !isNaN(p)) {
        navMap.set(d, Number(p));
        if (!latestDateInLocal || d > latestDateInLocal) latestDateInLocal = d;
      }
    });
  }

  const lastTradingDay = getLastTradingDay(getTodayIST(), 'NSE');
  // If local seed already covers up to the last completed trading day, serve from cache with 0 egress
  if (latestDateInLocal && latestDateInLocal >= lastTradingDay && navMap.size > 50) {
    npsHistoricalCache.set(schemeCode, { navMap, cachedAt: Date.now() });
    return navMap;
  }

  // 2. Fetch only incremental missing NAVs from Supabase rather than scanning full history
  try {
    let query = supabase
      .from('nps_daily_navs')
      .select('nav_date, nav')
      .eq('scheme_code', schemeCode);
    
    if (latestDateInLocal) {
      query = query.gte('nav_date', latestDateInLocal);
    }

    const { data, error } = await query.limit(500);
    if (!error && data && data.length > 0) {
      data.forEach(r => {
        if (r.nav_date && r.nav != null) {
          navMap.set(r.nav_date, parseFloat(r.nav));
        }
      });
    }

    // Check for recent trading day gaps before caching — ensures T+1 Protean
    // publication delays are resolved by falling through to npsnav.in backfill
    if (navMap.size > 0) {
      const lastTD = getLastTradingDay(getTodayIST(), 'NSE');
      let hasRecentGap = false;
      const gapCheck = new Date(`${lastTD}T00:00:00Z`);
      for (let gi = 0; gi < 5; gi++) {
        const gds = gapCheck.toISOString().slice(0, 10);
        if (isTradingDay(gds, 'NSE') && !navMap.has(gds)) {
          hasRecentGap = true;
          break;
        }
        gapCheck.setUTCDate(gapCheck.getUTCDate() - 1);
      }
      if (!hasRecentGap) {
        npsHistoricalCache.set(schemeCode, { navMap, cachedAt: Date.now() });
        return navMap;
      }
      // Recent gaps detected; fall through to npsnav.in to fill them
      console.log(`[NPS Historical] Recent NAV gaps detected for ${schemeCode}. Attempting npsnav.in backfill...`);
    }
  } catch (err) {
    console.warn(`[NPS Historical Supabase Fetch] Failed for ${schemeCode}:`, err.message);
  }

  // Fallback to npsnav.in when Supabase data is missing or has recent trading day gaps
  console.log(`[NPS Historical Fallback] Scheme ${schemeCode} has gaps or missing data in Supabase; querying npsnav.in backfill...`);
  try {
    const res = await axios.get(`https://npsnav.in/api/historical/${schemeCode}`, { timeout: 10000 });
    if (res.data && Array.isArray(res.data.data)) {
      for (const item of res.data.data) {
        if (!item.date || item.nav == null) continue;
        const parts = item.date.split('-');
        if (parts.length === 3) {
          const iso = `${parts[2]}-${parts[1]}-${parts[0]}`;
          if (!navMap.has(iso)) navMap.set(iso, parseFloat(item.nav));
        }
      }
      npsHistoricalCache.set(schemeCode, { navMap, cachedAt: Date.now() });
      return navMap;
    }
  } catch (err) {
    console.warn(`[NPS Historical API] Failed to fetch history for ${schemeCode}:`, err.message);
  }

  return navMap.size > 0 ? navMap : null;
}

// In-memory live quotes cache: symbol -> quote object (declared at top of module)

// -------------------------------------------------------------
// Unified High-Speed Parallel Live Quote Engine
// -------------------------------------------------------------

/**
 * Universal holdings price refresh engine.
 * Supports active-only fast loop or full portfolio refresh.
 * 
 * @param {Object} [options]
 * @param {boolean} [options.activeOnly=true] - If true, only holdings with quantity > 0 are refreshed
 */
export async function refreshHoldingsPrices({ activeOnly = true, persistToDb = false, marketSession = 'ALL', forceAll = false } = {}) {
  const allHoldings = await db.select('holdings');
  const holdings = activeOnly ? allHoldings.filter(h => Number(h.quantity) > 0) : allHoldings;
  const fxRate = await fetchFxRate();
  let updatedCount = 0;

  const todayStr = getTodayIST();
  const lastTradingDayNse = getLastTradingDay(todayStr, 'NSE');

  // Check if any active Indian equity, MF, or NPS has a stale or missing quote in liveQuoteCache
  // During active trading sessions, Indian equities fluctuate continuously and must NEVER be skipped as "not stale"
  const indianMarketActive = isIndianMarketOpen();
  let hasStaleIndian = forceAll || indianMarketActive;
  let hasStaleMf = forceAll;
  let hasStaleNps = forceAll;

  if (!forceAll) {
    for (const h of holdings) {
      if (h.category_id === 'in_stocks' && !hasStaleIndian) {
        const q = liveQuoteCache.get(h.symbol);
        const qIso = parseQuoteDateToISO(q?.quoteDate);
        if (!q || !qIso || qIso < lastTradingDayNse) {
          hasStaleIndian = true;
        }
      } else if (h.category_id === 'mutual_funds' && !hasStaleMf) {
        const q = liveQuoteCache.get(h.symbol);
        const qIso = parseQuoteDateToISO(q?.quoteDate);
        if (!q || !qIso || qIso < lastTradingDayNse) {
          hasStaleMf = true;
        }
      } else if (h.category_id === 'nps' && !hasStaleNps) {
        const q = liveQuoteCache.get(h.symbol);
        const qIso = parseQuoteDateToISO(q?.quoteDate);
        if (!q || !qIso || qIso < lastTradingDayNse) {
          hasStaleNps = true;
        }
      }
    }
  }

  const shouldRefreshUs = (marketSession === 'ALL' || marketSession === 'US');
  const shouldRefreshIn = (marketSession === 'ALL' || marketSession === 'IN') && (forceAll || hasStaleIndian);
  const shouldRefreshMf = (marketSession === 'ALL' || marketSession === 'IN') && (forceAll || hasStaleMf);
  const shouldRefreshNps = (marketSession === 'ALL' || marketSession === 'IN') && (forceAll || hasStaleNps);

  // Execute all asset classes concurrently in parallel
  await Promise.all([
    // 1. Refresh US stocks in parallel
    (async () => {
      if (!shouldRefreshUs) return;
      const usHoldings = holdings.filter(h => h.category_id === 'us_stocks');
      await Promise.all(usHoldings.map(async (h) => {
        try {
          const q = await fetchStockQuote(h.symbol);
          if (q && q.price > 0) {
            liveQuoteCache.set(h.symbol, q);
            const hasChanged = Math.abs(Number(q.price) - (Number(h.current_price) || 0)) > 0.005 ||
              h.quote_date !== q.quoteDate ||
              Number(h.day_change) !== Number(q.dayChange);
            if (hasChanged) {
              const updates = {
                current_price: q.price,
                day_change: q.dayChange,
                day_change_pct: q.dayChangePct,
                quote_date: q.quoteDate,
                updated_at: new Date().toISOString()
              };
              updateCacheRow('holdings', h.id, updates);
              if (persistToDb) {
                await db.update('holdings', h.id, updates);
              }
              updatedCount++;
            }
          }
        } catch (e) {
          console.warn(`[Sync] Failed to fetch US Stock ${h.symbol}:`, e.message);
        }
      }));
    })(),

    // 2. Refresh Indian stocks in concurrent batches with NSE/BSE MAX price comparison
    (async () => {
      if (!shouldRefreshIn) return;
      const inHoldings = holdings.filter(h => h.category_id === 'in_stocks');
      const batchSize = 25;
      for (let i = 0; i < inHoldings.length; i += batchSize) {
        const batch = inHoldings.slice(i, i + batchSize);
        await Promise.all(batch.map(async (h) => {
          try {
            const baseSymbol = h.symbol.replace(/\.(NS|BO)$/i, '');
            const canonical = resolveCanonicalTicker(baseSymbol);
            let nseTicker = `${baseSymbol}.NS`;
            let bseTicker = `${baseSymbol}.BO`;
            if (canonical && canonical !== baseSymbol) {
              if (canonical.endsWith('.BO')) {
                bseTicker = canonical;
                nseTicker = canonical.replace(/\.BO$/i, '.NS');
              } else if (canonical.endsWith('.NS')) {
                nseTicker = canonical;
                bseTicker = canonical.replace(/\.NS$/i, '.BO');
              } else if (canonical.includes('.')) {
                nseTicker = canonical;
              }
            }
            const [nseQ, bseQ] = await Promise.all([
              fetchStockQuote(nseTicker),
              fetchStockQuote(bseTicker)
            ]);

            const nseP = Number(nseQ?.price) || 0;
            const bseP = Number(bseQ?.price) || 0;

            // Automatically lock the higher market quote (NSE/BSE MAX)
            let bestQ = nseQ;
            let newPrice = nseP;

            if (bseP > nseP && bseP > 0) {
              bestQ = bseQ;
              newPrice = bseP;
            } else if (nseP > 0) {
              bestQ = nseQ;
              newPrice = nseP;
            } else if (bseP > 0) {
              bestQ = bseQ;
              newPrice = bseP;
            }

            if (bestQ && newPrice > 0) {
              liveQuoteCache.set(h.symbol, {
                price: newPrice,
                previousClose: bestQ.previousClose,
                nse_price: nseP,
                bse_price: bseP,
                dayChange: bestQ.dayChange,
                dayChangePct: bestQ.dayChangePct,
                open: bestQ.open,
                high: bestQ.high,
                low: bestQ.low,
                fiftyTwoWeekHigh: Math.max(Number(nseQ?.fiftyTwoWeekHigh || 0), Number(bseQ?.fiftyTwoWeekHigh || 0), Number(bestQ.fiftyTwoWeekHigh || 0)),
                fiftyTwoWeekLow: Math.min(...[nseQ?.fiftyTwoWeekLow, bseQ?.fiftyTwoWeekLow, bestQ.fiftyTwoWeekLow].map(Number).filter(v => v > 0)),
                quoteDate: bestQ.quoteDate
              });

              const hasChanged = Math.abs(newPrice - (Number(h.current_price) || 0)) > 0.01 ||
                h.quote_date !== bestQ.quoteDate ||
                Math.abs(nseP - (Number(h.nse_price) || 0)) > 0.01 ||
                Math.abs(bseP - (Number(h.bse_price) || 0)) > 0.01;
              if (hasChanged) {
                const updates = {
                  current_price: newPrice,
                  nse_price: nseP,
                  bse_price: bseP,
                  day_change: bestQ.dayChange,
                  day_change_pct: bestQ.dayChangePct,
                  quote_date: bestQ.quoteDate,
                  updated_at: new Date().toISOString()
                };

                updateCacheRow('holdings', h.id, updates);
                if (persistToDb) {
                  await db.update('holdings', h.id, updates);
                }
                updatedCount++;
              }
            }
          } catch (e) {
            console.warn(`[Sync] Failed to fetch IN Stock ${h.symbol}:`, e.message);
          }
        }));
      }
    })(),

    // 3. Refresh Mutual Funds in parallel
    (async () => {
      if (!shouldRefreshMf) return;
      const mfHoldings = holdings.filter(h => h.category_id === 'mutual_funds');
      await Promise.all(mfHoldings.map(async (h) => {
        try {
          const q = await fetchMutualFundNav(h.symbol);
          if (q && q.nav > 0) {
            liveQuoteCache.set(h.symbol, {
              price: q.nav,
              previousClose: q.previousNav,
              dayChange: q.dayChange,
              dayChangePct: q.dayChangePct,
              open: q.open,
              high: q.high,
              low: q.low,
              fiftyTwoWeekHigh: q.fiftyTwoWeekHigh,
              fiftyTwoWeekLow: q.fiftyTwoWeekLow,
              quoteDate: q.quoteDate
            });
            const hasChanged = Math.abs(Number(q.nav) - (Number(h.current_price) || 0)) > 0.0001 ||
              h.quote_date !== q.quoteDate;
            if (hasChanged) {
              const updates = {
                current_price: q.nav,
                day_change: q.dayChange,
                day_change_pct: q.dayChangePct,
                quote_date: q.quoteDate,
                updated_at: new Date().toISOString()
              };
              updateCacheRow('holdings', h.id, updates);
              if (persistToDb) {
                await db.update('holdings', h.id, updates);
              }
              updatedCount++;
            }
          }
        } catch (e) {
          console.warn(`[Sync] Failed to fetch MF ${h.symbol}:`, e.message);
        }
      }));
    })(),

    // 4. Refresh NPS schemes in parallel
    (async () => {
      if (!shouldRefreshNps) return;
      const npsHoldings = holdings.filter(h => h.category_id === 'nps');
      if (npsHoldings.length === 0) return;
      const heldCodes = npsHoldings.map(h => h.symbol).filter(Boolean);
      let latestDbNavs = [];
      try {
        const { data } = await supabase
          .from('nps_daily_navs')
          .select('scheme_code,nav,nav_date')
          .in('scheme_code', heldCodes)
          .order('nav_date', { ascending: false });
        latestDbNavs = data || [];
      } catch (e) {
        console.warn('[refreshHoldingsPrices] nps_daily_navs query warning:', e.message);
      }

      const latestNavMap = new Map();
      const prevNavMap = new Map();
      latestDbNavs.forEach(r => {
        if (!latestNavMap.has(r.scheme_code)) {
          latestNavMap.set(r.scheme_code, r);
        } else if (!prevNavMap.has(r.scheme_code)) {
          prevNavMap.set(r.scheme_code, r);
        }
      });

      const lastTradingDay = getLastTradingDay(getTodayIST(), 'NSE');
      const missingOrStaleCodes = heldCodes.filter(code => {
        const row = latestNavMap.get(code);
        return !row || row.nav_date < lastTradingDay;
      });

      let proteanMap = null;
      let isStale = true;
      if (missingOrStaleCodes.length > 0) {
        proteanMap = await fetchProteanNpsNavBatch();
        isStale = isProteanNavStale();
      }

      await Promise.all(npsHoldings.map(async (h) => {
        try {
          let q = latestNavMap.get(h.symbol);
          let prevQ = prevNavMap.get(h.symbol);
          if (!q || q.nav_date < lastTradingDay) {
            let pItem = (!isStale && proteanMap) ? proteanMap.get(h.symbol) : null;
            if (!pItem || isStale) {
              const fallback = await fetchNpsNavFallback(h.symbol);
              if (fallback && (fallback.date === lastTradingDay || fallback.date > (pItem?.date || ''))) {
                pItem = fallback;
                try {
                  await supabase.from('nps_daily_navs').upsert({
                    scheme_code: h.symbol,
                    scheme_name: h.name,
                    nav: fallback.nav,
                    nav_date: fallback.date
                  }, { onConflict: 'scheme_code,nav_date' });
                } catch (e) {
                  console.warn(`[Sync] Failed to upsert NPS fallback NAV for ${h.symbol}:`, e.message);
                }
              } else if (!pItem && proteanMap?.get(h.symbol)) {
                pItem = proteanMap.get(h.symbol);
              }
            }
            if (pItem) {
              if (q && q.nav_date !== (pItem.date || pItem.rawDate)) {
                prevQ = q;
              }
              q = { nav: pItem.nav, nav_date: pItem.date || pItem.rawDate };
            }
          }

          if (q && q.nav > 0) {
            const navNum = Number(q.nav);
            const qDate = formatCleanQuoteDate(q.nav_date);
            let dayChange = 0;
            let dayChangePct = 0;
            if (prevQ && Number(prevQ.nav) > 0) {
              const prevNavNum = Number(prevQ.nav);
              dayChange = Number((navNum - prevNavNum).toFixed(4));
              dayChangePct = Number((((navNum - prevNavNum) / prevNavNum) * 100).toFixed(2));
            }

            liveQuoteCache.set(h.symbol, {
              price: navNum,
              dayChange,
              dayChangePct,
              quoteDate: qDate
            });

            const updates = {
              current_price: navNum,
              day_change: dayChange,
              day_change_pct: dayChangePct,
              quote_date: qDate,
              updated_at: new Date().toISOString()
            };

            if (navNum !== Number(h.current_price) || h.day_change !== dayChange || h.quote_date !== qDate) {
              updateCacheRow('holdings', h.id, updates);
              if (persistToDb) {
                await db.update('holdings', h.id, updates);
              }
              updatedCount++;
            }
          }
        } catch (e) {
          console.warn(`[Sync] Failed to fetch NPS ${h.symbol}:`, e.message);
        }
      }));
    })()
  ]);

  if (updatedCount > 0) {
    invalidateAllPortfolioCaches({ includeTransactions: false, includeStockIntelligence: true });
  }

  return { updatedCount, fxRate, activeCount: holdings.length };
}

/**
 * Fast loop: refreshes only actively held assets (quantity > 0) for active market sessions
 */
export async function refreshActiveHoldingsPrices(options = {}) {
  let marketSession = 'ALL';
  const inOpen = isIndianMarketOpen();
  const usOpen = isUsMarketOpen();
  if (inOpen && !usOpen) marketSession = 'IN';
  else if (!inOpen && usOpen) marketSession = 'US';
  if (options.forceAll) marketSession = 'ALL';
  return refreshHoldingsPrices({ activeOnly: true, marketSession, ...options });
}

/**
 * Comprehensive sync: refreshes all holdings across database
 */
export async function refreshAllHoldingsPrices(options = {}) {
  return refreshHoldingsPrices({ activeOnly: false, ...options });
}

/**
 * Persists official closing prices to Supabase table once at EOD / market close.
 */
export async function persistHoldingClosingPrices() {
  console.log('[PriceEngine] Persisting closing holding prices to Supabase...');
  return refreshHoldingsPrices({ activeOnly: false, persistToDb: true });
}

/**
 * Refreshes the live quote/NAV for a single holding, updates liveQuoteCache + dbCache,
 * and optionally persists the updated quote fields to Supabase.
 */
export async function refreshSingleHoldingQuote(holding, { persistToDb = true } = {}) {
  if (!holding || !holding.symbol) return null;

  const h = holding;
  let updates = null;

  if (h.category_id === 'us_stocks') {
    const q = await fetchStockQuote(h.symbol);
    if (q && q.price > 0) {
      liveQuoteCache.set(h.symbol, q);
      updates = {
        current_price: q.price,
        day_change: q.dayChange,
        day_change_pct: q.dayChangePct,
        quote_date: q.quoteDate,
        updated_at: new Date().toISOString(),
      };
    }
  } else if (h.category_id === 'in_stocks') {
    const baseSymbol = h.symbol.replace(/\.(NS|BO)$/i, '');
    const canonical = resolveCanonicalTicker(baseSymbol);
    let nseTicker = `${baseSymbol}.NS`;
    let bseTicker = `${baseSymbol}.BO`;
    if (canonical && canonical !== baseSymbol) {
      if (canonical.endsWith('.BO')) {
        bseTicker = canonical;
        nseTicker = canonical.replace(/\.BO$/i, '.NS');
      } else if (canonical.endsWith('.NS')) {
        nseTicker = canonical;
        bseTicker = canonical.replace(/\.NS$/i, '.BO');
      } else if (canonical.includes('.')) {
        nseTicker = canonical;
      }
    }
    const [nseQ, bseQ] = await Promise.all([
      fetchStockQuote(nseTicker),
      fetchStockQuote(bseTicker),
    ]);
    const nseP = Number(nseQ?.price) || 0;
    const bseP = Number(bseQ?.price) || 0;
    const bestQ = (bseP > nseP && bseP > 0) ? bseQ : (nseP > 0 ? nseQ : (bseP > 0 ? bseQ : null));
    const newPrice = Math.max(nseP, bseP);
    if (bestQ && newPrice > 0) {
      const fiftyTwoWeekHigh = Math.max(Number(nseQ?.fiftyTwoWeekHigh || 0), Number(bseQ?.fiftyTwoWeekHigh || 0), Number(bestQ.fiftyTwoWeekHigh || 0));
      const lowCandidates = [nseQ?.fiftyTwoWeekLow, bseQ?.fiftyTwoWeekLow, bestQ.fiftyTwoWeekLow].map(Number).filter(v => v > 0);
      const fiftyTwoWeekLow = lowCandidates.length > 0 ? Math.min(...lowCandidates) : undefined;
      liveQuoteCache.set(h.symbol, {
        price: newPrice,
        previousClose: bestQ.previousClose,
        nse_price: nseP,
        bse_price: bseP,
        dayChange: bestQ.dayChange,
        dayChangePct: bestQ.dayChangePct,
        open: bestQ.open,
        high: bestQ.high,
        low: bestQ.low,
        fiftyTwoWeekHigh,
        fiftyTwoWeekLow,
        quoteDate: bestQ.quoteDate,
      });
      updates = {
        current_price: newPrice,
        nse_price: nseP,
        bse_price: bseP,
        day_change: bestQ.dayChange,
        day_change_pct: bestQ.dayChangePct,
        quote_date: bestQ.quoteDate,
        updated_at: new Date().toISOString(),
      };
    }
  } else if (h.category_id === 'mutual_funds') {
    const q = await fetchMutualFundNav(h.symbol);
    if (q && q.nav > 0) {
      liveQuoteCache.set(h.symbol, {
        price: q.nav,
        previousClose: q.previousNav,
        dayChange: q.dayChange,
        dayChangePct: q.dayChangePct,
        open: q.open,
        high: q.high,
        low: q.low,
        fiftyTwoWeekHigh: q.fiftyTwoWeekHigh,
        fiftyTwoWeekLow: q.fiftyTwoWeekLow,
        quoteDate: q.quoteDate,
      });
      updates = {
        current_price: q.nav,
        day_change: q.dayChange,
        day_change_pct: q.dayChangePct,
        quote_date: q.quoteDate,
        updated_at: new Date().toISOString(),
      };
    }
  } else if (h.category_id === 'nps') {
    const q = await fetchNpsNavFallback(h.symbol);
    if (q && q.nav > 0) {
      const qDate = formatCleanQuoteDate(q.nav_date);
      liveQuoteCache.set(h.symbol, {
        price: Number(q.nav),
        quoteDate: qDate,
      });
      updates = {
        current_price: Number(q.nav),
        quote_date: qDate,
        updated_at: new Date().toISOString(),
      };
    }
  }

  if (!updates) return null;

  updateCacheRow('holdings', h.id, updates);
  if (persistToDb) await db.update('holdings', h.id, updates);
  invalidateAllPortfolioCaches({ includeTransactions: false, includeStockIntelligence: true });

  return updates;
}
