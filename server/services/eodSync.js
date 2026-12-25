import fs from 'fs';
import path from 'path';
import { fork } from 'child_process';
import axios from 'axios';
import db from '../db.js';
import { supabase } from '../supabaseClient.js';
import { supabaseAdmin } from '../supabaseAdminClient.js';
import { computePortfolioValuation } from './portfolioCalculator.js';
import { getHistoricalPricesMap, detectHalfAdjustedDates } from './historicalPriceStore.js';
import { recordDailyFxRatesBatch, getHistoricalFxRatesMap } from './fxRateStore.js';
import { liveQuoteCache, resolveHoldingPrice, fetchFxRate } from './priceEngine.js';
import { getLastTradingDay, isTradingDay, getYesterdayIST, getTodayIST } from './marketCalendar.js';
import { invalidateAllPortfolioCaches } from './cacheCoordinator.js';

/**
 * Fast in-process synchronous cascade of portfolio_eod_logs.json when any bank,
 * EPF, loan, credit card, or market transaction is added, updated, or removed for a past date.
 * Delegates recent ranges (<= 45 days) to rebuildRecentEodFromDate() so ALL 8 asset/liability
 * categories (including in_stocks, us_stocks, mutual_funds, nps) stay 100% synchronized.
 */
export async function fastCascadeEodLogs(txDate) {
  try {
    const todayStr = getTodayIST();
    const cleanTxDate = txDate ? String(txDate).slice(0, 10) : '';
    if (!cleanTxDate || cleanTxDate >= todayStr) return;

    const yesterdayStr = getYesterdayIST();
    const gapDays = Math.round((Date.parse(`${yesterdayStr}T00:00:00Z`) - Date.parse(`${cleanTxDate}T00:00:00Z`)) / 86400000);
    if (gapDays >= 0 && gapDays <= 45) {
      await rebuildRecentEodFromDate({ fromDate: cleanTxDate, targetEndDate: yesterdayStr, maxDays: 46 });
      return;
    }

    const eodPath = path.join(process.cwd(), 'data', 'portfolio_eod_logs.json');
    if (!fs.existsSync(eodPath)) return;

    const logs = JSON.parse(fs.readFileSync(eodPath, 'utf-8'));
    if (!Array.isArray(logs) || logs.length === 0) return;

    const allTxs = await db.select('transactions');
    const allHoldings = await db.select('holdings');
    const allLiabilities = await db.select('liabilities');

    const hMap = new Map((allHoldings || []).map(h => [h.id, h]));
    const lMap = new Map((allLiabilities || []).map(l => [l.id, l]));

    // Deduplicate transactions by id and group by date
    const seenTxIds = new Set();
    const txsByDate = new Map();
    (allTxs || []).forEach(t => {
      if (t?.id) {
        const key = String(t.id);
        if (seenTxIds.has(key)) return;
        seenTxIds.add(key);
      }
      const d = (t.date || '').slice(0, 10);
      if (d) {
        const arr = txsByDate.get(d) || [];
        arr.push(t);
        txsByDate.set(d, arr);
      }
    });

    const baseCutoff = '2026-08-07';
    const lastExcelLog = logs.find(l => l.date === baseCutoff);
    if (!lastExcelLog) return;

    let curHdfc = Number(lastExcelLog.hdfc || 0);
    let curIndusind = Number(lastExcelLog.indusind || 0);
    let curIdfc = Number(lastExcelLog.idfc || 0);
    let curRbl = Number(lastExcelLog.rbl || 0);
    let curSbi = Number(lastExcelLog.sbi || 0);
    let curFederal = Number(lastExcelLog.federal || 0);
    let curEpf = Number(lastExcelLog.epf || 0);
    let curLoan = Number(lastExcelLog.loan || 0);
    let curCredits = Number(lastExcelLog.credits || 0);

    const baselineCardTxs = (allTxs || []).filter(t => t.date <= baseCutoff && (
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
      if (cardSum > 0) curCredits = Number(cardSum.toFixed(2));
    }

    // Map logs by date for in-place update
    const logIndexMap = new Map();
    logs.forEach((l, idx) => logIndexMap.set(l.date, idx));

    let curDate = new Date(`${baseCutoff}T00:00:00Z`);
    const endCapStr = logs[logs.length - 1].date < todayStr ? logs[logs.length - 1].date : yesterdayStr;
    const endDate = new Date(`${endCapStr}T00:00:00Z`);

    const updatedLogs = [];

    while (true) {
      curDate.setUTCDate(curDate.getUTCDate() + 1);
      if (curDate > endDate) break;
      const dStr = curDate.toISOString().slice(0, 10);

      const todayTxs = txsByDate.get(dStr) || [];
      todayTxs.forEach(t => {
        const amt = Number(t.total_amount) || Number(t.price) || 0;
        const type = (t.type || '').toUpperCase();
        const isPositive = ['OPENING_BALANCE', 'DEPOSIT', 'CREDIT', 'CONTRIBUTION', 'INTEREST', 'BUY'].includes(type);
        const isNegative = ['WITHDRAWAL', 'DEBIT', 'SELL'].includes(type);
        const isDebtIncr = ['OPENING_BALANCE', 'BORROW', 'DISBURSEMENT', 'CHARGE', 'EXPENSE', 'TAKE', 'BUY', 'DEBIT'].includes(type);
        const isDebtDecr = ['EMI_PAYMENT', 'PREPAYMENT', 'PAYMENT', 'REPAYMENT', 'PAY', 'SELL', 'CREDIT'].includes(type);

        if (t.holding_id) {
          const h = hMap.get(t.holding_id);
          if (h) {
            if (h.category_id === 'epf') {
              if (isPositive) curEpf += amt; else if (isNegative) curEpf -= amt;
            } else if (h.category_id === 'bank') {
              const sym = (h.symbol || h.name || '').toUpperCase();
              if (sym.includes('HDFC')) { if (isPositive) curHdfc += amt; else if (isNegative) curHdfc -= amt; }
              else if (sym.includes('INDUSIND')) { if (isPositive) curIndusind += amt; else if (isNegative) curIndusind -= amt; }
              else if (sym.includes('IDFC')) { if (isPositive) curIdfc += amt; else if (isNegative) curIdfc -= amt; }
              else if (sym.includes('RBL')) { if (isPositive) curRbl += amt; else if (isNegative) curRbl -= amt; }
              else if (sym.includes('SBI')) { if (isPositive) curSbi += amt; else if (isNegative) curSbi -= amt; }
              else if (sym.includes('FEDERAL')) { if (isPositive) curFederal += amt; else if (isNegative) curFederal -= amt; }
            }
          }
        }
        if (t.liability_id) {
          const l = lMap.get(t.liability_id);
          const isLoan = l?.category_id === 'loans' || (l?.name || '').toLowerCase().includes('loan');
          if (isLoan) {
            if (isDebtIncr) curLoan += amt; else if (isDebtDecr) curLoan -= amt;
          } else {
            if (isDebtIncr) curCredits += amt; else if (isDebtDecr) curCredits -= amt;
          }
        }
      });

      const idx = logIndexMap.get(dStr);
      if (idx !== undefined) {
        const log = logs[idx];
        const curSavings = Number((curHdfc + curIndusind + curIdfc + curRbl + curSbi + curFederal).toFixed(2));
        const curDebt = Number((curLoan + curCredits).toFixed(2));
        log.hdfc = Number(curHdfc.toFixed(2));
        log.indusind = Number(curIndusind.toFixed(2));
        log.idfc = Number(curIdfc.toFixed(2));
        log.rbl = Number(curRbl.toFixed(2));
        log.sbi = Number(curSbi.toFixed(2));
        log.federal = Number(curFederal.toFixed(2));
        log.savings = curSavings;
        log.epf = Number(curEpf.toFixed(2));
        log.loan = Number(curLoan.toFixed(2));
        log.credits = Number(curCredits.toFixed(2));
        log.debt = curDebt;

        const mfVal = Number(log.mutual_funds || 0);
        const inStocksVal = Number(log.indian_stocks || 0);
        const usStocksVal = Number(log.us_stocks || 0);
        const npsVal = Number(log.nps || 0);
        const totAssets = Number((curSavings + Number(curEpf.toFixed(2)) + mfVal + inStocksVal + usStocksVal + npsVal).toFixed(2));
        const wealth = Number((totAssets - curDebt).toFixed(2));

        log.total_assets = totAssets;
        log.wealth = wealth;
        log.total_wealth = wealth;

        const prevIdx = idx > 0 ? idx - 1 : 0;
        const prevWealth = logs[prevIdx].wealth || logs[prevIdx].total_wealth || wealth;
        const dailyPnl = Number((wealth - prevWealth).toFixed(2));
        const pnlPct = prevWealth > 0 ? Number(((dailyPnl / prevWealth) * 100).toFixed(2)) : 0;

        log.daily_pnl = dailyPnl;
        log.pnl_pct = pnlPct;

        if (dStr >= cleanTxDate) {
          updatedLogs.push({ log, prev: idx > 0 ? logs[idx - 1] : null });
        }
      }
    }

    // Save updated portfolio_eod_logs.json to disk atomically
    const tmpEod = `${eodPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpEod, JSON.stringify(logs, null, 2), 'utf-8');
    fs.renameSync(tmpEod, eodPath);
    console.log(`[EOD Fast-Sync] Synchronously updated portfolio_eod_logs.json from ${cleanTxDate} to ${endCapStr}.`);

    // Await batch upsert modified rows to Supabase pnl_history
    if (updatedLogs.length > 0) {
      const rowsToUpsert = updatedLogs
        .map(({ log, prev }) => mapLocalLogToDbPnlRow(log, prev))
        .filter(isValidEodDbRow);

      if (rowsToUpsert.length > 0) {
        try {
          const { error } = await (supabaseAdmin || supabase).from('pnl_history').upsert(rowsToUpsert, { onConflict: 'log_date' });
          if (error) console.warn('[EOD Fast-Sync Supabase Warning]:', error.message);
          else console.log(`[EOD Fast-Sync] Upserted ${rowsToUpsert.length} rows to pnl_history.`);
        } catch (err) {
          console.warn('[EOD Fast-Sync Supabase Warning]:', err.message);
        }
      }
    }

    invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false });
  } catch (err) {
    console.warn('[EOD Fast-Sync Error]:', err.message);
  }
}

/**
 * Automatic background EOD rebuild trigger when any past-dated transaction is added, updated, or removed
 */
let _eodRebuildTimer = null;
let _earliestTxDate = null;

export async function syncEodAfterPastDateTx(txDate) {
  const todayStr = getTodayIST();
  const d = txDate ? String(txDate).slice(0, 10) : '';
  if (!d || d >= todayStr) return;
  try {
    await fastCascadeEodLogs(d);
  } catch (e) {
    console.warn('[EOD Sync-After-Tx Warning]:', e.message);
  }
}

export function triggerEodRebuildIfPastDate(txDate) {
  const todayStr = getTodayIST();
  const d = txDate ? String(txDate).slice(0, 10) : '';
  if (!d || d >= todayStr) return;

  if (!_earliestTxDate || d < _earliestTxDate) {
    _earliestTxDate = d;
  }

  if (_eodRebuildTimer) clearTimeout(_eodRebuildTimer);
  _eodRebuildTimer = setTimeout(async () => {
    const targetDate = _earliestTxDate;
    _earliestTxDate = null;
    _eodRebuildTimer = null;
    try {
      console.log(`[EOD Auto-Sync] Running debounced in-process cascade for ${targetDate}...`);
      await fastCascadeEodLogs(targetDate);
    } catch (e) {
      console.warn('[EOD Auto-Sync Warning]:', e.message);
    }
  }, 150);
}

const EOD_LOG_FILE = path.join(process.cwd(), 'data', 'portfolio_eod_logs.json');
let _deltaReconcilePromise = null;
let _lastDeltaReconcileTs = 0;
let _synthInFlightPromise = null;

function pickNonZeroCategory(topVal, bdVal) {
  const t = Number(topVal);
  const b = Number(bdVal);
  if (Number.isFinite(t) && t > 0) return Number(t.toFixed(2));
  if (Number.isFinite(b) && b > 0) return Number(b.toFixed(2));
  if (Number.isFinite(t)) return Number(t.toFixed(2));
  if (Number.isFinite(b)) return Number(b.toFixed(2));
  return 0;
}

/**
 * Reconciles top-level and breakdown category columns on an EOD / pnl_history row
 * so partially overwritten breakdowns (or stale total_assets_inr) can never create
 * phantom multi-crore losses.
 */
export function sanitizeEodLogRow(raw = {}, prevRow = null) {
  if (!raw || typeof raw !== 'object') return raw;
  const bd = (raw.breakdown && typeof raw.breakdown === 'object') ? raw.breakdown : {};
  const hdfc = pickNonZeroCategory(raw.hdfc, bd.hdfc);
  const indusind = pickNonZeroCategory(raw.indusind, bd.indusind);
  const idfc = pickNonZeroCategory(raw.idfc, bd.idfc);
  const rbl = pickNonZeroCategory(raw.rbl, bd.rbl);
  const sbi = pickNonZeroCategory(raw.sbi, bd.sbi);
  const federal = pickNonZeroCategory(raw.federal, bd.federal);
  const bankSum = Number((hdfc + indusind + idfc + rbl + sbi + federal).toFixed(2));
  const rawSavings = pickNonZeroCategory(raw.savings, bd.savings);
  const savings = (rawSavings <= 0 && bankSum > 0) ? bankSum : rawSavings;

  const mutual_funds = pickNonZeroCategory(raw.mutual_funds, bd.mutual_funds);
  const indian_stocks = pickNonZeroCategory(raw.indian_stocks, bd.indian_stocks);
  const us_stocks = pickNonZeroCategory(raw.us_stocks, bd.us_stocks);
  const nps = pickNonZeroCategory(raw.nps, bd.nps);
  const epf = pickNonZeroCategory(raw.epf, bd.epf);
  const loan = pickNonZeroCategory(raw.loan, bd.loan);
  const credits = pickNonZeroCategory(raw.credits, bd.credits);
  const rawDebt = Number(raw.total_liabilities_inr ?? raw.liabilities_inr ?? raw.debt ?? bd.debt);
  const debtSum = Number((loan + credits).toFixed(2));
  const debt = (Number.isFinite(rawDebt) && rawDebt >= 0 && (debtSum === 0 || Math.abs(rawDebt - debtSum) <= 5))
    ? Number(rawDebt.toFixed(2))
    : debtSum;

  const categorySum = Number((savings + mutual_funds + indian_stocks + us_stocks + nps + epf).toFixed(2));
  const rawAssets = Number(raw.total_assets_inr ?? raw.total_assets ?? 0);
  const rawWealth = Number(raw.net_worth_inr ?? raw.total_wealth ?? raw.wealth);

  const hasValidCategorySum = categorySum > 0;
  const assetsRepaired = hasValidCategorySum && (rawAssets <= 0 || Math.abs(rawAssets - categorySum) > 5);
  const total_assets = assetsRepaired
    ? categorySum
    : Number((rawAssets > 0 ? rawAssets : categorySum).toFixed(2));

  const computedWealth = Number((total_assets - debt).toFixed(2));
  const wealthRepaired = hasValidCategorySum && (!Number.isFinite(rawWealth) || Math.abs(rawWealth - computedWealth) > 5);
  const wealth = wealthRepaired
    ? computedWealth
    : Number((Number.isFinite(rawWealth) ? rawWealth : computedWealth).toFixed(2));

  const rawDailyPnl = Number(raw.daily_pnl ?? raw.daily_pnl_inr ?? 0);
  const rawAssetDelta = Number(raw.asset_delta ?? raw.asset_delta_inr ?? 0);
  let daily_pnl = Number.isFinite(rawDailyPnl) ? rawDailyPnl : 0;
  let pnl_pct = Number(raw.pnl_pct ?? raw.pnl_percentage ?? 0);
  const prevWealth = prevRow ? Number(prevRow.net_worth_inr ?? prevRow.wealth ?? prevRow.total_wealth) : NaN;
  const isDailyPnlAbsurd = Math.abs(daily_pnl) > Math.max(total_assets * 0.4, 500000);
  if (Number.isFinite(prevWealth) && (wealthRepaired || assetsRepaired || isDailyPnlAbsurd)) {
    const netFlows = wealthRepaired ? 0 : (Number.isFinite(rawAssetDelta) ? rawAssetDelta : 0);
    daily_pnl = Number((wealth - prevWealth - netFlows).toFixed(2));
    pnl_pct = prevWealth > 0 ? Number(((daily_pnl / prevWealth) * 100).toFixed(2)) : 0;
  } else if ((wealthRepaired || assetsRepaired) && isDailyPnlAbsurd) {
    daily_pnl = 0;
    pnl_pct = 0;
  }

  const date = raw.date || raw.log_date;
  return {
    date,
    hdfc,
    indusind,
    idfc,
    rbl,
    sbi,
    federal,
    savings,
    mutual_funds,
    indian_stocks,
    us_stocks,
    nps,
    epf,
    loan,
    credits,
    debt,
    total_assets,
    wealth,
    total_wealth: wealth,
    daily_pnl,
    pnl_pct,
    asset_delta: Number.isFinite(rawAssetDelta) ? rawAssetDelta : 0
  };
}

export function isValidEodDbRow(row) {
  if (!row || !row.log_date) return false;
  const bd = row.breakdown || {};
  const catSum = Number((
    (Number(bd.savings) || 0) +
    (Number(bd.mutual_funds) || 0) +
    (Number(bd.indian_stocks) || 0) +
    (Number(bd.us_stocks) || 0) +
    (Number(bd.nps) || 0) +
    (Number(bd.epf) || 0)
  ).toFixed(2));
  const assets = Number(row.total_assets_inr) || 0;
  if (assets <= 0 || catSum <= 0) return false;
  if (Math.abs(assets - catSum) > 10) return false;
  // Guard against accidental single-category wipes (e.g. only NPS populated)
  if ((Number(bd.indian_stocks) || 0) + (Number(bd.mutual_funds) || 0) + (Number(bd.epf) || 0) <= 0) return false;
  return true;
}

export function mapDbPnlRowToLocalLog(l, prevRow = null) {
  return sanitizeEodLogRow(l, prevRow);
}

export function mapLocalLogToDbPnlRow(l, prev) {
  const clean = sanitizeEodLogRow(l);
  const prevAssets = prev ? (Number(prev.total_assets ?? prev.total_assets_inr ?? 0) || (Number(prev.wealth ?? 0) + Number(prev.debt ?? 0))) : clean.total_assets;
  return {
    log_date: clean.date,
    total_assets_inr: clean.total_assets,
    total_liabilities_inr: clean.debt,
    net_worth_inr: clean.wealth,
    daily_pnl_inr: Number((clean.daily_pnl || 0).toFixed(2)),
    pnl_percentage: Number((clean.pnl_pct || 0).toFixed(2)),
    asset_delta_inr: Number((l.asset_delta ?? (clean.total_assets - prevAssets)).toFixed(2)),
    wealth: clean.wealth,
    debt: clean.debt,
    breakdown: {
      savings: clean.savings,
      mutual_funds: clean.mutual_funds,
      indian_stocks: clean.indian_stocks,
      us_stocks: clean.us_stocks,
      nps: clean.nps,
      epf: clean.epf,
      loan: clean.loan,
      credits: clean.credits
    },
    hdfc: clean.hdfc,
    indusind: clean.indusind,
    idfc: clean.idfc,
    rbl: clean.rbl,
    sbi: clean.sbi,
    federal: clean.federal,
    savings: clean.savings,
    mutual_funds: clean.mutual_funds,
    indian_stocks: clean.indian_stocks,
    us_stocks: clean.us_stocks,
    nps: clean.nps,
    epf: clean.epf,
    loan: clean.loan,
    credits: clean.credits
  };
}

const MARKET_QTY_CATS = new Set(['in_stocks', 'us_stocks', 'mutual_funds', 'nps']);
const BUY_LIKE_TYPES = new Set(['BUY', 'SIP', 'DEPOSIT', 'BONUS', 'ALLOTMENT', 'RIGHTS', 'SWITCH_IN', 'REINVEST']);
const SELL_LIKE_TYPES = new Set(['SELL', 'REDEEM', 'WITHDRAW', 'SWITCH_OUT']);
const RATIO_CORP_ACTION_TYPES = new Set(['SPLIT', 'REVERSE_SPLIT', 'CONSOLIDATION', 'MERGER', 'DEMERGER']);

/**
 * Identify market holdings whose incoming cloud `supaHoldingsDelta` quantity drifted
 * away from their deduplicated transaction ledger (for example, an older instance
 * double-counting a transaction and writing corrupted quantities back to Supabase).
 */
export function findDriftedMarketHoldingIds(deltaHoldings = [], allTxs = [], previousById = new Map()) {
  if (!Array.isArray(deltaHoldings) || deltaHoldings.length === 0) return [];
  const txsByHolding = new Map();
  const seenTxIds = new Set();

  for (const tx of (allTxs || [])) {
    if (!tx?.holding_id) continue;
    const tid = tx.id !== undefined && tx.id !== null ? String(tx.id) : '';
    if (tid && seenTxIds.has(tid)) continue;
    if (tid) seenTxIds.add(tid);
    const hid = String(tx.holding_id);
    if (!txsByHolding.has(hid)) txsByHolding.set(hid, []);
    txsByHolding.get(hid).push(tx);
  }

  const drifted = [];
  for (const row of deltaHoldings) {
    if (!row?.id || !MARKET_QTY_CATS.has(row.category_id)) continue;
    const txs = txsByHolding.get(String(row.id)) || [];
    if (txs.length === 0) continue;

    let buyQty = 0;
    let sellQty = 0;
    let hasRatioCorpAction = false;
    for (const tx of txs) {
      const tp = String(tx.type || '').toUpperCase();
      if (RATIO_CORP_ACTION_TYPES.has(tp)) {
        hasRatioCorpAction = true;
      } else if (BUY_LIKE_TYPES.has(tp)) {
        buyQty += Math.abs(Number(tx.quantity) || 0);
      } else if (SELL_LIKE_TYPES.has(tp)) {
        sellQty += Math.abs(Number(tx.quantity) || 0);
      }
    }

    const rowQty = Number(row.quantity) || 0;
    if (hasRatioCorpAction) {
      const prev = previousById.get(String(row.id));
      if (prev && Math.abs((Number(prev.quantity) || 0) - rowQty) > 0.01) {
        drifted.push(row.id);
      }
      continue;
    }

    if (buyQty > 0) {
      const expectedQty = Math.max(0, buyQty - sellQty);
      if (Math.abs(expectedQty - rowQty) > 0.01) {
        drifted.push(row.id);
      }
    }
  }
  return drifted;
}

/**
 * Low-egress incremental reconciliation between RAM/disk snapshot and Supabase.
 * Works even when OFFLINE_CACHE_MODE="true" is active on cloud containers so stale
 * git-bundled snapshots catch up missed pnl_history rows, new transactions, and holding updates.
 */
export async function reconcileRecentCloudDelta({ force = false, maxAgeMs = 60000 } = {}) {
  const client = supabaseAdmin || supabase;
  if (!client) return { synced: false, pnlPulled: 0, txPulled: 0, holdingsUpdated: 0, liabilitiesUpdated: 0 };

  const now = Date.now();
  if (!force && _lastDeltaReconcileTs > 0 && (now - _lastDeltaReconcileTs < maxAgeMs)) {
    return { synced: false, skippedThrottle: true, pnlPulled: 0, txPulled: 0, holdingsUpdated: 0, liabilitiesUpdated: 0 };
  }
  if (_deltaReconcilePromise) return _deltaReconcilePromise;

  _deltaReconcilePromise = (async () => {
    let pnlPulled = 0;
    let txPulled = 0;
    let holdingsUpdated = 0;
    let liabilitiesUpdated = 0;
    let thisEarliestPulledTxDate = null;

    try {
      const todayStr = getTodayIST();
      const yesterdayStr = getYesterdayIST();

      // 1. Pull any newer pnl_history rows strictly past our latest cached/disk EOD log date
      const cachedPnl = await db.select('pnl_history').catch(() => []);
      let diskLogs = [];
      let hasDiskLogsFile = false;
      try {
        if (fs.existsSync(EOD_LOG_FILE)) {
          diskLogs = JSON.parse(fs.readFileSync(EOD_LOG_FILE, 'utf-8'));
          hasDiskLogsFile = Array.isArray(diskLogs);
        }
      } catch (_) {}

      let maxLocalPnlDate = '0000-00-00';
      for (const r of (cachedPnl || [])) {
        if (r?.log_date && r.log_date < todayStr && r.log_date > maxLocalPnlDate) maxLocalPnlDate = r.log_date;
      }
      for (const l of (hasDiskLogsFile ? diskLogs : [])) {
        if (l?.date && l.date < todayStr && l.date > maxLocalPnlDate) maxLocalPnlDate = l.date;
      }

      const lookbackStart = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
      const queryStart = maxLocalPnlDate < lookbackStart ? maxLocalPnlDate : lookbackStart;
      if (maxLocalPnlDate < yesterdayStr || queryStart < todayStr) {
        const { data: newerPnl, error: pnlErr } = await client
          .from('pnl_history')
          .select('*')
          .gte('log_date', queryStart)
          .lt('log_date', todayStr)
          .order('log_date', { ascending: true });

        if (!pnlErr && Array.isArray(newerPnl) && newerPnl.length > 0) {
          const pnlByDate = new Map((cachedPnl || []).map(r => [r.log_date, r]));
          const diskByDate = new Map((hasDiskLogsFile ? diskLogs : []).map(l => [l.date, l]));
          let validPulled = 0;

          for (const rawRow of newerPnl) {
            const sanitized = mapDbPnlRowToLocalLog(rawRow);
            const normalizedDb = mapLocalLogToDbPnlRow(sanitized, null);
            if (!isValidEodDbRow(normalizedDb)) continue;
            const existingDisk = diskByDate.get(rawRow.log_date);
            // Only overwrite existing disk log if missing OR the Supabase row has genuinely newer non-zero asset data
            if (!existingDisk || rawRow.log_date > maxLocalPnlDate) {
              pnlByDate.set(rawRow.log_date, { ...rawRow, ...normalizedDb });
              diskByDate.set(rawRow.log_date, sanitized);
              validPulled++;
            }
          }

          if (validPulled > 0) {
            const mergedPnl = [...pnlByDate.values()].sort((a, b) => (a.log_date || '').localeCompare(b.log_date || ''));
            if (Array.isArray(cachedPnl)) {
              cachedPnl.length = 0;
              cachedPnl.push(...mergedPnl.slice(-365));
            }
            if (hasDiskLogsFile) {
              const sortedDisk = [...diskByDate.values()].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
              const tmpDisk = `${EOD_LOG_FILE}.tmp.${process.pid}`;
              fs.writeFileSync(tmpDisk, JSON.stringify(sortedDisk, null, 2), 'utf-8');
              fs.renameSync(tmpDisk, EOD_LOG_FILE);
            }
            pnlPulled = validPulled;
          }
        }
      }

      // 2. Pull any newer transactions missing from RAM cache
      const cacheTxs = await db.select('transactions').catch(() => []);
      if (Array.isArray(cacheTxs)) {
        const { count: supaTxCount, error: txCountErr } = await client
          .from('transactions')
          .select('*', { count: 'exact', head: true });
        if (!txCountErr && supaTxCount !== null && supaTxCount > cacheTxs.length) {
          const maxCreatedAt = cacheTxs.reduce((m, t) => (t?.created_at && t.created_at > m ? t.created_at : m), '');
          let newRows = [];
          if (maxCreatedAt) {
            const { data } = await client
              .from('transactions')
              .select('*')
              .gt('created_at', maxCreatedAt)
              .order('created_at', { ascending: true });
            newRows = data || [];
          }
          const existingIds = new Set(cacheTxs.map(t => String(t.id)));
          const filteredNew = newRows.filter(r => !existingIds.has(String(r.id)));
          if (filteredNew.length === 0 && supaTxCount > cacheTxs.length) {
            // Paginated ID fallback when transactions were backdated with older created_at
            let from = 0;
            const batchSize = 1000;
            while (true) {
              const { data: batch, error: bErr } = await client.from('transactions').select('*').range(from, from + batchSize - 1);
              if (bErr || !batch || batch.length === 0) break;
              for (const r of batch) {
                if (!existingIds.has(String(r.id))) {
                  filteredNew.push(r);
                  existingIds.add(String(r.id));
                }
              }
              if (batch.length < batchSize) break;
              from += batchSize;
            }
          }
          if (filteredNew.length > 0) {
            const liveIds = new Set(cacheTxs.map(t => String(t.id)));
            const toPush = filteredNew.filter(r => !liveIds.has(String(r.id)));
            if (toPush.length > 0) {
              cacheTxs.push(...toPush);
              txPulled = toPush.length;
              const affectedHoldingIds = [...new Set(toPush.map(t => t.holding_id).filter(Boolean))];
              if (affectedHoldingIds.length > 0) {
                try {
                  const { recalculateHoldingState } = await import('./recalculator.js');
                  for (const hId of affectedHoldingIds) {
                    await recalculateHoldingState(hId).catch(() => {});
                  }
                } catch (_) {}
              }
              // Track earliest pulled past transaction date so EOD logs catch up backdated cloud trades immediately
              const earliestPulledPastDate = toPush
                .map(t => String(t?.date || '').slice(0, 10))
                .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < todayStr)
                .sort()[0];
              if (earliestPulledPastDate) {
                thisEarliestPulledTxDate = earliestPulledPastDate;
              }
            }
          }
        }
      }

      // 3. Pull any holdings & liabilities updated more recently in Supabase than local cache.
      // Use the oldest active holding updated_at (not global max) so updating one holding
      // (e.g. SAGILITY) never masks 5-day-stale quotes on all other holdings.
      const cacheHoldings = await db.select('holdings').catch(() => []);
      if (Array.isArray(cacheHoldings) && cacheHoldings.length > 0) {
        const activeUpds = cacheHoldings
          .filter(h => (Number(h.quantity) > 0 || h.category_id === 'bank' || h.category_id === 'epf') && h?.updated_at)
          .map(h => h.updated_at)
          .sort();
        const maxHUpdated = cacheHoldings.reduce((m, h) => (h?.updated_at && h.updated_at > m ? h.updated_at : m), '');
        const lastCompletedDay = getLastTradingDay(yesterdayStr, 'NSE');
        const hasStaleActiveHolding = activeUpds.length === 0 || activeUpds[0].slice(0, 10) < lastCompletedDay;
        let supaHoldingsDelta = [];
        if (hasStaleActiveHolding && activeUpds.length > 0) {
          const { data } = await client.from('holdings').select('*').gte('updated_at', activeUpds[0]);
          supaHoldingsDelta = data || [];
        } else if (maxHUpdated) {
          const { data } = await client.from('holdings').select('*').gt('updated_at', maxHUpdated);
          supaHoldingsDelta = data || [];
        }
        const byId = new Map(cacheHoldings.map(h => [String(h.id), h]));
        const previousById = new Map();
        for (const row of supaHoldingsDelta) {
          const existing = byId.get(String(row.id));
          if (existing && existing.updated_at && row.updated_at && row.updated_at <= existing.updated_at) {
            continue;
          }
          if (existing && !previousById.has(String(row.id))) {
            previousById.set(String(row.id), { quantity: existing.quantity });
          }
          if (existing) {
            Object.assign(existing, row);
          } else {
            cacheHoldings.push(row);
          }
          if (row.symbol && Number(row.current_price) > 0) {
            const sym = row.symbol;
            const cur = Number(row.current_price) || 0;
            const nse = Number(row.nse_price) || 0;
            const bse = Number(row.bse_price) || 0;
            const best = row.category_id === 'in_stocks' ? Math.max(cur, nse, bse) : cur;
            liveQuoteCache.set(sym, {
              ...(liveQuoteCache.get(sym) || {}),
              price: best > 0 ? best : cur,
              nse_price: nse,
              bse_price: bse,
              dayChange: row.day_change !== undefined ? Number(row.day_change) : 0,
              dayChangePct: row.day_change_pct !== undefined ? Number(row.day_change_pct) : 0,
              quoteDate: row.quote_date || null
            });
          }
          holdingsUpdated++;
        }

        const driftedHoldingIds = findDriftedMarketHoldingIds(supaHoldingsDelta, cacheTxs, previousById);
        if (driftedHoldingIds.length > 0) {
          try {
            const { recalculateHoldingState } = await import('./recalculator.js');
            for (const hId of driftedHoldingIds) {
              await recalculateHoldingState(hId).catch(() => {});
            }
            console.warn(`[Cloud Delta Sync] Detected cloud qty drift on ${driftedHoldingIds.length} holding(s); healed via canonical FIFO.`);
          } catch (_) {}
        }
      }

      const cacheLiabilities = await db.select('liabilities').catch(() => []);
      if (Array.isArray(cacheLiabilities) && cacheLiabilities.length > 0) {
        const maxLUpdated = cacheLiabilities.reduce((m, l) => (l?.updated_at && l.updated_at > m ? l.updated_at : m), '');
        if (maxLUpdated) {
          const { data: supaLiabDelta } = await client.from('liabilities').select('*').gt('updated_at', maxLUpdated);
          const lById = new Map(cacheLiabilities.map(l => [String(l.id), l]));
          for (const row of (supaLiabDelta || [])) {
            const existing = lById.get(String(row.id));
            if (existing) Object.assign(existing, row);
            else cacheLiabilities.push(row);
            liabilitiesUpdated++;
          }
        }
      }

      if (pnlPulled > 0 || txPulled > 0 || holdingsUpdated > 0 || liabilitiesUpdated > 0) {
        db.saveCacheSnapshotToDisk();
        invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false, includeBenchmark: false });
        console.log(`[Cloud Delta Sync] Pulled pnl=${pnlPulled}, tx=${txPulled}, holdings=${holdingsUpdated}, liabilities=${liabilitiesUpdated}.`);
        if (thisEarliestPulledTxDate) {
          const yesterdayStr = getYesterdayIST();
          const gapDays = Math.round((Date.parse(`${yesterdayStr}T00:00:00Z`) - Date.parse(`${thisEarliestPulledTxDate}T00:00:00Z`)) / 86400000);
          if (gapDays >= 0 && gapDays <= 45) {
            await rebuildRecentEodFromDate({ fromDate: thisEarliestPulledTxDate, targetEndDate: yesterdayStr, maxDays: 46 }).catch(() => {});
          }
        }
      }

      _lastDeltaReconcileTs = Date.now();
      return {
        synced: pnlPulled > 0 || txPulled > 0 || holdingsUpdated > 0 || liabilitiesUpdated > 0,
        pnlPulled,
        txPulled,
        holdingsUpdated,
        liabilitiesUpdated
      };
    } catch (err) {
      console.warn('[Cloud Delta Sync] Warning:', err.message);
      return { synced: false, error: err.message, pnlPulled, txPulled, holdingsUpdated, liabilitiesUpdated };
    }
  })().finally(() => {
    _deltaReconcilePromise = null;
  });

  return _deltaReconcilePromise;
}

async function fetchYahoo1MoCloses(ticker, tz = 'UTC') {
  const map = {};
  const splitDates = new Set();
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=2mo&events=splits`;
    const res = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 5000 });
    const result = res.data?.chart?.result?.[0];
    if (result?.timestamp) {
      const timestamps = result.timestamp;
      const quote = result.indicators?.quote?.[0] || {};
      const adjclose = result.indicators?.adjclose?.[0]?.adjclose || quote.close || [];
      const splits = result.events?.splits || {};
      Object.values(splits).forEach(s => {
        if (s?.date) {
          splitDates.add(new Date(s.date * 1000).toLocaleDateString('en-CA', { timeZone: tz }));
        }
      });
      let lastValid = 0;
      timestamps.forEach((t, idx) => {
        const dStr = new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: tz });
        let val = quote.close?.[idx] ?? adjclose?.[idx];
        if (val !== null && val !== undefined && !isNaN(val) && val > 0) {
          lastValid = Number(Number(val).toFixed(4));
        }
        if (lastValid > 0) {
          map[dStr] = Number(lastValid.toFixed(4));
        }
      });
      if (result.meta?.regularMarketPrice > 0 && result.meta?.regularMarketTime) {
        const metaDate = new Date(result.meta.regularMarketTime * 1000).toLocaleDateString('en-CA', { timeZone: tz });
        if (!map[metaDate]) {
          map[metaDate] = Number(Number(result.meta.regularMarketPrice).toFixed(4));
        }
      }
    }
  } catch (_) {}
  return { map, splitDates };
}

