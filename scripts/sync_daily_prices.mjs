import fs from 'fs';
import path from 'path';
import axios from 'axios';
import YahooFinance from 'yahoo-finance2';
import { db, initDatabase } from '../server/db.js';
import { supabase } from '../server/supabaseClient.js';
import { getLastTradingDay, getTodayIST, isIndianMarketOpen } from '../server/services/marketCalendar.js';
import { loadScreenerBundleMap } from '../server/services/stockIntelligence/screenerFundamentalsProvider.js';
import { resolveCanonicalBaseSymbol } from '../server/services/stockIntelligence/symbolAliasService.js';

const yahooFinance = new YahooFinance({ suppressNotices: ['ripHistorical'] });

const DATA_FILE = path.join(process.cwd(), 'data', 'historical_prices.json');
const FX_FILE = path.join(process.cwd(), 'data', 'historical_fx_rates.json');
const UNIVERSE_FILE = path.join(process.cwd(), 'data', 'nse500_universe.json');
const WATCHLIST_FILE = path.join(process.cwd(), 'data', 'buy_watchlist.json');

const delay = (ms) => new Promise(res => setTimeout(res, ms));

function isWeekendIsoDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

async function fetchYahooFinanceHistorical(symbol, startDate = '2015-01-01', range = '3mo') {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}`;
    const res = await axios.get(url, {
      timeout: 8000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });
    const result = res.data?.chart?.result?.[0];
    const prices = {};
    if (result && result.timestamp && result.indicators?.quote?.[0]) {
      const timestamps = result.timestamp;
      const quote = result.indicators.quote[0];
      const adjclose = result.indicators?.adjclose?.[0]?.adjclose || quote.close || [];
      timestamps.forEach((t, i) => {
        const tDate = new Date(t * 1000);
        const offsetDate = new Date(tDate.getTime() - (tDate.getTimezoneOffset() * 60000));
        const dStr = offsetDate.toISOString().split('T')[0];
        if (isWeekendIsoDate(dStr)) return;
        let val = quote.close?.[i] !== null && quote.close?.[i] !== undefined ? quote.close[i] : adjclose?.[i];
        if (val === null || val === undefined || isNaN(val) || val <= 0) {
          for (let pi = i - 1; pi >= 0; pi--) {
            const pVal = quote.close?.[pi] !== null && quote.close?.[pi] !== undefined ? quote.close[pi] : adjclose?.[pi];
            if (pVal !== null && pVal !== undefined && !isNaN(pVal) && pVal > 0) {
              val = pVal;
              console.warn(`[WARN] Equity fallback used for ${symbol} on ${dStr}: carried forward prior candle close ${val}`);
              break;
            }
          }
        }
        if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
          prices[dStr] = Number(Number(val).toFixed(2));
        }
      });
    }
    return prices;
  } catch (error) {
    try {
      const results = await yahooFinance.chart(symbol, { period1: startDate, interval: '1d' });
      const prices = {};
      if (results && results.quotes) {
        results.quotes.forEach(q => {
          if (q.date && (q.adjclose !== undefined || q.close !== undefined)) {
            const offsetDate = new Date(q.date.getTime() - (q.date.getTimezoneOffset() * 60000));
            const dStr = offsetDate.toISOString().split('T')[0];
            if (isWeekendIsoDate(dStr)) return;
            const val = q.adjclose !== undefined && q.adjclose !== null ? q.adjclose : q.close;
            if (val > 0) prices[dStr] = Number(Number(val).toFixed(2));
          }
        });
      }
      return prices;
    } catch (err2) {
      return {};
    }
  }
}

async function fetchMutualFundHistorical(schemeCode) {
  try {
    const res = await axios.get(`https://api.mfapi.in/mf/${schemeCode}`, { timeout: 10000 });
    const prices = {};
    if (res.data && res.data.data) {
      res.data.data.forEach(item => {
        const parts = item.date.split('-');
        if (parts.length === 3) {
          const dStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
          prices[dStr] = parseFloat(item.nav);
        }
      });
    }
    return prices;
  } catch (error) {
    console.error(`[MFAPI] Failed for ${schemeCode}:`, error.message);
    return {};
  }
}

