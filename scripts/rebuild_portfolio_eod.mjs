import fs from 'fs';
import path from 'path';
import xlsx from 'xlsx';
import axios from 'axios';
import { db, initDatabase, saveCacheSnapshotToDisk, setCacheEntry } from '../server/db.js';
import { supabase } from '../server/supabaseClient.js';
import { computePortfolioValuation } from '../server/services/portfolioCalculator.js';
import { fetchNpsHistoricalNav, isTradingDay, syncAllMissingNavs, clearProteanCache, resolveHoldingPrice, fetchAmfiNavBatch, formatCleanQuoteDate } from '../server/services/priceEngine.js';
import { getYesterdayIST, getLastTradingDay } from '../server/services/marketCalendar.js';
import { syncRecentNpsEodValuations, healRecentHistoricalPrices } from '../server/services/selfHealingService.js';

const EOD_FILE = path.join(process.cwd(), 'data', 'portfolio_eod_logs.json');
const HISTORICAL_FILE = path.join(process.cwd(), 'data', 'historical_prices.json');
const FX_FILE = path.join(process.cwd(), 'data', 'historical_fx_rates.json');
const EXCEL_FILE = path.join(process.cwd(), 'portfolio.xlsx');

let historicalFxRatesCache = {};
if (fs.existsSync(FX_FILE)) {
  try {
    historicalFxRatesCache = JSON.parse(fs.readFileSync(FX_FILE, 'utf-8'));
  } catch (e) {
    historicalFxRatesCache = {};
  }
}

const PERSISTENT_FX_FILE = path.join(process.cwd(), 'data', 'fx_rates_persistent.json');
let persistedFxRate = null;
if (fs.existsSync(PERSISTENT_FX_FILE)) {
  try {
    const pData = JSON.parse(fs.readFileSync(PERSISTENT_FX_FILE, 'utf-8'));
    persistedFxRate = pData?.USD_INR?.rate || null;
  } catch (e) {
    console.warn('[EOD Rebuild] Failed reading persistent FX file:', e.message);
  }
}

// Helper to get USD/INR rate historically (exact daily if available)
function getHistoricalFxRate(dateStr) {
  if (dateStr && historicalFxRatesCache[dateStr]) return historicalFxRatesCache[dateStr];
  
  if (dateStr) {
    const prevDates = Object.keys(historicalFxRatesCache).filter(d => d < dateStr).sort().reverse();
    if (prevDates.length > 0) {
      return historicalFxRatesCache[prevDates[0]];
    }
    const futureDates = Object.keys(historicalFxRatesCache).filter(d => d > dateStr).sort();
    if (futureDates.length > 0) {
      return historicalFxRatesCache[futureDates[0]];
    }
  }

  return persistedFxRate || 1.0;
}

function parseExcelDate(excelDate) {
  if (typeof excelDate === 'number') {
    const d = new Date(Math.round((excelDate - 25569) * 86400 * 1000));
    return d.toISOString().split('T')[0];
  }
  return String(excelDate).trim();
}