async function fetchMfapiRecentNavs(amfiCode, minDate) {
  const map = {};
  try {
    const res = await axios.get(`https://api.mfapi.in/mf/${encodeURIComponent(amfiCode)}`, { timeout: 5000 });
    const entries = res.data?.data;
    if (Array.isArray(entries)) {
      for (const row of entries.slice(0, 60)) {
        const parts = String(row.date || '').split('-');
        if (parts.length !== 3) continue;
        const iso = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        const nav = parseFloat(row.nav);
        if (iso >= minDate && Number.isFinite(nav) && nav > 0) {
          map[iso] = nav;
        }
      }
    }
  } catch (_) {}
  return map;
}

/**
 * Lightweight in-process recent EOD synthesizer (<= 21 days gap).
 * Runs safely inside both 512MB Cloud containers and local servers with ~2s latency and ~5MB RAM,
 * eliminating multi-day Calendar flatlines when CI/CD cron or local workstation was offline.
 */
export async function synthesizeRecentMissedEodLogs(opts = {}) {
  return rebuildRecentEodFromDate({ ...opts, overwriteExisting: false });
}

/**
 * Market-aware in-process EOD rebuilder for past-dated mutations OR missed multi-day gaps.
 * Replays ALL 8 categories (in_stocks, us_stocks, mutual_funds, nps, bank, epf, loans, credit_cards)
 * from `fromDate` (inclusive) through `targetEndDate` (default yesterday IST), safely honoring
 * half-adjusted corporate-action guards and deduplicating transactions by id.
 */