async function fetchNpsHistorical(schemeCode) {
  try {
    const res = await axios.get(`https://npsnav.in/api/historical/${schemeCode}`, { timeout: 10000 });
    const prices = {};
    if (res.data && Array.isArray(res.data.data)) {
      res.data.data.forEach(item => {
        if (!item.date || item.nav == null) return;
        const parts = item.date.split('-');
        if (parts.length === 3) {
          const dStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
          prices[dStr] = parseFloat(item.nav);
        }
      });
    }
    return prices;
  } catch (error) {
    console.error(`[NPSNAV] Failed for ${schemeCode}:`, error.message);
    return {};
  }
}

const SYMBOL_MAP = {
  'TATAMOTORS': 'TMPV.NS',
  'TATAMTRDVR': 'TMPV.NS',
  'SWANENERGY': '503310.BO'
};

function getLatestSymbolDate(series) {
  if (!series || typeof series !== 'object') return '';
  const dates = Object.keys(series).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return dates.length > 0 ? dates[dates.length - 1] : '';
}

async function syncStaleBuyUniverseStocks(historicalData, alreadySyncedSymbols = new Set(), { backfill2y = false } = {}) {
  const todayIST = getTodayIST();
  const marketOpenNow = isIndianMarketOpen();
  const prevDateObj = new Date(`${todayIST}T00:00:00Z`);
  prevDateObj.setUTCDate(prevDateObj.getUTCDate() - 1);
  const targetTradingDay = marketOpenNow
    ? getLastTradingDay(prevDateObj.toISOString().slice(0, 10), 'NSE')
    : getLastTradingDay(todayIST, 'NSE');
  const candidateSet = new Set();

  // 1. Institutional / mid-cap Screener candidates (>= ₹1,000 Cr)
  try {
    const bundle = loadScreenerBundleMap();
    for (const [rawKey, parsed] of Object.entries(bundle || {})) {
      const mcap = Number(parsed?.marketCapCr || parsed?.market_cap_cr || 0);
      if (mcap >= 1000) {
        const clean = resolveCanonicalBaseSymbol(rawKey);
        if (/^[A-Z0-9&-]{2,20}$/.test(clean) && !clean.endsWith('BEES') && !clean.endsWith('ETF')) {
          candidateSet.add(clean);
        }
      }
    }
  } catch (e) {
    console.warn('[Universe Sync] Failed to load screener bundle:', e.message);
  }

  // 2. NSE 500 universe + watchlist files
  for (const file of [UNIVERSE_FILE, WATCHLIST_FILE]) {
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const list = Array.isArray(parsed) ? parsed : (parsed?.symbols || []);
        for (const s of list) {
          const clean = resolveCanonicalBaseSymbol(s);
          if (/^[A-Z0-9&-]{2,20}$/.test(clean)) candidateSet.add(clean);
        }
      }
    } catch { /* ignore */ }
  }

  const staleSymbols = [];
  for (const clean of candidateSet) {
    if (alreadySyncedSymbols.has(clean)) continue;
    const existing = historicalData[clean] || historicalData[`${clean}.NS`] || historicalData[`${clean}.BO`];
    const existingCount = existing ? Object.keys(existing).length : 0;
    const latest = getLatestSymbolDate(existing);
    if (backfill2y && existingCount < 460) {
      staleSymbols.push({ clean, latest: latest || '2024-01-01', needs2y: true });
    } else if (latest && latest < targetTradingDay) {
      // Only fetch symbols already tracked or in NSE500/Screener whose latest candle lags targetTradingDay
      staleSymbols.push({ clean, latest, needs2y: false });
    }
  }

  console.log(`--- Syncing Buy Universe Candidates (${backfill2y ? '2Y backfill + stale' : `< ${targetTradingDay}`}): ${staleSymbols.length} symbols ---`);
  if (staleSymbols.length === 0) return 0;

  let updatedCount = 0;
  const CONCURRENCY = 15;
  for (let i = 0; i < staleSymbols.length; i += CONCURRENCY) {
    const batch = staleSymbols.slice(i, i + CONCURRENCY);
    await Promise.allSettled(batch.map(async ({ clean, latest, needs2y }) => {
      const daysBehind = Math.max(1, Math.round((Date.parse(`${targetTradingDay}T00:00:00Z`) - Date.parse(`${latest}T00:00:00Z`)) / 86400000));
      const range = needs2y ? '2y' : (daysBehind <= 22 ? '1mo' : '3mo');
      let fetchSym = SYMBOL_MAP[clean] || `${clean}.NS`;
      let fresh = await fetchYahooFinanceHistorical(fetchSym, needs2y ? '2024-01-01' : (latest || '2024-01-01'), range);
      if (Object.keys(fresh).length === 0 && fetchSym.endsWith('.NS')) {
        fresh = await fetchYahooFinanceHistorical(fetchSym.replace('.NS', '.BO'), needs2y ? '2024-01-01' : (latest || '2024-01-01'), range);
      }
      if (marketOpenNow && fresh[todayIST]) {
        delete fresh[todayIST]; // Never store premature unfinished intraday close as EOD candle
      }
      if (Object.keys(fresh).length > 0) {
        const cur = historicalData[clean] || {};
        if (needs2y) {
          // For 2Y backfill, fill strictly missing historical dates while preserving any curated/healed recent dates
          const merged = { ...fresh };
          for (const [d, p] of Object.entries(cur)) {
            if (p > 0) merged[d] = p;
          }
          // Sanity check: if Yahoo's older history has a split-basis mismatch (>35% jump across boundary), skip overwriting
          const curDates = Object.keys(cur).sort();
          const boundary = curDates[0];
          const bNew = fresh[boundary];
          const bOld = cur[boundary];
          const ratioOk = !bNew || !bOld || (bNew / bOld >= 0.70 && bNew / bOld <= 1.40);
          historicalData[clean] = ratioOk ? merged : cur;
          if (ratioOk) updatedCount++;
        } else {
          historicalData[clean] = { ...cur, ...fresh };
          updatedCount++;
        }
      }
    }));

    const done = Math.min(i + CONCURRENCY, staleSymbols.length);
    if (done % 150 === 0 || done === staleSymbols.length) {
      console.log(`[Universe ${done}/${staleSymbols.length}] Updated ${updatedCount} candidate series...`);
    }
    if (i + CONCURRENCY < staleSymbols.length) await delay(120);
  }
  return updatedCount;
}