async function rebuildEod() {
  const incrementalMode = process.argv.includes('--incremental');
  const fromArg = process.argv.find(a => a.startsWith('--from='));
  const fromDate = fromArg ? fromArg.split('=')[1]?.trim() : null;
  const skipHeal = process.argv.includes('--no-heal');
  initDatabase();
  // Force fresh NPS NAV data by clearing stale Protean/historical caches.
  // This prevents T+1 publication lag from persisting stale carry-forward NAVs.
  clearProteanCache();
  try {
    if (!skipHeal) {
      await syncRecentNpsEodValuations();
      await healRecentHistoricalPrices({ triggerEodSync: false });
    }
  } catch (err) {
    console.warn('[EOD Rebuild] Auto-sync warning:', err.message);
  }
  console.log(incrementalMode
    ? 'Extending verified portfolio EOD history with missing finalized dates...'
    : 'Rebuilding portfolio EOD logs from portfolio.xlsx and Supabase holdings...');

  // In incremental mode, preserve the last verified EOD history and only append
  // dates after its latest record. Full mode remains available for explicit
  // backfills and past-dated transaction cascades.
  let baseLogs = [];
  if ((incrementalMode || fromDate) && fs.existsSync(EOD_FILE)) {
    const existingLogs = JSON.parse(fs.readFileSync(EOD_FILE, 'utf-8'));
    if (!Array.isArray(existingLogs) || existingLogs.length === 0) {
      throw new Error('Incremental EOD rebuild refused: existing history is empty or invalid.');
    }
    const seenDates = new Set();
    const preserved = [];
    for (const log of existingLogs) {
      const date = String(log?.date || '');
      if (fromDate && date >= fromDate) continue;
      const assets = Number(log?.total_assets ?? log?.total_assets_inr);
      const wealth = Number(log?.wealth ?? log?.total_wealth ?? log?.net_worth_inr);
      const debt = Number(log?.debt ?? log?.total_liabilities_inr ?? ((Number(log?.loan) || 0) + (Number(log?.credits) || 0)));
      const assetParts = ['savings', 'epf', 'mutual_funds', 'indian_stocks', 'us_stocks', 'nps']
        .reduce((sum, key) => sum + (Number(log?.[key]) || 0), 0);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seenDates.has(date) ||
          !Number.isFinite(assets) || !Number.isFinite(wealth) ||
          Math.abs(assets - assetParts) > 0.05 || Math.abs(wealth - (assets - debt)) > 0.05) {
        throw new Error(`Incremental EOD rebuild refused: existing history failed integrity validation at ${date || '(unknown date)'}.`);
      }
      seenDates.add(date);
      preserved.push(log);
    }
    baseLogs = preserved.sort((a, b) => a.date.localeCompare(b.date));
    console.log(`[EOD Rebuild] ${fromDate ? `From ${fromDate}` : 'Incremental mode'} preserving ${baseLogs.length} verified history rows through ${baseLogs.at(-1)?.date || '(none)'}.`);
  }

  if (baseLogs.length === 0 && fs.existsSync(EXCEL_FILE)) {
    const wb = xlsx.readFile(EXCEL_FILE);
    const rawRows = xlsx.utils.sheet_to_json(wb.Sheets['Portfolio']);
    
    for (const row of rawRows) {
      const cleaned = {};
      for (const [k, v] of Object.entries(row)) cleaned[k.trim()] = v;
      if (cleaned.DATE === 'MAX') continue;
      const d = parseExcelDate(cleaned.DATE);
      if (!d || d === 'undefined' || d > '2026-08-07') continue;
      
      const hdfc = Number(cleaned.HDFC) || 0;
      const indusind = Number(cleaned.INDUSIND) || 0;
      const idfc = Number(cleaned.IDFC) || 0;
      const rbl = Number(cleaned.RBL) || 0;
      const sbi = Number(cleaned.SBI) || 0;
      const federal = Number(cleaned.FEDERAL) || 0;
      const bankSavings = hdfc + indusind + idfc + rbl + sbi + federal;
      
      const mf = Number(cleaned['MUTUAL FUNDS']) || 0;
      const inStocks = Number(cleaned['INDIAN STOCKS']) || 0;
      const usStocks = Number(cleaned['US STOCKS']) || 0;
      const nps = Number(cleaned.NPS) || 0;
      const epf = Number(cleaned.EPF) || 0;
      
      const loan = Number(cleaned.LOAN) || 0;
      const credits = Number(cleaned.CREDITS) || 0;
      const debt = Number(cleaned.DEBT) || (loan + credits);
      
      const totalAssets = Number(cleaned.SAVINGS) || (bankSavings + mf + inStocks + usStocks + nps + epf);
      const wealth = Number(cleaned.WEALTH) || (totalAssets - debt);

      baseLogs.push({
        date: d,
        hdfc: Number(hdfc.toFixed(2)),
        indusind: Number(indusind.toFixed(2)),
        idfc: Number(idfc.toFixed(2)),
        rbl: Number(rbl.toFixed(2)),
        sbi: Number(sbi.toFixed(2)),
        federal: Number(federal.toFixed(2)),
        savings: Number(bankSavings.toFixed(2)),
        mutual_funds: Number(mf.toFixed(2)),
        indian_stocks: Number(inStocks.toFixed(2)),
        us_stocks: Number(usStocks.toFixed(2)),
        nps: Number(nps.toFixed(2)),
        epf: Number(epf.toFixed(2)),
        loan: Number(loan.toFixed(2)),
        credits: Number(credits.toFixed(2)),
        debt: Number(debt.toFixed(2)),
        total_assets: Number(totalAssets.toFixed(2)),
        wealth: Number(wealth.toFixed(2)),
        total_wealth: Number(wealth.toFixed(2))
      });
    }
  } else if (baseLogs.length === 0 && fs.existsSync(EOD_FILE)) {
    const raw = fs.readFileSync(EOD_FILE, 'utf-8');
    const all = JSON.parse(raw);
    baseLogs = all.filter(l => l.date <= '2026-08-07');
    console.log(`Loaded ${baseLogs.length} existing base records up to 2026-08-07 from ${EOD_FILE}.`);
  } else if (baseLogs.length === 0) {
    const { data: persistedLogs } = await supabase
      .from('pnl_history')
      .select('*')
      .lte('log_date', '2026-08-07')
      .order('log_date', { ascending: true });
    if (persistedLogs && persistedLogs.length > 0) {
      baseLogs = persistedLogs.map(log => ({
        date: log.log_date,
        total_assets: log.total_assets_inr,
        debt: log.total_liabilities_inr,
        wealth: log.net_worth_inr,
        total_wealth: log.net_worth_inr,
        daily_pnl: log.daily_pnl_inr,
        pnl_pct: log.pnl_percentage,
        ...(log.breakdown || {}),
        hdfc: log.hdfc,
        indusind: log.indusind,
        idfc: log.idfc,
        rbl: log.rbl,
        sbi: log.sbi,
        federal: log.federal,
        savings: log.savings,
        mutual_funds: log.mutual_funds,
        indian_stocks: log.indian_stocks,
        us_stocks: log.us_stocks,
        nps: log.nps,
        epf: log.epf,
        loan: log.loan,
        credits: log.credits
      }));
    }
  }

  baseLogs.sort((a, b) => a.date.localeCompare(b.date));
  console.log(`Loaded ${baseLogs.length} base logs up to Excel baseline. Baseline Date: ${baseLogs[baseLogs.length - 1]?.date}`);

  let historicalPrices = {};
  if (fs.existsSync(HISTORICAL_FILE)) {
    historicalPrices = JSON.parse(fs.readFileSync(HISTORICAL_FILE, 'utf-8'));
  }

  const holdings = await db.select('holdings');
  const inHoldings = holdings.filter(h => h.category_id === 'in_stocks' && (Number(h.quantity) || 0) > 0);
  const usHoldings = holdings.filter(h => h.category_id === 'us_stocks' && (Number(h.quantity) || 0) > 0);
  const mfHoldings = holdings.filter(h => h.category_id === 'mutual_funds' && (Number(h.quantity) || 0) > 0);
  const npsHoldings = holdings.filter(h => h.category_id === 'nps' && (Number(h.quantity) || 0) > 0);

  // 1. Fetch official Protean CRA NAVs directly from Supabase nps_daily_navs table scoped strictly to held schemes
  let proteanDbNavs = [];
  const heldNpsCodes = npsHoldings.map(h => h.symbol).filter(Boolean);
  if (heldNpsCodes.length > 0) {
    let navFrom = 0;
    const navBatchSize = 1000;
    const baselineDate = baseLogs[baseLogs.length - 1]?.date;
    while (true) {
      let query = supabase
        .from('nps_daily_navs')
        .select('scheme_code, nav, nav_date')
        .in('scheme_code', heldNpsCodes);
      
      if (baselineDate) {
        query = query.gte('nav_date', baselineDate);
      }

      const { data: batch, error } = await query.range(navFrom, navFrom + navBatchSize - 1);
      if (error || !batch || batch.length === 0) break;
      proteanDbNavs.push(...batch);
      if (batch.length < navBatchSize) break;
      navFrom += navBatchSize;
    }
  }
  
  const proteanMap = {};
  proteanDbNavs.forEach(r => {
    if (!proteanMap[r.scheme_code]) proteanMap[r.scheme_code] = {};
    proteanMap[r.scheme_code][r.nav_date] = Number(r.nav);
  });

  const npsHistoricalPrices = {};
  await Promise.all(npsHoldings.map(async (holding) => {
    const fallbackPrices = await fetchNpsHistoricalNav(holding.symbol);
    const fallbackObj = fallbackPrices instanceof Map ? Object.fromEntries(fallbackPrices) : (fallbackPrices || {});
    // Protean CRA official scraped NAVs strictly take priority over any third-party fallback
    npsHistoricalPrices[holding.symbol] = { ...fallbackObj, ...(proteanMap[holding.symbol] || {}) };
  }));

  // 2. Fetch latest official AMFI Mutual Fund historical NAVs in parallel
  const mfHistoricalPrices = {};
  let amfiLiveMap = null;
  try {
    amfiLiveMap = await fetchAmfiNavBatch();
  } catch (e) {
    console.warn('[MF EOD AMFI Batch Warning]:', e.message);
  }

  await Promise.all(mfHoldings.map(async (holding) => {
    try {
      const res = await axios.get(`https://api.mfapi.in/mf/${holding.symbol}`, { timeout: 8000 });
      const map = {};
      if (res.data && res.data.data) {
        res.data.data.forEach(item => {
          const parts = item.date.split('-');
          if (parts.length === 3) map[`${parts[2]}-${parts[1]}-${parts[0]}`] = parseFloat(item.nav);
        });
      }
      // Inject authoritative real-time official AMFI NAV for latest date
      if (amfiLiveMap && amfiLiveMap.has(holding.symbol)) {
        const amfiItem = amfiLiveMap.get(holding.symbol);
        if (amfiItem && amfiItem.nav > 0) {
          // Parse date (e.g. 09-Oct-2026)
          const cleanDate = formatCleanQuoteDate(amfiItem.date);
          const dParts = String(amfiItem.date || '').split('-');
          if (dParts.length === 3) {
            const months = { 'Jan': '01', 'Feb': '02', 'Mar': '03', 'Apr': '04', 'May': '05', 'Jun': '06', 'Jul': '07', 'Aug': '08', 'Sep': '09', 'Oct': '10', 'Nov': '11', 'Dec': '12' };
            const mStr = months[dParts[1]] || dParts[1];
            const iso = `${dParts[2]}-${mStr}-${dParts[0].padStart(2, '0')}`;
            map[iso] = Number(amfiItem.nav);
          }
        }
      }
      mfHistoricalPrices[holding.symbol] = map;
    } catch (e) {
      console.warn(`[MF EOD Fetch Warning] ${holding.symbol}:`, e.message);
    }
  }));

  // Target end date: EOD logs strictly represent finalized, closed trading sessions.
  // Today's current day is actively trading and MUST compute dynamically in real-time.
  // Target end date for batch historical EOD logs is strictly yesterday in IST.
  const targetEndDate = getYesterdayIST();

  if (incrementalMode && baseLogs.length > 0 && baseLogs.at(-1).date >= targetEndDate) {
    console.log(`[EOD Rebuild] Incremental history already reaches ${baseLogs.at(-1).date}; no rows need appending.`);
    return;
  }

  // 3. Ensure active Indian and US stocks have prices up to targetEndDate
  const lastNseTradingDay = getLastTradingDay(targetEndDate, 'NSE');
  const lastNyseTradingDay = getLastTradingDay(targetEndDate, 'NYSE');
  const symbolMap = { 'TATAMOTORS': 'TMPV.NS', 'TATAMTRDVR': 'TMPV.NS', 'SWANENERGY': '503310.BO' };
  const allEquityHoldings = [...inHoldings, ...usHoldings];
  const missingEquity = allEquityHoldings.filter(h => {
    const requiredDate = h.category_id === 'in_stocks' ? lastNseTradingDay : lastNyseTradingDay;
    return !historicalPrices[h.symbol] || historicalPrices[h.symbol][requiredDate] === undefined;
  });

  if (missingEquity.length > 0) {
    console.log(`[EOD] Fetching latest market quotes for ${missingEquity.length} equity positions missing latest trading session...`);
    for (const h of missingEquity) {
      if (h.category_id === 'in_stocks') {
        const rawSym = symbolMap[h.symbol] || h.symbol;
        const baseSym = rawSym.replace(/\.(NS|BO)$/i, '');
        const isSwan = h.symbol === 'SWANENERGY';
        const nseSym = isSwan ? null : `${baseSym}.NS`;
        const bseSym = isSwan ? '503310.BO' : `${baseSym}.BO`;

        let nseMap = {};
        let bseMap = {};

        if (nseSym) {
          try {
            const url = `https://query1.finance.yahoo.com/v8/finance/chart/${nseSym}?interval=1d&range=3mo`;
            const res = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 5000 });
            const result = res.data?.chart?.result?.[0];
            if (result && result.timestamp) {
              const timestamps = result.timestamp;
              const quote = result.indicators?.quote?.[0] || {};
              const adjclose = result.indicators?.adjclose?.[0]?.adjclose || quote.close || [];
              const meta = result.meta || {};
              timestamps.forEach((t, idx) => {
                const dStr = new Date(t * 1000).toISOString().split('T')[0];
                let val = quote.close?.[idx] !== null && quote.close?.[idx] !== undefined ? quote.close[idx] : adjclose?.[idx];
                if (val === null || val === undefined || isNaN(val) || val <= 0) {
                  for (let pi = idx - 1; pi >= 0; pi--) {
                    const pVal = quote.close?.[pi] !== null && quote.close?.[pi] !== undefined ? quote.close[pi] : adjclose?.[pi];
                    if (pVal !== null && pVal !== undefined && !isNaN(pVal) && pVal > 0) {
                      val = pVal;
                      break;
                    }
                  }
                }
                if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
                  nseMap[dStr] = Number(Number(val).toFixed(2));
                }
              });
            }
          } catch (err) {
            // NSE error
          }
        }

        if (bseSym) {
          try {
            const url = `https://query1.finance.yahoo.com/v8/finance/chart/${bseSym}?interval=1d&range=3mo`;
            const res = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 5000 });
            const result = res.data?.chart?.result?.[0];
            if (result && result.timestamp) {
              const timestamps = result.timestamp;
              const quote = result.indicators?.quote?.[0] || {};
              const adjclose = result.indicators?.adjclose?.[0]?.adjclose || quote.close || [];
              const meta = result.meta || {};
              timestamps.forEach((t, idx) => {
                const dStr = new Date(t * 1000).toISOString().split('T')[0];
                let val = quote.close?.[idx] !== null && quote.close?.[idx] !== undefined ? quote.close[idx] : adjclose?.[idx];
                if (val === null || val === undefined || isNaN(val) || val <= 0) {
                  for (let pi = idx - 1; pi >= 0; pi--) {
                    const pVal = quote.close?.[pi] !== null && quote.close?.[pi] !== undefined ? quote.close[pi] : adjclose?.[pi];
                    if (pVal !== null && pVal !== undefined && !isNaN(pVal) && pVal > 0) {
                      val = pVal;
                      break;
                    }
                  }
                }
                if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
                  bseMap[dStr] = Number(Number(val).toFixed(2));
                }
              });
            }
          } catch (err) {
            // BSE error
          }
        }

        historicalPrices[h.symbol] = historicalPrices[h.symbol] || {};
        const combinedDates = new Set([...Object.keys(nseMap), ...Object.keys(bseMap)]);
        combinedDates.forEach(dStr => {
          const pN = nseMap[dStr] || 0;
          const pB = bseMap[dStr] || 0;
          let chosen = 0;
          if (pN > 0 && pB > 0) {
            // Take the higher quote only if within 15% parity, else prioritize primary exchange NSE
            if (Math.abs(pN - pB) / Math.min(pN, pB) <= 0.15) {
              chosen = Math.max(pN, pB);
            } else {
              chosen = pN;
            }
          } else {
            chosen = pN > 0 ? pN : pB;
          }
          if (chosen > 0) {
            historicalPrices[h.symbol][dStr] = chosen;
          }
        });
      } else {
        // US Stocks
        let sym = h.symbol;
        try {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d&range=3mo`;
          const res = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 5000 });
          const result = res.data?.chart?.result?.[0];
          if (result && result.timestamp) {
            const timestamps = result.timestamp;
            const quote = result.indicators?.quote?.[0] || {};
            const adjclose = result.indicators?.adjclose?.[0]?.adjclose || quote.close || [];
            const meta = result.meta || {};

            historicalPrices[h.symbol] = historicalPrices[h.symbol] || {};
            timestamps.forEach((t, idx) => {
              const dStr = new Date(t * 1000).toISOString().split('T')[0];
              let val = quote.close?.[idx] !== null && quote.close?.[idx] !== undefined ? quote.close[idx] : adjclose?.[idx];
              if (val === null || val === undefined || isNaN(val) || val <= 0) {
                for (let pi = idx - 1; pi >= 0; pi--) {
                  const pVal = quote.close?.[pi] !== null && quote.close?.[pi] !== undefined ? quote.close[pi] : adjclose?.[pi];
                  if (pVal !== null && pVal !== undefined && !isNaN(pVal) && pVal > 0) {
                    val = pVal;
                    break;
                  }
                }
              }
              if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
                historicalPrices[h.symbol][dStr] = Number(Number(val).toFixed(2));
              }
            });
          }
        } catch (err) {
          console.warn(`[EOD Rebuild] Yahoo Finance download warning for ${h.symbol}:`, err.message);
        }
      }
    }
    // Merge Mutual Fund and NPS historical prices into historicalPrices map
    for (const [sym, pMap] of Object.entries(mfHistoricalPrices)) {
      historicalPrices[sym] = { ...(historicalPrices[sym] || {}), ...pMap };
    }
    for (const [sym, pMap] of Object.entries(npsHistoricalPrices)) {
      const pObj = pMap instanceof Map ? Object.fromEntries(pMap) : pMap;
      historicalPrices[sym] = { ...(historicalPrices[sym] || {}), ...pObj };
    }

    try {
      fs.writeFileSync(HISTORICAL_FILE, JSON.stringify(historicalPrices, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[EOD Rebuild] Failed writing historical prices cache:', e.message);
    }
  }

  const lastExcelLog = baseLogs[baseLogs.length - 1] || {
    date: '2026-08-07',
    hdfc: 10619.89,
    indusind: 6733,
    idfc: 1801646.18,
    rbl: 20751,
    sbi: 1338.05,
    federal: 0,
    savings: 1841088.12,
    epf: 4606949,
    loan: 4496758,
    credits: 1862.16,
    debt: 4498620.16
  };

  // Pre-load transactions and liabilities for bank/EPF/loan timeline replay
  const allTxs = (await db.select('transactions')).sort((a,b) => {
    const dDiff = (a.date || '').localeCompare(b.date || '');
    if (dDiff !== 0) return dDiff;
    return (a.created_at || '').localeCompare(b.created_at || '');
  });
  const allLiabilities = await db.select('liabilities');
  const hMap = Object.fromEntries(holdings.map(h => [h.id, h]));
  const lMap = Object.fromEntries(allLiabilities.map(l => [l.id, l]));

  // Index post-baseline transactions by date for chronological replay
  const txsByDate = new Map();
  allTxs.filter(t => t.date > lastExcelLog.date).forEach(t => {
    if (!txsByDate.has(t.date)) txsByDate.set(t.date, []);
    txsByDate.get(t.date).push(t);
  });

  // Pre-compute baseline quantities up to lastExcelLog.date for market assets
  const holdingQty = {};
  holdings.forEach(h => holdingQty[h.id] = 0);
  allTxs.filter(t => t.date <= lastExcelLog.date).forEach(tx => {
    const qty = Number(tx.quantity) || 0;
    const type = (tx.type || 'BUY').toUpperCase();
    if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'BONUS', 'SPLIT'].includes(type)) {
      holdingQty[tx.holding_id] = (holdingQty[tx.holding_id] || 0) + qty;
    } else if (['SELL', 'WITHDRAWAL'].includes(type)) {
      holdingQty[tx.holding_id] = Math.max(0, (holdingQty[tx.holding_id] || 0) - qty);
    }
  });

  let curHdfc = Number(lastExcelLog.hdfc || 0);
  let curIndusind = Number(lastExcelLog.indusind || 0);
  let curIdfc = Number(lastExcelLog.idfc || 0);
  let curRbl = Number(lastExcelLog.rbl || 0);
  let curSbi = Number(lastExcelLog.sbi || 0);
  let curFederal = Number(lastExcelLog.federal || 0);
  let curEpf = Number(lastExcelLog.epf || 0);
  let curLoan = Number(lastExcelLog.loan || 0);
  let curCredits = Number(lastExcelLog.credits || 0);
  // Calculate baseline credit card debt directly from verified transaction ledger up to lastExcelLog.date
  // to avoid undercounting historical transactions (such as 21-Jun-2026 ICICI Amazon Card expense)
  const baselineCardTxs = allTxs.filter(t => t.date <= lastExcelLog.date && (
    t.liability_id === '00000000-0000-0000-0000-000000000011' ||
    t.symbol === 'ICICI-AMAZON-CC' ||
    (t.name || '').includes('Amazon Card')
  ));
  if (baselineCardTxs.length > 0) {
    let cardSum = 0;
    baselineCardTxs.forEach(t => {
      const amt = Number(t.total_amount) || Number(t.price) || 0;
      const type = (t.type || '').toUpperCase();
      if (['OPENING_BALANCE', 'BORROW', 'DISBURSEMENT', 'CHARGE', 'EXPENSE', 'BUY'].includes(type)) {
        cardSum += amt;
      } else if (['EMI_PAYMENT', 'PREPAYMENT', 'PAYMENT', 'REPAYMENT', 'PAY', 'SELL'].includes(type)) {
        cardSum -= amt;
      }
    });
    if (cardSum > 0) {
      curCredits = Number(cardSum.toFixed(2));
    }
  }

  let curDate = new Date(`${lastExcelLog.date}T00:00:00Z`);
  const endDate = new Date(`${targetEndDate}T00:00:00Z`);
  
  let prevLog = { 
    ...lastExcelLog,
    credits: curCredits,
    debt: Number((Number(lastExcelLog.loan || 0) + curCredits).toFixed(2)),
    wealth: Number((Number(lastExcelLog.total_assets || 0) - (Number(lastExcelLog.loan || 0) + curCredits)).toFixed(2)),
    total_wealth: Number((Number(lastExcelLog.total_assets || 0) - (Number(lastExcelLog.loan || 0) + curCredits)).toFixed(2))
  };

  // Generate daily logs from day after Excel date up to targetEndDate
  while (true) {
    curDate.setUTCDate(curDate.getUTCDate() + 1);
    if (curDate > endDate) break;
    const dateStr = curDate.toISOString().slice(0, 10);
    const fx = getHistoricalFxRate(dateStr);

    const isNseOpen = isTradingDay(dateStr, 'NSE');
    const isNyseOpen = isTradingDay(dateStr, 'NYSE');
    const isMarketClosed = !isNseOpen && !isNyseOpen;

    // Replay any bank/EPF/liability transactions occurring on dateStr
    const todayTxs = txsByDate.get(dateStr) || [];
    todayTxs.forEach(t => {
      const amt = Number(t.total_amount) || Number(t.price) || 0;
      const type = (t.type || '').toUpperCase();
      const isPositive = ['OPENING_BALANCE', 'DEPOSIT', 'CREDIT', 'CONTRIBUTION', 'INTEREST', 'BUY'].includes(type);
      const isNegative = ['WITHDRAWAL', 'DEBIT', 'SELL'].includes(type);
      const isDebtIncr = ['OPENING_BALANCE', 'BORROW', 'DISBURSEMENT', 'CHARGE', 'EXPENSE', 'TAKE'].includes(type);
      const isDebtDecr = ['EMI_PAYMENT', 'PREPAYMENT', 'PAYMENT', 'REPAYMENT', 'PAY'].includes(type);

      const h = hMap[t.holding_id];
      if (h) {
        if (h.category_id === 'epf') {
          if (isPositive) curEpf += amt;
          else if (isNegative) curEpf -= amt;
        } else if (h.category_id === 'bank') {
          const sym = (h.symbol || h.name || '').toUpperCase();
          if (sym.includes('HDFC')) {
            if (isPositive) curHdfc += amt; else if (isNegative) curHdfc -= amt;
          } else if (sym.includes('INDUSIND')) {
            if (isPositive) curIndusind += amt; else if (isNegative) curIndusind -= amt;
          } else if (sym.includes('IDFC')) {
            if (isPositive) curIdfc += amt; else if (isNegative) curIdfc -= amt;
          } else if (sym.includes('RBL')) {
            if (isPositive) curRbl += amt; else if (isNegative) curRbl -= amt;
          } else if (sym.includes('SBI')) {
            if (isPositive) curSbi += amt; else if (isNegative) curSbi -= amt;
          } else if (sym.includes('FEDERAL')) {
            if (isPositive) curFederal += amt; else if (isNegative) curFederal -= amt;
          }
        } else if (['in_stocks', 'us_stocks', 'mutual_funds', 'nps'].includes(h.category_id)) {
          const qty = Number(t.quantity) || 0;
          if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'BONUS', 'SPLIT'].includes(type)) {
            holdingQty[t.holding_id] = (holdingQty[t.holding_id] || 0) + qty;
          } else if (['SELL', 'WITHDRAWAL'].includes(type)) {
            holdingQty[t.holding_id] = Math.max(0, (holdingQty[t.holding_id] || 0) - qty);
          }
        }
      }

        if (t.liability_id) {
          const l = lMap[t.liability_id];
          const isLoan = l?.category_id === 'loans' || (l?.name || '').toLowerCase().includes('loan');
          if (isLoan) {
            if (isDebtIncr) curLoan += amt;
            else if (isDebtDecr) curLoan -= amt;
          } else {
            if (isDebtIncr) curCredits += amt;
            else if (isDebtDecr) curCredits -= amt;
          }
        }
      });

    const curSavings = Number((curHdfc + curIndusind + curIdfc + curRbl + curSbi + curFederal).toFixed(2));
    const curDebt = Number((curLoan + curCredits).toFixed(2));

    let inVal = 0;
    let usVal = 0;
    let mfVal = 0;
    let npsVal = 0;

    if (isMarketClosed) {
      // On non-trading days (weekends & market holidays), all financial markets carry forward finalized closing valuations
      inVal = prevLog.indian_stocks;
      usVal = prevLog.us_stocks;
      mfVal = prevLog.mutual_funds;
      npsVal = prevLog.nps;

      // If pension funds published updated weekend NAVs, reflect them
      let weekendNpsVal = 0;
      let hasWeekendNps = false;
      npsHoldings.forEach(h => {
        const prices = npsHistoricalPrices[h.symbol] || {};
        if (prices[dateStr] && prices[dateStr] > 0) {
          hasWeekendNps = true;
          weekendNpsVal += (holdingQty[h.id] || 0) * prices[dateStr];
        }
      });
      if (hasWeekendNps && weekendNpsVal > 0) {
        npsVal = Number(weekendNpsVal.toFixed(2));
      }

      const totalAssets = Number((curSavings + curEpf + inVal + usVal + mfVal + npsVal).toFixed(2));
      const wealth = Number((totalAssets - curDebt).toFixed(2));

      const newLog = {
        date: dateStr,
        hdfc: Number(curHdfc.toFixed(2)),
        indusind: Number(curIndusind.toFixed(2)),
        idfc: Number(curIdfc.toFixed(2)),
        rbl: Number(curRbl.toFixed(2)),
        sbi: Number(curSbi.toFixed(2)),
        federal: Number(curFederal.toFixed(2)),
        savings: curSavings,
        mutual_funds: mfVal,
        indian_stocks: inVal,
        us_stocks: usVal,
        nps: npsVal,
        epf: Number(curEpf.toFixed(2)),
        loan: Number(curLoan.toFixed(2)),
        credits: Number(curCredits.toFixed(2)),
        debt: curDebt,
        total_assets: totalAssets,
        wealth: wealth,
        total_wealth: wealth
      };

      baseLogs.push(newLog);
      prevLog = newLog;
    } else {
      const priceMap = {};
      holdings.forEach(h => {
        let prices = {};
        if (h.category_id === 'nps') {
          if (npsHistoricalPrices[h.symbol] instanceof Map) {
            prices = Object.fromEntries(npsHistoricalPrices[h.symbol]);
          } else if (npsHistoricalPrices[h.symbol] && typeof npsHistoricalPrices[h.symbol] === 'object') {
            prices = npsHistoricalPrices[h.symbol];
          } else if (historicalPrices[h.symbol]) {
            prices = historicalPrices[h.symbol];
          }
        } else if (h.category_id === 'mutual_funds') {
          prices = mfHistoricalPrices[h.symbol] || historicalPrices[h.symbol] || {};
        } else {
          const clean = (h.symbol || '').replace(/\.(NS|BO)$/i, '');
          prices = historicalPrices[h.symbol] || historicalPrices[clean] || historicalPrices[clean + '.NS'] || {};
        }

        let p = prices[dateStr];
        if (p === undefined || p === null || isNaN(p) || p <= 0) {
          const prevDates = Object.keys(prices).filter(k => k < dateStr && prices[k] > 0).sort().reverse();
          if (prevDates.length > 0) p = prices[prevDates[0]];
          else p = resolveHoldingPrice(h);
        }
        priceMap[h.symbol] = p;
      });

      // Construct current snapshot with dynamically replayed bank & debt balances
      const historicalHoldings = holdings.map(h => {
        let q = holdingQty[h.id] || 0;
        q = Math.max(0, q);
        if (q < 0.005) q = 0;
        return {
          ...h,
          quantity: q
        };
      });
      const valuation = computePortfolioValuation(historicalHoldings, [], priceMap, fx);

      const resolvedIn = isNseOpen ? valuation.indian_stocks : prevLog.indian_stocks;
      const resolvedMf = isNseOpen ? valuation.mutual_funds : prevLog.mutual_funds;
      const resolvedNps = isNseOpen ? valuation.nps : prevLog.nps;
      const resolvedUs = isNyseOpen ? valuation.us_stocks : prevLog.us_stocks;

      const totalAssets = Number((curSavings + curEpf + resolvedMf + resolvedIn + resolvedUs + resolvedNps).toFixed(2));
      const wealth = Number((totalAssets - curDebt).toFixed(2));

      const newLog = {
        date: dateStr,
        hdfc: Number(curHdfc.toFixed(2)),
        indusind: Number(curIndusind.toFixed(2)),
        idfc: Number(curIdfc.toFixed(2)),
        rbl: Number(curRbl.toFixed(2)),
        sbi: Number(curSbi.toFixed(2)),
        federal: Number(curFederal.toFixed(2)),
        savings: curSavings,
        mutual_funds: resolvedMf,
        indian_stocks: resolvedIn,
        us_stocks: resolvedUs,
        nps: resolvedNps,
        epf: Number(curEpf.toFixed(2)),
        loan: Number(curLoan.toFixed(2)),
        credits: Number(curCredits.toFixed(2)),
        debt: curDebt,
        total_assets: totalAssets,
        wealth: wealth,
        total_wealth: wealth
      };

      baseLogs.push(newLog);
      prevLog = newLog;
    }
  }

  // Calculate daily_pnl and pnl_pct for each record with transaction-aware weekend check
  for (let i = 0; i < baseLogs.length; i++) {
    const cur = baseLogs[i];
    const prev = i > 0 ? baseLogs[i - 1] : cur;
    const curWealth = cur.total_wealth !== undefined ? cur.total_wealth : (cur.wealth || 0);
    const prevWealth = prev.total_wealth !== undefined ? prev.total_wealth : (prev.wealth || 0);
    const rawDelta = curWealth - prevWealth;
    const isWk = (new Date(`${cur.date}T00:00:00Z`).getUTCDay() === 0 || new Date(`${cur.date}T00:00:00Z`).getUTCDay() === 6);
    const pnl = isWk ? (Math.abs(rawDelta) > 0.01 ? rawDelta : 0) : rawDelta;
    const pct = isWk
      ? (Math.abs(rawDelta) > 0.01 && prevWealth !== 0 ? ((pnl / prevWealth) * 100) : 0)
      : (prevWealth !== 0 ? ((pnl / prevWealth) * 100) : 0);
    cur.daily_pnl = Number(pnl.toFixed(2));
    cur.pnl_pct = Number(pct.toFixed(2));
    cur.total_wealth = curWealth;
    cur.wealth = curWealth;
  }

  fs.writeFileSync(EOD_FILE, JSON.stringify(baseLogs, null, 2), 'utf-8');
  console.log(`Saved ${baseLogs.length} total EOD logs to ${EOD_FILE}. Inception: ${baseLogs[0]?.date}, Latest: ${baseLogs[baseLogs.length - 1]?.date}`);

  // ---------------------------------------------------------------
  // Gap Detection: flag any trading day between first and last record
  // that has no corresponding log entry.
  // ---------------------------------------------------------------
  const logDateSet = new Set(baseLogs.map(l => l.date));
  const firstLogDate = baseLogs[0]?.date;
  const lastLogDate = baseLogs[baseLogs.length - 1]?.date;
  if (firstLogDate && lastLogDate) {
    const gapCheck = new Date(`${firstLogDate}T00:00:00Z`);
    const gapEnd = new Date(`${lastLogDate}T00:00:00Z`);
    const gaps = [];
    while (gapCheck < gapEnd) {
      gapCheck.setUTCDate(gapCheck.getUTCDate() + 1);
      const ds = gapCheck.toISOString().slice(0, 10);
      if (isTradingDay(ds, 'NSE') && !logDateSet.has(ds) && ds < lastLogDate) {
        gaps.push(ds);
      }
    }
    if (gaps.length > 0) {
      console.warn(`[EOD Gap Detection] Found ${gaps.length} trading day(s) missing from pnl_history. First few: ${gaps.slice(0, 5).join(', ')}`);
    } else {
      console.log('[EOD Gap Detection] No gaps detected. All trading days covered.');
    }
  }

  // ---------------------------------------------------------------
  // Upsert ALL rebuilt records to Supabase pnl_history in batches
  // of 500 to prevent payload limits. Previous 90-row cap removed.
  // ---------------------------------------------------------------
  try {
    const UPSERT_BATCH = 500;
    let totalUpserted = 0;

    const mapLogToDbRecord = (l) => {
      const breakdown = {
        savings: Number((l.savings || 0).toFixed(2)),
        epf: Number((l.epf || 0).toFixed(2)),
        mutual_funds: Number((l.mutual_funds || 0).toFixed(2)),
        indian_stocks: Number((l.indian_stocks || 0).toFixed(2)),
        us_stocks: Number((l.us_stocks || 0).toFixed(2)),
        nps: Number((l.nps || 0).toFixed(2)),
        loan: Number((l.loan || 0).toFixed(2)),
        credits: Number((l.credits || 0).toFixed(2))
      };
      const debt = Number((l.debt !== undefined ? l.debt : ((l.loan || 0) + (l.credits || 0))).toFixed(2));
      const totalAssets = Number((l.total_assets || ((l.total_wealth !== undefined ? l.total_wealth : l.wealth) + debt)).toFixed(2));
      const wealth = Number((l.total_wealth !== undefined ? l.total_wealth : l.wealth).toFixed(2));
      return {
        log_date: l.date,
        total_assets_inr: totalAssets,
        total_liabilities_inr: debt,
        net_worth_inr: wealth,
        daily_pnl_inr: Number((l.daily_pnl || 0).toFixed(2)),
        pnl_percentage: Number((l.pnl_pct || 0).toFixed(2)),
        hdfc: Number((l.hdfc || 0).toFixed(2)),
        indusind: Number((l.indusind || 0).toFixed(2)),
        idfc: Number((l.idfc || 0).toFixed(2)),
        rbl: Number((l.rbl || 0).toFixed(2)),
        sbi: Number((l.sbi || 0).toFixed(2)),
        federal: Number((l.federal || 0).toFixed(2)),
        savings: Number((l.savings || 0).toFixed(2)),
        mutual_funds: Number((l.mutual_funds || 0).toFixed(2)),
        indian_stocks: Number((l.indian_stocks || 0).toFixed(2)),
        us_stocks: Number((l.us_stocks || 0).toFixed(2)),
        nps: Number((l.nps || 0).toFixed(2)),
        epf: Number((l.epf || 0).toFixed(2)),
        loan: Number((l.loan || 0).toFixed(2)),
        credits: Number((l.credits || 0).toFixed(2)),
        debt,
        wealth,
        breakdown
      };
    };

    for (let i = 0; i < baseLogs.length; i += UPSERT_BATCH) {
      const chunk = baseLogs.slice(i, i + UPSERT_BATCH);
      const dbRecords = chunk.map(mapLogToDbRecord);
      const { error } = await supabase.from('pnl_history').upsert(dbRecords, { onConflict: 'log_date' });
      if (error) {
        console.warn(`[Supabase Sync Warning] Batch ${Math.floor(i / UPSERT_BATCH) + 1}:`, error.message);
      } else {
        totalUpserted += dbRecords.length;
      }
    }
    console.log(`[Supabase Sync] Successfully synchronized ${totalUpserted} of ${baseLogs.length} daily logs to Supabase pnl_history.`);

    // Persist full pnl_history to local disk snapshot with verified SHA-256 checksum
    try {
      const allDbRecords = baseLogs.map(mapLogToDbRecord);
      setCacheEntry('pnl_history', allDbRecords);
      saveCacheSnapshotToDisk();
      console.log('[EOD Rebuild] pnl_history cached and snapshot saved with valid checksum.');
    } catch (snapErr) {
      console.warn('[EOD Rebuild Snapshot Sync Warning]:', snapErr.message);
    }
    
    // Ensure all holdings have the latest closing NAVs and prices persisted to DB
    try {
      await syncAllMissingNavs({ persistToDb: true });
      console.log('[EOD Rebuild] Holdings table synchronized with latest NAVs and closing prices.');
    } catch (e) {
      console.warn('[EOD Rebuild] Holdings NAV sync warning:', e.message);
    }
  } catch (syncErr) {
    console.warn('[Supabase Sync Exception]:', syncErr.message);
  }
}

rebuildEod().then(() => process.exit(0)).catch((err) => {
  console.error('Error rebuilding EOD logs:', err);
  process.exit(1);
});