export async function rebuildRecentEodFromDate(opts = {}) {
  if (_synthInFlightPromise) {
    await _synthInFlightPromise;
  }
  _synthInFlightPromise = _runRebuildRecentEodFromDate(opts).finally(() => {
    _synthInFlightPromise = null;
  });
  return _synthInFlightPromise;
}

async function _runRebuildRecentEodFromDate({ fromDate = null, targetEndDate = getYesterdayIST(), maxDays = 46, overwriteExisting = true } = {}) {
  const todayStr = getTodayIST();
  const cappedEndDate = targetEndDate >= todayStr ? getYesterdayIST() : targetEndDate;
  if (!cappedEndDate || cappedEndDate < '2000-01-01') return { synthesized: 0 };

  const [holdings, allTxsRaw, allLiabilities, cachedPnl] = await Promise.all([
    db.select('holdings'),
    db.select('transactions'),
    db.select('liabilities'),
    db.select('pnl_history').catch(() => [])
  ]);

  // Deduplicate transactions by id
  const seenTxIds = new Set();
  const allTxs = [];
  for (const t of (allTxsRaw || [])) {
    if (t?.id) {
      const k = String(t.id);
      if (seenTxIds.has(k)) continue;
      seenTxIds.add(k);
    }
    allTxs.push(t);
  }

  let diskLogs = [];
  let hasDiskFile = false;
  try {
    if (fs.existsSync(EOD_LOG_FILE)) {
      diskLogs = JSON.parse(fs.readFileSync(EOD_LOG_FILE, 'utf-8'));
      hasDiskFile = Array.isArray(diskLogs);
    }
  } catch (_) {}

  const combinedLogsMap = new Map();
  for (const r of (cachedPnl || [])) {
    if (r?.log_date && r.log_date < todayStr) combinedLogsMap.set(r.log_date, mapDbPnlRowToLocalLog(r));
  }
  for (const l of (hasDiskFile ? diskLogs : [])) {
    if (l?.date && l.date < todayStr) combinedLogsMap.set(l.date, l);
  }

  const sortedExisting = [...combinedLogsMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (sortedExisting.length === 0) return { synthesized: 0, latestLogDate: null };

  // Anchor row: the day strictly BEFORE `fromDate` when rebuilding from a past date,
  // or the latest existing row when filling forward gaps only.
  let anchorLog = null;
  if (overwriteExisting && fromDate) {
    const cleanFrom = String(fromDate).slice(0, 10);
    anchorLog = sortedExisting.filter(l => l.date < cleanFrom).at(-1) || null;
  } else {
    anchorLog = sortedExisting[sortedExisting.length - 1];
  }
  if (!anchorLog || anchorLog.date >= cappedEndDate) {
    return { synthesized: 0, latestLogDate: sortedExisting[sortedExisting.length - 1]?.date || null };
  }

  const gapDays = Math.round((Date.parse(`${cappedEndDate}T00:00:00Z`) - Date.parse(`${anchorLog.date}T00:00:00Z`)) / 86400000);
  if (gapDays <= 0 || gapDays > maxDays) {
    return { synthesized: 0, latestLogDate: anchorLog.date, gapDays };
  }

  // Sort transactions chronologically and replay quantities up to anchorLog.date
  const sortedTxs = [...allTxs].sort((a, b) => {
    const dDiff = (a.date || '').localeCompare(b.date || '');
    return dDiff !== 0 ? dDiff : (a.created_at || '').localeCompare(b.created_at || '');
  });

  const holdingQty = {};
  (holdings || []).forEach(h => { holdingQty[h.id] = 0; });
  for (const tx of sortedTxs) {
    if (!tx.date || tx.date > anchorLog.date) continue;
    const qty = Number(tx.quantity) || 0;
    const type = (tx.type || 'BUY').toUpperCase();
    if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'BONUS', 'SPLIT', 'DEMERGER', 'MERGER', 'SWAP', 'RIGHTS', 'ALLOTMENT'].includes(type)) {
      holdingQty[tx.holding_id] = (holdingQty[tx.holding_id] || 0) + qty;
    } else if (['SELL', 'REDEEM', 'REDEMPTION', 'WITHDRAWAL'].includes(type)) {
      holdingQty[tx.holding_id] = Math.max(0, (holdingQty[tx.holding_id] || 0) - qty);
    }
  }

  const txsByDate = new Map();
  for (const t of sortedTxs) {
    if (!t.date || t.date <= anchorLog.date || t.date > cappedEndDate) continue;
    const arr = txsByDate.get(t.date) || [];
    arr.push(t);
    txsByDate.set(t.date, arr);
  }

  // Identify only holdings active during [anchorLog.date, cappedEndDate]
  const activeOrTransactedIds = new Set();
  for (const h of (holdings || [])) {
    if ((holdingQty[h.id] || 0) > 0.005 || Number(h.quantity) > 0.005) activeOrTransactedIds.add(h.id);
  }
  for (const list of txsByDate.values()) {
    for (const t of list) if (t.holding_id) activeOrTransactedIds.add(t.holding_id);
  }

  const activeHoldings = (holdings || []).filter(h => activeOrTransactedIds.has(h.id));
  const historyMap = getHistoricalPricesMap() || {};
  const recentPrices = {};
  for (const h of activeHoldings) {
    const clean = String(h.symbol || '').replace(/\.(NS|BO)$/i, '');
    const cachedSeries = historyMap[h.symbol] || historyMap[clean] || historyMap[`${clean}.NS`] || historyMap[`${clean}.BO`] || {};
    recentPrices[h.symbol] = {};
    for (const [d, p] of Object.entries(cachedSeries)) {
      if (d >= anchorLog.date && p > 0) recentPrices[h.symbol][d] = p;
    }
  }

  // Fetch recent FX (persisting missing weekday closes atomically)
  const fxFetch = await fetchYahoo1MoCloses('INR=X', 'UTC');
  const fxSeries = fxFetch.map || {};
  if (Object.keys(fxSeries).length > 0) {
    const maxFxDay = getLastTradingDay(cappedEndDate, 'NYSE');
    const safeFxBatch = {};
    for (const [d, r] of Object.entries(fxSeries)) {
      if (d <= maxFxDay && r > 50) safeFxBatch[d] = r;
    }
    recordDailyFxRatesBatch(safeFxBatch);
  }
  const persistedFxMap = getHistoricalFxRatesMap() || {};
  const mergedFxSeries = { ...persistedFxMap, ...fxSeries };
  const fallbackFx = (await fetchFxRate().catch(() => 0)) || Object.values(mergedFxSeries).at(-1) || 1.0;

  const equityHoldings = activeHoldings.filter(h => h.category_id === 'in_stocks' || h.category_id === 'us_stocks');
  const CONCURRENCY = 12;
  for (let i = 0; i < equityHoldings.length; i += CONCURRENCY) {
    const batch = equityHoldings.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map(async (h) => {
      const clean = String(h.symbol || '').replace(/\.(NS|BO)$/i, '');
      const storedSeries = historyMap[h.symbol] || historyMap[clean] || historyMap[`${clean}.NS`] || historyMap[`${clean}.BO`] || {};
      if (h.category_id === 'us_stocks') {
        const { map, splitDates } = await fetchYahoo1MoCloses(h.symbol, 'America/New_York');
        const blocked = detectHalfAdjustedDates(map, storedSeries, splitDates);
        for (const [dStr, p] of Object.entries(map)) {
          if (blocked.has(dStr)) continue;
          if (p > 0) recentPrices[h.symbol][dStr] = Number(p.toFixed(2));
        }
        return;
      }
      const isSwan = clean === 'SWANENERGY';
      const [nseRes, bseRes] = await Promise.all([
        isSwan ? Promise.resolve({ map: {}, splitDates: new Set() }) : fetchYahoo1MoCloses(`${clean}.NS`, 'Asia/Kolkata'),
        fetchYahoo1MoCloses(isSwan ? '503310.BO' : `${clean}.BO`, 'Asia/Kolkata')
      ]);
      const nseMap = nseRes.map || {};
      const bseMap = bseRes.map || {};
      const splitDates = new Set([...(nseRes.splitDates || []), ...(bseRes.splitDates || [])]);
      const rawCombined = {};
      const combinedDates = new Set([...Object.keys(nseMap), ...Object.keys(bseMap)]);
      for (const dStr of combinedDates) {
        const pN = nseMap[dStr] || 0;
        const pB = bseMap[dStr] || 0;
        let chosen = 0;
        if (pN > 0 && pB > 0) {
          chosen = (Math.abs(pN - pB) / Math.min(pN, pB) <= 0.15) ? Math.max(pN, pB) : pN;
        } else {
          chosen = pN > 0 ? pN : pB;
        }
        if (chosen > 0) rawCombined[dStr] = Number(chosen.toFixed(2));
      }
      const blocked = detectHalfAdjustedDates(rawCombined, storedSeries, splitDates);
      if (blocked.size > 0) {
        console.warn(`[EOD Rebuild] Guarded ${h.symbol} against partial upstream back-adjustment (${blocked.size} date(s)).`);
      }
      for (const [dStr, p] of Object.entries(rawCombined)) {
        if (blocked.has(dStr)) continue;
        recentPrices[h.symbol][dStr] = p;
      }
    }));
  }

  const mfHoldings = activeHoldings.filter(h => h.category_id === 'mutual_funds' && h.symbol);
  for (let i = 0; i < mfHoldings.length; i += CONCURRENCY) {
    const batch = mfHoldings.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map(async (h) => {
      const amfiMatch = String(h.symbol).match(/(\d{5,7})/);
      if (!amfiMatch) return;
      const map = await fetchMfapiRecentNavs(amfiMatch[1], anchorLog.date);
      if (Object.keys(map).length > 0) recentPrices[h.symbol] = { ...(recentPrices[h.symbol] || {}), ...map };
    }));
  }

  const npsHoldings = activeHoldings.filter(h => h.category_id === 'nps' && h.symbol);
  if (npsHoldings.length > 0) {
    try {
      const heldNpsCodes = npsHoldings.map(h => h.symbol);
      const client = supabaseAdmin || supabase;
      const { data: npsRows } = await client
        .from('nps_daily_navs')
        .select('scheme_code, nav_date, nav')
        .in('scheme_code', heldNpsCodes)
        .gte('nav_date', anchorLog.date);
      for (const row of (npsRows || [])) {
        recentPrices[row.scheme_code] = recentPrices[row.scheme_code] || {};
        if (Number(row.nav) > 0) recentPrices[row.scheme_code][row.nav_date] = Number(row.nav);
      }
    } catch (_) {}
  }

  const hMap = Object.fromEntries((holdings || []).map(h => [h.id, h]));
  const lMap = Object.fromEntries((allLiabilities || []).map(l => [l.id, l]));

  let curHdfc = Number(anchorLog.hdfc || 0);
  let curIndusind = Number(anchorLog.indusind || 0);
  let curIdfc = Number(anchorLog.idfc || 0);
  let curRbl = Number(anchorLog.rbl || 0);
  let curSbi = Number(anchorLog.sbi || 0);
  let curFederal = Number(anchorLog.federal || 0);
  let curEpf = Number(anchorLog.epf || 0);
  let curLoan = Number(anchorLog.loan || 0);
  let curCredits = Number(anchorLog.credits || 0);

  let prevLog = { ...anchorLog };
  const createdLogs = [];
  let curDate = new Date(`${anchorLog.date}T00:00:00Z`);
  const endD = new Date(`${cappedEndDate}T00:00:00Z`);

  while (true) {
    curDate.setUTCDate(curDate.getUTCDate() + 1);
    if (curDate > endD) break;
    const dateStr = curDate.toISOString().slice(0, 10);

    const isNseOpen = isTradingDay(dateStr, 'NSE');
    const isNyseOpen = isTradingDay(dateStr, 'NYSE');
    const isMarketClosed = !isNseOpen && !isNyseOpen;

    const fxDates = Object.keys(mergedFxSeries).filter(k => k <= dateStr && mergedFxSeries[k] > 0).sort();
    const fx = mergedFxSeries[dateStr] || (fxDates.length > 0 ? mergedFxSeries[fxDates[fxDates.length - 1]] : fallbackFx);

    const dayTxs = txsByDate.get(dateStr) || [];
    for (const t of dayTxs) {
      const amt = Number(t.total_amount) || Number(t.price) || 0;
      const type = (t.type || '').toUpperCase();
      const isPositive = ['OPENING_BALANCE', 'DEPOSIT', 'CREDIT', 'CONTRIBUTION', 'INTEREST', 'BUY'].includes(type);
      const isNegative = ['WITHDRAWAL', 'DEBIT', 'SELL'].includes(type);
      const isDebtIncr = ['OPENING_BALANCE', 'BORROW', 'DISBURSEMENT', 'CHARGE', 'EXPENSE', 'TAKE', 'BUY', 'DEBIT'].includes(type);
      const isDebtDecr = ['EMI_PAYMENT', 'PREPAYMENT', 'PAYMENT', 'REPAYMENT', 'PAY', 'SELL', 'CREDIT'].includes(type);

      const h = hMap[t.holding_id];
      if (h) {
        if (h.category_id === 'epf') {
          if (isPositive) curEpf += amt; else if (isNegative) curEpf -= amt;
        } else if (h.category_id === 'bank') {
          const sym = (h.symbol || h.name || '').toUpperCase();
          if (sym.includes('HDFC')) { if (isPositive) curHdfc += amt; else if (isNegative) curHdfc -= amt; }
          else if (sym.includes('INDUSIND')) { if (isPositive) curIndusind += amt; else if (isNegative) curIndusind -= amt; }
          else if (sym.includes('IDFC')) { if (isPositive) curIdfc += amt; else if (isNegative) curIdfc -= amt; }
          else if (sym.includes('RBL')) { if (isPositive) curRbl += amt; else if (isNegative) curRbl -= amt; }
          else if (sym.includes('SBI')) { if (isPositive) curSbi += amt; else if (isNegative) curSbi -= amt; }
          else if (sym.includes('FEDERAL')) { if (isPositive) curFederal += amt; else if (isNegative) curFederal -= amt; }
        } else if (['in_stocks', 'us_stocks', 'mutual_funds', 'nps'].includes(h.category_id)) {
          const qty = Number(t.quantity) || 0;
          if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'BONUS', 'SPLIT', 'DEMERGER', 'MERGER', 'SWAP', 'RIGHTS', 'ALLOTMENT'].includes(type)) {
            holdingQty[t.holding_id] = (holdingQty[t.holding_id] || 0) + qty;
          } else if (['SELL', 'REDEEM', 'REDEMPTION', 'WITHDRAWAL'].includes(type)) {
            holdingQty[t.holding_id] = Math.max(0, (holdingQty[t.holding_id] || 0) - qty);
          }
        }
      }

      if (t.liability_id) {
        const l = lMap[t.liability_id];
        const isLoan = l?.category_id === 'loans' || (l?.name || '').toLowerCase().includes('loan');
        if (isLoan) {
          if (isDebtIncr) curLoan += amt; else if (isDebtDecr) curLoan -= amt;
        } else {
          if (isDebtIncr) curCredits += amt; else if (isDebtDecr) curCredits -= amt;
        }
      }
    }

    const curSavings = Number((curHdfc + curIndusind + curIdfc + curRbl + curSbi + curFederal).toFixed(2));
    const curDebt = Number((curLoan + curCredits).toFixed(2));

    let inVal = prevLog.indian_stocks || 0;
    let usVal = prevLog.us_stocks || 0;
    let mfVal = prevLog.mutual_funds || 0;
    let npsVal = prevLog.nps || 0;

    if (!isMarketClosed || dayTxs.length > 0) {
      const priceMap = {};
      for (const h of activeHoldings) {
        const pObj = recentPrices[h.symbol] || {};
        let p = pObj[dateStr];
        if (!p || isNaN(p) || p <= 0) {
          const prevDates = Object.keys(pObj).filter(k => k < dateStr && pObj[k] > 0).sort();
          p = prevDates.length > 0 ? pObj[prevDates[prevDates.length - 1]] : resolveHoldingPrice(h);
        }
        priceMap[h.symbol] = p;
      }
      const historicalHoldings = activeHoldings.map(h => {
        let q = Math.max(0, holdingQty[h.id] || 0);
        if (q < 0.005) q = 0;
        return { ...h, quantity: q };
      });
      const valuation = computePortfolioValuation(historicalHoldings, [], priceMap, fx);
      if (isNseOpen || dayTxs.some(t => ['in_stocks', 'mutual_funds', 'nps'].includes(hMap[t.holding_id]?.category_id))) {
        inVal = valuation.indian_stocks;
        mfVal = valuation.mutual_funds;
        npsVal = valuation.nps;
      }
      if (isNyseOpen || dayTxs.some(t => hMap[t.holding_id]?.category_id === 'us_stocks')) {
        usVal = valuation.us_stocks;
      }
    }

    const totalAssets = Number((curSavings + curEpf + mfVal + inVal + usVal + npsVal).toFixed(2));
    const wealth = Number((totalAssets - curDebt).toFixed(2));
    const prevWealth = Number((prevLog.total_wealth ?? prevLog.wealth ?? wealth).toFixed(2));
    const prevAssets = Number((prevLog.total_assets ?? totalAssets).toFixed(2));
    const rawDelta = Number((wealth - prevWealth).toFixed(2));
    const dailyPnl = (isMarketClosed && dayTxs.length === 0) ? 0 : rawDelta;
    const pnlPct = (dailyPnl !== 0 && prevWealth > 0) ? Number(((dailyPnl / prevWealth) * 100).toFixed(2)) : 0;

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
      total_wealth: wealth,
      daily_pnl: dailyPnl,
      pnl_pct: pnlPct,
      asset_delta: (dailyPnl === 0 && isMarketClosed && dayTxs.length === 0) ? 0 : Number((totalAssets - prevAssets).toFixed(2))
    };

    createdLogs.push({ log: newLog, prev: prevLog });
    prevLog = newLog;
  }

  if (createdLogs.length === 0) return { synthesized: 0, latestLogDate: anchorLog.date };

  // Persist into RAM dbCache, local portfolio_eod_logs.json (if present), and Supabase pnl_history
  const dbRowsToUpsert = createdLogs
    .map(({ log, prev }) => mapLocalLogToDbPnlRow(log, prev))
    .filter(isValidEodDbRow);

  if (dbRowsToUpsert.length === 0) {
    console.warn('[EOD Rebuild] Aborted persisting rows due to sanity invariant failure.');
    return { synthesized: 0, latestLogDate: anchorLog.date };
  }

  if (Array.isArray(cachedPnl)) {
    const byDate = new Map(cachedPnl.map(r => [r.log_date, r]));
    for (const row of dbRowsToUpsert) byDate.set(row.log_date, row);
    const merged = [...byDate.values()].sort((a, b) => a.log_date.localeCompare(b.log_date));
    cachedPnl.length = 0;
    cachedPnl.push(...merged.slice(-365));
  }

  if (hasDiskFile) {
    try {
      const byDate = new Map(diskLogs.map(l => [l.date, l]));
      for (const { log } of createdLogs) byDate.set(log.date, sanitizeEodLogRow(log));
      const sortedDisk = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
      const tmpDisk = `${EOD_LOG_FILE}.tmp.${process.pid}`;
      fs.writeFileSync(tmpDisk, JSON.stringify(sortedDisk, null, 2), 'utf-8');
      fs.renameSync(tmpDisk, EOD_LOG_FILE);
    } catch (_) {}
  }

  db.saveCacheSnapshotToDisk();
  try {
    const client = supabaseAdmin || supabase;
    if (client) {
      const { error } = await client.from('pnl_history').upsert(dbRowsToUpsert, { onConflict: 'log_date' });
      if (error) console.warn('[EOD Rebuild] Supabase pnl_history upsert warning:', error.message);
    }
  } catch (err) {
    console.warn('[EOD Rebuild] Supabase upsert warning:', err.message);
  }

  invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false });
  console.log(`[EOD Rebuild] Synchronized ${createdLogs.length} day(s) in-process (${createdLogs[0].log.date}..${createdLogs[createdLogs.length - 1].log.date}).`);

  return {
    synthesized: createdLogs.length,
    fromDate: createdLogs[0].log.date,
    toDate: createdLogs[createdLogs.length - 1].log.date
  };
}