async function syncAllPrices() {
  const args = new Set(process.argv.slice(2));
  const backfill2y = args.has('--backfill-2y');
  const universeOnly = args.has('--universe-only') || backfill2y;
  const syncUniverse = universeOnly || args.has('--universe') || args.has('--all');

  console.log('=== 1. Loading existing historical data ===');
  let historicalData = {};
  if (fs.existsSync(DATA_FILE)) {
    historicalData = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
  }

  const syncedInHoldings = new Set();

  if (!universeOnly) {
    initDatabase();

    let fxData = {};
    if (fs.existsSync(FX_FILE)) {
      fxData = JSON.parse(fs.readFileSync(FX_FILE, 'utf-8'));
    }

    console.log('=== 2. Syncing USD/INR FX Rates ===');
    const existingFxDates = Object.keys(fxData).sort();
    const fxStartDate = existingFxDates.length > 0 ? existingFxDates[existingFxDates.length - 1] : new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const freshFx = await fetchYahooFinanceHistorical('INR=X', fxStartDate);
    if (Object.keys(freshFx).length > 0) {
      fxData = { ...fxData, ...freshFx };
      fs.writeFileSync(FX_FILE, JSON.stringify(fxData, null, 2));
      console.log(`Updated FX rates. Latest FX: ${Object.keys(fxData).sort().pop()} = ${fxData[Object.keys(fxData).sort().pop()]}`);
    }

    console.log('=== 3. Loading holdings from Supabase ===');
    const holdings = await db.select('holdings');

    const mfHoldings = holdings.filter(h => h.category_id === 'mutual_funds');
    const npsHoldings = holdings.filter(h => h.category_id === 'nps');
    const usHoldings = holdings.filter(h => h.category_id === 'us_stocks');
    const inHoldings = holdings.filter(h => h.category_id === 'in_stocks');

    console.log(`Holdings: ${inHoldings.length} Indian Stocks, ${usHoldings.length} US Stocks, ${mfHoldings.length} MFs, ${npsHoldings.length} NPS`);

    // 3a. Sync Mutual Funds
    console.log('--- Syncing Mutual Funds ---');
    for (const h of mfHoldings) {
      const fresh = await fetchMutualFundHistorical(h.symbol);
      if (Object.keys(fresh).length > 0) {
        historicalData[h.symbol] = { ...(historicalData[h.symbol] || {}), ...fresh };
        const latestDate = Object.keys(historicalData[h.symbol]).sort().pop();
        console.log(`[MF] ${h.symbol} (${h.name?.slice(0, 20)}...): Latest ${latestDate} = ${historicalData[h.symbol][latestDate]}`);
      }
    }

    // 3b. Sync NPS (Protean CRA Supabase Table + npsnav.in Fallback)
    console.log('--- Syncing NPS Schemes ---');
    const heldNpsCodes = npsHoldings.map(h => h.symbol).filter(Boolean);
    let proteanNavRows = [];
    try {
      const { data } = await supabase
        .from('nps_daily_navs')
        .select('scheme_code, nav, nav_date')
        .in('scheme_code', heldNpsCodes)
        .order('nav_date', { ascending: true });
      proteanNavRows = data || [];
    } catch (e) {
      console.warn('[Sync] nps_daily_navs fetch error:', e.message);
    }

    const proteanMap = {};
    proteanNavRows.forEach(r => {
      if (!proteanMap[r.scheme_code]) proteanMap[r.scheme_code] = {};
      proteanMap[r.scheme_code][r.nav_date] = Number(r.nav);
    });

    for (const h of npsHoldings) {
      const fallbackFresh = await fetchNpsHistorical(h.symbol);
      // Official Protean CRA scraped NAVs take absolute priority
      const combinedNps = { ...(fallbackFresh || {}), ...(proteanMap[h.symbol] || {}) };
      if (Object.keys(combinedNps).length > 0) {
        historicalData[h.symbol] = { ...(historicalData[h.symbol] || {}), ...combinedNps };
        const latestDate = Object.keys(historicalData[h.symbol]).sort().pop();
        console.log(`[NPS] ${h.symbol}: Latest ${latestDate} = ${historicalData[h.symbol][latestDate]}`);
      }
    }

    // 3c. Sync US Stocks
    console.log('--- Syncing US Stocks ---');
    for (const h of usHoldings) {
      syncedInHoldings.add(resolveCanonicalBaseSymbol(h.symbol));
      const fresh = await fetchYahooFinanceHistorical(h.symbol);
      if (Object.keys(fresh).length > 0) {
        historicalData[h.symbol] = { ...(historicalData[h.symbol] || {}), ...fresh };
        const latestDate = Object.keys(historicalData[h.symbol]).sort().pop();
        console.log(`[US] ${h.symbol}: Latest ${latestDate} = $${historicalData[h.symbol][latestDate]}`);
      }
      await delay(300);
    }

    // 3d. Sync Indian Stocks
    console.log('--- Syncing Indian Stocks ---');
    for (let i = 0; i < inHoldings.length; i++) {
      const h = inHoldings[i];
      syncedInHoldings.add(resolveCanonicalBaseSymbol(h.symbol));
      let fetchSym = SYMBOL_MAP[h.symbol] || h.symbol;
      if (!fetchSym.endsWith('.NS') && !fetchSym.endsWith('.BO')) {
        fetchSym = `${fetchSym}.NS`;
      }
      const fresh = await fetchYahooFinanceHistorical(fetchSym);

      if (Object.keys(fresh).length > 0) {
        historicalData[h.symbol] = { ...(historicalData[h.symbol] || {}), ...fresh };
      }

      if (fetchSym.endsWith('.NS')) {
        const boSym = fetchSym.replace('.NS', '.BO');
        const boFresh = await fetchYahooFinanceHistorical(boSym);
        if (Object.keys(boFresh).length > 0) {
          if (!historicalData[h.symbol]) historicalData[h.symbol] = {};
          for (const [dStr, bPrice] of Object.entries(boFresh)) {
            const existingPrice = historicalData[h.symbol][dStr] || 0;
            if (existingPrice === 0) {
              historicalData[h.symbol][dStr] = bPrice;
            } else if (bPrice > existingPrice) {
              // Only merge BSE if within 15% parity with NSE to prevent stale price overwrites
              if (Math.abs(bPrice - existingPrice) / existingPrice <= 0.15) {
                historicalData[h.symbol][dStr] = bPrice;
              }
            }
          }
        }
      }

      const latestDate = historicalData[h.symbol] ? Object.keys(historicalData[h.symbol]).sort().pop() : 'N/A';
      console.log(`[IN ${i + 1}/${inHoldings.length}] ${h.symbol}: Latest ${latestDate} = ₹${historicalData[h.symbol]?.[latestDate]}`);
      await delay(250);
    }
  }

  if (syncUniverse) {
    await syncStaleBuyUniverseStocks(historicalData, syncedInHoldings, { backfill2y });
  }

  const tmpPath = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(historicalData));
  fs.renameSync(tmpPath, DATA_FILE);
  console.log(`Saved updated historical prices for ${Object.keys(historicalData).length} symbols to ${DATA_FILE}`);
}

syncAllPrices().catch(console.error);