/**
 * Check if the latest recorded EOD log is behind the last completed trading day and trigger a catch-up rebuild if needed.
 * Returns an object with status information.
 */
export async function checkAndTriggerMissedEodRebuild(options = {}) {
  const waitForCompletion = !!options.waitForCompletion;
  const yesterdayIST = getYesterdayIST();
  const lastCompletedTradingDay = getLastTradingDay(yesterdayIST, 'NSE');

  // Step 1: Pull any newer pnl_history / holdings / transaction deltas from Supabase first
  await reconcileRecentCloudDelta({ force: !!options.force }).catch(() => {});

  const resolveLatestLogDate = async () => {
    const todayIST = getTodayIST();
    let latest = null;
    if (fs.existsSync(EOD_LOG_FILE)) {
      try {
        const logs = JSON.parse(fs.readFileSync(EOD_LOG_FILE, 'utf-8'));
        if (Array.isArray(logs) && logs.length > 0) {
          latest = logs.reduce((acc, log) => {
            const d = String(log?.date || '');
            return d && d < todayIST && (!acc || d > acc) ? d : acc;
          }, null);
        }
      } catch (err) {
        console.warn('[EOD Check] Failed to parse portfolio_eod_logs.json:', err.message);
      }
    }
    try {
      const rows = await db.select('pnl_history');
      if (Array.isArray(rows) && rows.length > 0) {
        for (const r of rows) {
          const d = String(r?.log_date || '');
          if (d && d < todayIST && (!latest || d > latest)) {
            latest = d;
          }
        }
      }
    } catch (err) {
      console.warn('[EOD Check] Failed to fetch pnl_history:', err.message);
    }
    return latest;
  };

  let latestLogDate = await resolveLatestLogDate();

  // Check against yesterdayIST as well (so completed weekends/holidays don't stay bridge-only either)
  const targetCheckDate = yesterdayIST > lastCompletedTradingDay ? lastCompletedTradingDay : yesterdayIST;
  const needed = !!(latestLogDate && latestLogDate < targetCheckDate);
  const result = {
    needed,
    latestLogDate,
    lastCompletedTradingDay,
    rebuilt: false,
    triggeredAsync: false
  };

  if (!needed) {
    return result;
  }

  const gapDays = Math.round((Date.parse(`${yesterdayIST}T00:00:00Z`) - Date.parse(`${latestLogDate}T00:00:00Z`)) / 86400000);

  // Fast in-process catch-up for up to 21 missed days (runs safely on BOTH Cloud Render & Local without heavy forks)
  if (gapDays > 0 && gapDays <= 21) {
    try {
      const synth = await synthesizeRecentMissedEodLogs({ targetEndDate: yesterdayIST, maxDays: 21 });
      if (synth?.synthesized > 0) {
        result.rebuilt = true;
        result.synthesized = synth.synthesized;
        result.latestLogDate = synth.toDate;
        return result;
      }
    } catch (synthErr) {
      console.warn('[EOD Check] In-process synthesis warning:', synthErr.message);
    }
  }

  // Prevent spawning heavy child processes on memory-constrained cloud containers (e.g. Render 512MB RAM)
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    console.log(`[EOD Check] Cloud container detected (${latestLogDate} < ${lastCompletedTradingDay}). Child fork bypassed after in-process check.`);
    result.skippedCloud = true;
    return result;
  }

  // Trigger rebuild via the background script for >21-day backfills (local developer environments only)
  try {
    const scriptPath = path.join(process.cwd(), 'scripts', 'rebuild_portfolio_eod.mjs');
    if (waitForCompletion) {
      const child = fork(scriptPath, ['--incremental'], { stdio: 'inherit' });
      await new Promise((resolve, reject) => {
        child.on('exit', (code) => {
          if (code === 0) {
            invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false });
            result.rebuilt = true;
            resolve();
          } else {
            reject(new Error(`Rebuild script exited with code ${code}`));
          }
        });
        child.on('error', reject);
      });
    } else {
      const child = fork(scriptPath, ['--incremental'], { detached: true, stdio: 'ignore' });
      child.on('exit', (code) => {
        if (code === 0) {
          invalidateAllPortfolioCaches({ includeTransactions: false, includeBuyAnalysis: false, includeStockIntelligence: false });
        }
      });
      child.unref();
      result.triggeredAsync = true;
    }
  } catch (err) {
    console.warn('[EOD Check] Failed to trigger rebuild script:', err.message);
  }

  return result;
}
