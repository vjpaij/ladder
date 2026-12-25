import express from 'express';
import { getEodLogs as _getCalendarEodLogs } from './calendar.js';
import fs from 'fs';
import path from 'path';
import db from '../db.js';
import { supabase } from '../supabaseClient.js';
import { fetchFxRate, liveQuoteCache, resolveHoldingPrice, buildCanonicalLivePriceMap } from '../services/priceEngine.js';
import { getHistoricalFxRate, getPersistedRate } from '../services/fxRateStore.js';
import { getHistoricalPricesMap } from '../services/historicalPriceStore.js';
import { calculateXirr, calculateAbsoluteReturn } from '../services/xirrCalculator.js';
import { computeHoldingValueINR, computePortfolioValuation } from '../services/portfolioCalculator.js';
import { getTodayIST, getYesterdayIST, getLastTradingDay, isAnyMarketOpen, isIndianMarketOpen, isUsMarketOpen, isTradingDay, getAssetSessionStatus } from '../services/marketCalendar.js';
import { checkAndTriggerMissedEodRebuild, sanitizeEodLogRow } from '../services/eodSync.js';
import { authenticateToken } from '../middleware/auth.js';
import { computeCanonicalPortfolioSnapshot } from '../services/canonicalPortfolioEngine.js';
import { registerCacheInvalidator } from '../services/cacheCoordinator.js';
import { formatCleanQuoteDate } from '../services/priceEngine.js';

const router = express.Router();

// Clean display name mapping
const DISPLAY_NAMES = {
  'in_stocks': 'Indian Equity',
  'us_stocks': 'US Equity',
  'mutual_funds': 'Mutual Funds',
  'nps': 'NPS',
  'bank': 'Bank Accounts',
  'epf': 'EPF',
  'loans': 'Loan',
  'credit_cards': 'Credit Card'
};

// --- Summary API Cache (5m active hours / 15m off-hours TTL) ------------------
let _summaryCache = null;
let _summaryCacheExpiry = 0;
let _summaryInFlightPromise = null;
let _summaryInFlightForce = false;
const SUMMARY_CACHE_TTL_MS = 60 * 1000;

export function invalidateSummaryCache() {
  _summaryCache = null;
  _summaryCacheExpiry = 0;
  _summaryInFlightPromise = null;
  _summaryInFlightForce = false;
}

registerCacheInvalidator('summary', invalidateSummaryCache);

export async function computeSummaryPayload(options = {}) {
  const forceRefresh = options.forceRefresh === true;
  const nowMs = Date.now();
  if (!forceRefresh && _summaryCache && nowMs < _summaryCacheExpiry) {
    return _summaryCache;
  }
  if (_summaryInFlightPromise && (!forceRefresh || _summaryInFlightForce)) {
    return _summaryInFlightPromise;
  }

  _summaryInFlightForce = forceRefresh;
  _summaryInFlightPromise = (async () => {
    try {
      const snapshot = await computeCanonicalPortfolioSnapshot({ forceRefresh });
      const {
        formattedHoldings,
        rawHoldings: holdings,
        categories,
        liabilities,
        transactions: txs,
        dividends,
        fxRate,
        effectiveUsFx,
        canonicalPriceMap,
        eodLogs
      } = snapshot;

    const catMap = {};
    categories.forEach(c => catMap[c.id] = c);
    const holdingById = new Map((holdings || []).map(h => [String(h.id), h]));
    const formattedById = new Map((formattedHoldings || []).map(h => [String(h.id), h]));

    let totalInvestedINR = 0;
    let totalInvestedUSD = 0;   // raw USD invested (for correct USD display)
    let totalRealizedPnlINR = 0;
    let totalRealizedPnlUSD = 0;

    // Fetch dividends — use correct field: amount_inr (not total_amount)
    const divMap = {}; // holding_id -> total dividends INR
    const divCashflows = [];
    dividends.forEach(d => {
      const h = holdingById.get(String(d.holding_id));
      const amtINR = Number(d.amount_inr) || 0;
      if (!divMap[d.holding_id]) divMap[d.holding_id] = 0;
      divMap[d.holding_id] += amtINR;
      divCashflows.push({ date: d.ex_date || d.payment_date, amount: amtINR, category_id: h ? h.category_id : null });
    });

    // Canonical valuation calculation using the single source of truth engine with Weekend/Holiday Invariance
    const todayStr = getTodayIST();
    const usStocksStatus = getAssetSessionStatus('us_stocks', todayStr);
    const inStocksStatus = getAssetSessionStatus('in_stocks', todayStr);
    const todayTxs = txs.filter(t => t.date === todayStr);

    const valuation = computePortfolioValuation(holdings, liabilities, canonicalPriceMap, effectiveUsFx);

    // Derive exact category totals from canonical formattedHoldings so /api/summary and /api/holdings match to the cent
    const formattedCatCurrent = {};
    const formattedCatInvested = {};
    formattedHoldings.forEach(h => {
      const isBalanceAsset = h.category_id === 'bank' || h.category_id === 'epf';
      const isActive = (Number(h.quantity) || 0) > 0 || isBalanceAsset;

      const realTotal = Number(h.realized_pnl_total ?? h.realized_pnl) || 0;
      if (h.currency === 'USD') {
        totalRealizedPnlUSD += realTotal;
        totalRealizedPnlINR += (realTotal * effectiveUsFx);
      } else {
        totalRealizedPnlINR += realTotal;
        totalRealizedPnlUSD += (fxRate > 0 ? realTotal / fxRate : 0);
      }

      if (!isActive) return;

      formattedCatCurrent[h.category_id] = Number(((formattedCatCurrent[h.category_id] || 0) + (Number(h.currentValueINR) || 0)).toFixed(2));
      if (!isBalanceAsset) {
        const invINR = Number(h.investedValueINR) || 0;
        formattedCatInvested[h.category_id] = Number(((formattedCatInvested[h.category_id] || 0) + invINR).toFixed(2));
        totalInvestedINR += invINR;
        if (h.currency === 'USD') {
          totalInvestedUSD += Number(h.investedValueUSD) || 0;
        }
      }
    });
    totalInvestedINR = Number(totalInvestedINR.toFixed(2));
    totalInvestedUSD = Number(totalInvestedUSD.toFixed(2));

    const totalAssetsINR = Number((
      (formattedCatCurrent['in_stocks'] ?? valuation.indian_stocks ?? 0) +
      (formattedCatCurrent['us_stocks'] ?? valuation.us_stocks ?? 0) +
      (formattedCatCurrent['mutual_funds'] ?? valuation.mutual_funds ?? 0) +
      (formattedCatCurrent['nps'] ?? valuation.nps ?? 0) +
      (formattedCatCurrent['bank'] ?? valuation.savings ?? 0) +
      (formattedCatCurrent['epf'] ?? valuation.epf ?? 0)
    ).toFixed(2));
    const totalLiabilitiesINR = valuation.totalLiabilities ?? valuation.debt ?? 0;
    const netWorthINR = Number((totalAssetsINR - totalLiabilitiesINR).toFixed(2));

    const totalGainINR = Number((totalAssetsINR - totalInvestedINR).toFixed(2));
    const absoluteReturnPct = calculateAbsoluteReturn(totalInvestedINR, totalAssetsINR);

    // -------------------------------------------------------------
    // Granular Asset Class Metrics & XIRR
    // -------------------------------------------------------------
    const overallCashflows = [];
    const validXirrCategories = new Set(['in_stocks', 'us_stocks', 'mutual_funds', 'nps']);
    let xirrFinalAssetsINR = 0;

    const categoryMetricsMap = {};
    categories.forEach(c => {
      categoryMetricsMap[c.id] = {
        id: c.id,
        name: DISPLAY_NAMES[c.id] || c.name,
        color: c.color,
        investedINR: 0,
        currentINR: 0,
        realizedINR: 0,
        unrealizedINR: 0,
        cashflows: [],
        holdingsCovered: new Set() // track which holdings have transactions
      };
    });

    // 1. Group Holdings data by category using the exact canonical formattedHoldings
    formattedHoldings.forEach(h => {
      const cat = categoryMetricsMap[h.category_id];
      if (!cat) return;

      // Realized (capital gain + dividends) in INR
      const realTotal = Number(h.realized_pnl_total ?? h.realized_pnl) || 0;
      const pnlINR = h.currency === 'USD' ? (realTotal * effectiveUsFx) : realTotal;
      cat.realizedINR = Number((cat.realizedINR + pnlINR).toFixed(2));

      const isBalanceAsset = h.category_id === 'bank' || h.category_id === 'epf';
      if ((Number(h.quantity) || 0) > 0 || isBalanceAsset) {
        const currentVal = Number(h.currentValueINR) || 0;
        cat.currentINR = Number((cat.currentINR + currentVal).toFixed(2));
        if (!isBalanceAsset) {
          const investedVal = Number(h.investedValueINR) || 0;
          cat.investedINR = Number((cat.investedINR + investedVal).toFixed(2));
          cat.unrealizedINR = Number((cat.unrealizedINR + (currentVal - investedVal)).toFixed(2));
        }

        if (validXirrCategories.has(h.category_id)) {
          xirrFinalAssetsINR += currentVal;
        }
      }
    });

    // 2. Build Category Cashflows from actual transactions
    txs.forEach(t => {
      if (t.type !== 'BUY' && t.type !== 'SELL') return;
      const h = holdingById.get(String(t.holding_id));
      if (!h) return;
      const rate = (h.currency === 'USD') ? (getHistoricalFxRate(t.date) || fxRate) : 1.0;
      const amt = (Number(t.total_amount) || 0) * rate;
      const charges = (Number(t.charges) || 0) * rate;
      const amount = (t.type === 'BUY') ? -(amt + charges) : (amt - charges);
      const flow = { date: t.date, amount };

      if (categoryMetricsMap[h.category_id]) {
        categoryMetricsMap[h.category_id].cashflows.push(flow);
        categoryMetricsMap[h.category_id].holdingsCovered.add(h.id);
      }
      if (validXirrCategories.has(h.category_id)) {
        overallCashflows.push(flow);
      }
    });

    // 3. Add dividends to cashflows
    divCashflows.forEach(flow => {
      if (flow.category_id && categoryMetricsMap[flow.category_id]) {
        categoryMetricsMap[flow.category_id].cashflows.push(flow);
      }
      if (flow.category_id && validXirrCategories.has(flow.category_id)) {
        overallCashflows.push(flow);
      }
    });

    // 4. Synthesize cashflows for holdings that have NO transactions in the ledger
    const holdingEarliestDivDate = {};
    dividends.forEach(d => {
      const date = d.ex_date || d.payment_date;
      if (date && (!holdingEarliestDivDate[d.holding_id] || date < holdingEarliestDivDate[d.holding_id])) {
        holdingEarliestDivDate[d.holding_id] = date;
      }
    });

    // Find earliest real date per category from existing cashflows
    const categoryEarliestDate = {};
    Object.entries(categoryMetricsMap).forEach(([catId, cat]) => {
      let earliest = null;
      cat.cashflows.forEach(cf => {
        if (cf.date && (!earliest || cf.date < earliest)) earliest = cf.date;
      });
      categoryEarliestDate[catId] = earliest;
    });

    const earliestTxDate = txs.length > 0 ? txs.reduce((min, t) => (!min || t.date < min) ? t.date : min, null) : null;

    holdings.forEach(h => {
      const cat = categoryMetricsMap[h.category_id];
      if (!cat || !validXirrCategories.has(h.category_id)) return;
      if (cat.holdingsCovered.has(h.id)) return; // already has real transactions

      const buyQty = Number(h.buy_qty) || 0;
      const avgPrice = Number(h.avg_buy_price) || 0;
      if (buyQty <= 0 || avgPrice <= 0) return;

      const liveRate = h.currency === 'USD' ? fxRate : 1.0;
      const txRate = h.currency === 'USD' ? (getHistoricalFxRate(h.created_at) || fxRate) : 1.0;
      const totalCostINR = buyQty * avgPrice * txRate;

      // Dynamic date resolution
      let holdingDate = holdingEarliestDivDate[h.id] || categoryEarliestDate[h.category_id] || h.created_at?.split('T')[0] || earliestTxDate || new Date().toISOString().split('T')[0];
      const todayStr = new Date().toISOString().split('T')[0];
      if (holdingDate > todayStr) holdingDate = todayStr;

      // Synthetic BUY cashflow
      const buyFlow = { date: holdingDate, amount: -totalCostINR };
      cat.cashflows.push(buyFlow);
      overallCashflows.push(buyFlow);

      // If holding is fully sold (quantity=0), add a SELL cashflow
      const sellQty = Number(h.sell_qty) || 0;
      if (sellQty > 0 && (Number(h.quantity) || 0) <= 0) {
        const sellAmount = totalCostINR + ((Number(h.realized_pnl) || 0) * liveRate);
        const sellFlow = { date: holdingDate, amount: sellAmount };
        cat.cashflows.push(sellFlow);
        overallCashflows.push(sellFlow);
      }
    });

    // Pre-index transactions and dividends by holding_id for O(1) retrieval
    // Eliminates 5.5 million array comparisons on every summary evaluation
    const txsByHoldingId = new Map();
    (txs || []).forEach(t => {
      if (t.type !== 'BUY' && t.type !== 'SELL') return;
      const key = String(t.holding_id);
      const list = txsByHoldingId.get(key);
      if (list) list.push(t);
      else txsByHoldingId.set(key, [t]);
    });

    const divsByHoldingId = new Map();
    (dividends || []).forEach(d => {
      const key = String(d.holding_id);
      const list = divsByHoldingId.get(key);
      if (list) list.push(d);
      else divsByHoldingId.set(key, [d]);
    });

    // 5. Finalize Category Metrics & Precise Holding-Level Weighted XIRR
    const categoryMetrics = Object.values(categoryMetricsMap)
      .filter(c => c.investedINR > 0 || c.currentINR > 0 || c.realizedINR > 0)
      .map(c => {
        const catHoldings = holdings.filter(h => h.category_id === c.id);
        const activeHoldings = catHoldings.filter(h => Number(h.quantity) > 0);
        const closedHoldings = catHoldings.filter(h => Number(h.quantity) === 0);

        // Calculate Active XIRR
        let activeCost = 0, activeWeightedXirr = 0;
        activeHoldings.forEach(h => {
          const hTxs = txsByHoldingId.get(String(h.id)) || [];
          const hDivs = divsByHoldingId.get(String(h.id)) || [];
          const flows = [];
          if (hTxs.length > 0) {
            hTxs.forEach(t => {
              const r = (h.currency === 'USD') ? (getHistoricalFxRate(t.date) || fxRate) : 1.0;
              const amt = (Number(t.total_amount) || 0) * r;
              const charges = (Number(t.charges) || 0) * r;
              flows.push({
                date: t.date,
                amount: (t.type === 'BUY') ? -(amt + charges) : (amt - charges)
              });
            });
          } else {
            let earliestDivDate = null;
            hDivs.forEach(d => {
              const dt = d.ex_date || d.payment_date;
              if (dt && (!earliestDivDate || dt < earliestDivDate)) earliestDivDate = dt;
            });
            let buyDate = h.created_at?.split('T')[0] || earliestTxDate || new Date().toISOString().split('T')[0];
            if (earliestDivDate) {
              const dObj = new Date(earliestDivDate);
              dObj.setMonth(dObj.getMonth() - 1);
              buyDate = dObj.toISOString().split('T')[0];
            }
            const rate = h.currency === 'USD' ? (getHistoricalFxRate(buyDate) || fxRate) : 1.0;
            const cost = Number(h.quantity) * Number(h.avg_buy_price) * rate;
            flows.push({ date: buyDate, amount: -cost });
          }
          hDivs.forEach(d => flows.push({ date: d.ex_date || d.payment_date, amount: Number(d.amount_inr || 0) }));
          const fh = formattedById.get(String(h.id));
          const curVal = fh ? Number(fh.currentValueINR || 0) : Number(h.quantity) * resolveHoldingPrice(h, liveQuoteCache.get(h.symbol)) * (h.currency === 'USD' ? effectiveUsFx : 1.0);
          flows.push({ date: new Date().toISOString().split('T')[0], amount: curVal });

          const xirr = calculateXirr(flows);
          const cost = fh ? Number(fh.investedValueINR || 0) : Number(h.quantity) * Number(h.avg_buy_price) * (h.currency === 'USD' ? effectiveUsFx : 1.0);
          activeCost += cost;
          activeWeightedXirr += (xirr * cost);
        });
        const activeXirrPct = activeCost > 0 ? Number((activeWeightedXirr / activeCost).toFixed(2)) : 0;

        // Calculate Closed XIRR
        let closedCost = 0, closedWeightedXirr = 0;
        closedHoldings.forEach(h => {
          const fh = formattedById.get(String(h.id));
          const soldQty = Number(h.sell_qty) || Number(h.buy_qty) || 0;
          const avgBuy = Number(fh?.consolidated_avg_buy_price ?? h.avg_buy_price) || 0;
          const rate = h.currency === 'USD' ? (getHistoricalFxRate(h.created_at) || fxRate) : 1.0;
          const cost = soldQty > 0 ? (soldQty * avgBuy * (h.currency === 'USD' ? 1 : 1)) : ((Number(h.invested_amount) || 0) * rate);
          const pnl = fh
            ? (Number(fh.realized_pnl_total ?? fh.realized_pnl) || 0) * (h.currency === 'USD' ? effectiveUsFx : 1.0)
            : (Number(h.realized_pnl) || 0) * (h.currency === 'USD' ? fxRate : 1.0);
          const proceeds = cost + pnl;

          const hTxs = txsByHoldingId.get(String(h.id)) || [];
          const hDivs = divsByHoldingId.get(String(h.id)) || [];
          const flows = [];
          const hasSellTx = hTxs.some(t => t.type === 'SELL');

          if (hTxs.length > 0) {
            hTxs.forEach(t => {
              const r = (h.currency === 'USD') ? (getHistoricalFxRate(t.date) || fxRate) : 1.0;
              const amt = (Number(t.total_amount) || 0) * r;
              const charges = (Number(t.charges) || 0) * r;
              flows.push({
                date: t.date,
                amount: (t.type === 'BUY') ? -(amt + charges) : (amt - charges)
              });
            });
          } else {
            const dynamicBuyDate = h.created_at?.split('T')[0] || earliestTxDate || new Date().toISOString().split('T')[0];
            flows.push({ date: dynamicBuyDate, amount: -cost });
          }
          hDivs.forEach(d => flows.push({ date: d.ex_date || d.payment_date, amount: Number(d.amount_inr || 0) }));
          if (!hasSellTx) {
            const dynamicSellDate = h.updated_at?.split('T')[0] || new Date().toISOString().split('T')[0];
            flows.push({ date: dynamicSellDate, amount: proceeds });
          }

          const xirr = calculateXirr(flows);
          closedCost += cost;
          closedWeightedXirr += (xirr * cost);
        });
        const closedXirrPct = closedCost > 0 ? Number((closedWeightedXirr / closedCost).toFixed(2)) : 0;

        const totalCategoryCost = activeCost + closedCost;
        const combinedXirrPct = totalCategoryCost > 0 ? Number(((activeWeightedXirr + closedWeightedXirr) / totalCategoryCost).toFixed(2)) : activeXirrPct;
        const finalCurrentINR = c.currentINR;
        const finalUnrealizedINR = Number((finalCurrentINR - c.investedINR).toFixed(2));

        return {
          id: c.id,
          name: c.name,
          color: c.color,
          investedINR: Number(c.investedINR.toFixed(2)),
          currentINR: finalCurrentINR,
          realizedINR: Number(c.realizedINR.toFixed(2)),
          unrealizedINR: finalUnrealizedINR,
          activeXirrPct,
          closedXirrPct,
          xirrPct: combinedXirrPct,
          absoluteReturnPct: calculateAbsoluteReturn(c.investedINR, finalCurrentINR)
        };
      })
      .sort((a, b) => b.currentINR - a.currentINR);

    // Overall Portfolio XIRR (weighted across active investments)
    let totalPortfolioCost = 0, totalPortfolioWeightedXirr = 0;
    categoryMetrics.forEach(c => {
      totalPortfolioCost += c.investedINR;
      totalPortfolioWeightedXirr += (c.activeXirrPct * c.investedINR);
    });
    const xirrPct = totalPortfolioCost > 0 ? Number((totalPortfolioWeightedXirr / totalPortfolioCost).toFixed(2)) : 0;

    // Dynamic Day P&L (Computed relative to yesterday's closing wealth for real-time parity)
    let yesterdayWealth = null;
    let yesterdayAssets = null;
    let yesterdayLog = null;

    try {
      const eodLogs = _getCalendarEodLogs();
      const pastDiskLogs = (eodLogs || [])
        .filter(l => l.date && l.date < todayStr)
        .map(l => sanitizeEodLogRow(l));

      const pnlHistory = await db.select('pnl_history').catch(() => []);
      const pastDbLogs = (pnlHistory || [])
        .map(l => {
          const parts = (l.log_date || '').split('-');
          const iso = (parts.length === 3 && parts[0].length === 2 && parts[2].length === 4)
            ? `${parts[2]}-${parts[1]}-${parts[0]}`
            : l.log_date;
          return sanitizeEodLogRow({ ...l, log_date: iso, date: iso });
        })
        .filter(l => l.date && l.date < todayStr);

      const mergedByDate = new Map();
      for (const l of pastDiskLogs) mergedByDate.set(l.date, l);
      for (const l of pastDbLogs) {
        if (!mergedByDate.has(l.date)) mergedByDate.set(l.date, l);
      }

      let sortedPast = [...mergedByDate.values()].sort((a, b) => b.date.localeCompare(a.date));
      const maxLocalSummaryDate = sortedPast[0]?.date || '0000-00-00';
      const lastCompletedSummaryDay = getLastTradingDay(getYesterdayIST(), 'NSE');
      if (maxLocalSummaryDate < lastCompletedSummaryDay) {
        try {
          const { data: newerSupaEod } = await supabase
            .from('pnl_history')
            .select('*')
            .gt('log_date', maxLocalSummaryDate)
            .lt('log_date', todayStr)
            .order('log_date', { ascending: false })
            .limit(1);
          if (Array.isArray(newerSupaEod) && newerSupaEod.length > 0) {
            const cleanSupa = sanitizeEodLogRow(newerSupaEod[0]);
            mergedByDate.set(cleanSupa.date, cleanSupa);
            sortedPast = [...mergedByDate.values()].sort((a, b) => b.date.localeCompare(a.date));
          }
        } catch (_) {}
      }

      if (sortedPast.length > 0) {
        yesterdayLog = { ...sortedPast[0] };
        yesterdayWealth = yesterdayLog.total_wealth !== undefined ? yesterdayLog.total_wealth : yesterdayLog.wealth;
        yesterdayAssets = yesterdayLog.total_assets !== undefined ? yesterdayLog.total_assets : (yesterdayWealth + (yesterdayLog.debt || 0));
        if (yesterdayLog.date < getYesterdayIST()) {
          checkAndTriggerMissedEodRebuild({ waitForCompletion: false }).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('[EOD Baseline Resolution Warning]:', e.message);
    }

    if (yesterdayWealth === null) {
      try {
        const { data: previousEod } = await supabase
          .from('pnl_history')
          .select('net_worth_inr, total_assets_inr')
          .lt('log_date', todayStr)
          .order('log_date', { ascending: false })
          .limit(1)
          .maybeSingle();
        yesterdayWealth = previousEod?.net_worth_inr ?? null;
        yesterdayAssets = previousEod?.total_assets_inr ?? null;
      } catch (e) {
        console.warn('[EOD pnl_history Fetch Error]:', e.message);
      }
    }

    const yesterdayDebt = yesterdayLog ? Number((yesterdayLog.debt !== undefined ? yesterdayLog.debt : ((yesterdayLog.loan || 0) + (yesterdayLog.credits || 0))).toFixed(2)) : null;

    const nyDate = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    if (isUsMarketOpen() && nyDate < todayStr && yesterdayLog && yesterdayLog.date === nyDate) {
      const updatedUsVal = Number((valuation.us_stocks || 0).toFixed(2));
      yesterdayLog.us_stocks = updatedUsVal;
      yesterdayLog.us_stocks_val_inr = updatedUsVal;
      const debtVal = yesterdayDebt !== null ? yesterdayDebt : Number((valuation.debt || 0).toFixed(2));
      yesterdayAssets = Number((
        (yesterdayLog.savings || 0) +
        (yesterdayLog.epf || 0) +
        (yesterdayLog.mutual_funds || 0) +
        (yesterdayLog.indian_stocks || 0) +
        updatedUsVal +
        (yesterdayLog.nps || 0)
      ).toFixed(2));
      yesterdayWealth = Number((yesterdayAssets - debtVal).toFixed(2));
    }

    if (yesterdayWealth === null) {
      yesterdayWealth = netWorthINR;
    }

    // Current dashboard values must come from the same canonical holding and
    // liability valuation used by detail pages. EOD history is only a source
    // for historical charts and day-over-day comparison; carrying it forward
    // here can make the dashboard disagree with current holdings after a
    // restore, a NAV update, or an account balance change.
    let resolvedInStocks = Number((formattedCatCurrent['in_stocks'] ?? valuation.indian_stocks ?? 0).toFixed(2));
    let resolvedUsStocks = Number((formattedCatCurrent['us_stocks'] ?? valuation.us_stocks ?? 0).toFixed(2));
    let resolvedMf = Number((formattedCatCurrent['mutual_funds'] ?? valuation.mutual_funds ?? 0).toFixed(2));
    let resolvedNps = Number((formattedCatCurrent['nps'] ?? valuation.nps ?? 0).toFixed(2));
    let resolvedSavings = Number((formattedCatCurrent['bank'] ?? valuation.savings ?? 0).toFixed(2));
    let resolvedEpf = Number((formattedCatCurrent['epf'] ?? valuation.epf ?? 0).toFixed(2));
    let resolvedLoan = Number((valuation.loan || yesterdayLog?.loan || 0).toFixed(2));
    let resolvedCredits = Number((valuation.credits || yesterdayLog?.credits || 0).toFixed(2));
    let resolvedDebt = Number((valuation.debt || (resolvedLoan + resolvedCredits)).toFixed(2));

    // When Indian market is closed/inactive and no Indian trades occurred today,
    // carry forward yesterday's finalized close ONLY when yesterdayLog actually matches
    // the live canonical holdings (never overwrite post-sale/post-edit canonical values with
    // a stale pre-mutation EOD snapshot when backdated transactions were entered today).
    const hasBackdatedTxEnteredToday = txs.some(t =>
      t.date && t.date < todayStr && t.created_at && String(t.created_at).slice(0, 10) === todayStr
    );
    const hasInTxToday = todayTxs.some(t => {
      const h = holdingById.get(String(t.holding_id));
      return h && (h.category_id === 'in_stocks' || h.category_id === 'indian_stocks');
    });
    const isInTrading = Boolean((inStocksStatus.status === 'MARKET_OPEN' || inStocksStatus.status === 'POST_MARKET' || isIndianMarketOpen()) && inStocksStatus.isTradingDay);
    const liveInRef = resolvedInStocks;
    const isYesterdayInStale = Boolean(yesterdayLog && yesterdayLog.indian_stocks !== undefined && Math.abs(liveInRef - Number(yesterdayLog.indian_stocks)) > 1.0 && hasBackdatedTxEnteredToday);
    if (!isInTrading && !hasInTxToday && !isYesterdayInStale && yesterdayLog && yesterdayLog.indian_stocks !== undefined) {
      resolvedInStocks = yesterdayLog.indian_stocks;
    }

    // When US market is closed and no US trades occurred today, align US stock valuation with yesterday's finalized close
    const hasUsTxToday = todayTxs.some(t => {
      const h = holdingById.get(String(t.holding_id));
      return h && h.category_id === 'us_stocks';
    });
    const isUsTrading = Boolean((usStocksStatus.status === 'MARKET_OPEN' || usStocksStatus.status === 'POST_MARKET' || isUsMarketOpen()) && usStocksStatus.isTradingDay);
    const isYesterdayUsStale = Boolean(yesterdayLog && yesterdayLog.us_stocks !== undefined && Math.abs(resolvedUsStocks - Number(yesterdayLog.us_stocks)) > 1.0 && hasBackdatedTxEnteredToday);
    if (!isUsTrading && !hasUsTxToday && !isYesterdayUsStale && yesterdayLog && yesterdayLog.us_stocks !== undefined) {
      resolvedUsStocks = yesterdayLog.us_stocks;
    }

    // Mutual funds, NPS, Bank savings, and EPF reflect live canonical holdings/ledger balances on active days.
    // On non-trading days with zero portfolio activity, all categories strictly carry forward yesterday's close
    // UNLESS backdated mutations entered today caused yesterdayLog to fall out of sync with live holdings/ledger.
    const anyMarketTrading = Boolean(isInTrading || isUsTrading);
    const hasAnyTxToday = todayTxs.length > 0;
    const isYesterdayPortfolioStale = Boolean(
      yesterdayLog && hasBackdatedTxEnteredToday && (
        Math.abs(Number((formattedCatCurrent['in_stocks'] ?? valuation.indian_stocks ?? 0).toFixed(2)) - Number(yesterdayLog.indian_stocks || 0)) > 1.0 ||
        Math.abs(Number((formattedCatCurrent['us_stocks'] ?? valuation.us_stocks ?? 0).toFixed(2)) - Number(yesterdayLog.us_stocks || 0)) > 1.0 ||
        Math.abs(Number((formattedCatCurrent['mutual_funds'] ?? valuation.mutual_funds ?? 0).toFixed(2)) - Number(yesterdayLog.mutual_funds || 0)) > 1.0 ||
        Math.abs(Number((formattedCatCurrent['nps'] ?? valuation.nps ?? 0).toFixed(2)) - Number(yesterdayLog.nps || 0)) > 1.0 ||
        Math.abs(Number((formattedCatCurrent['bank'] ?? valuation.savings ?? 0).toFixed(2)) - Number(yesterdayLog.savings || 0)) > 0.05 ||
        Math.abs(Number((formattedCatCurrent['epf'] ?? valuation.epf ?? 0).toFixed(2)) - Number(yesterdayLog.epf || 0)) > 0.05 ||
        Math.abs(Number((valuation.debt || 0).toFixed(2)) - Number(yesterdayDebt || 0)) > 0.05
      )
    );

    resolvedDebt = Number((resolvedLoan + resolvedCredits).toFixed(2));

    let finalTotalAssetsINR = Number((resolvedInStocks + resolvedUsStocks + resolvedMf + resolvedNps + resolvedSavings + resolvedEpf).toFixed(2));
    let finalNetWorthINR = Number((finalTotalAssetsINR - resolvedDebt).toFixed(2));

    let dayPnlINR = Number((finalNetWorthINR - yesterdayWealth).toFixed(2));
    let dayPnlPct = yesterdayWealth > 0 ? Number(((dayPnlINR / yesterdayWealth) * 100).toFixed(2)) : 0;

    if (!anyMarketTrading && !hasAnyTxToday) {
      if (!isYesterdayPortfolioStale && yesterdayWealth > 0 && yesterdayAssets > 0) {
        finalNetWorthINR = yesterdayWealth;
        finalTotalAssetsINR = yesterdayAssets;
        if (yesterdayDebt !== null) resolvedDebt = yesterdayDebt;
        if (yesterdayLog) {
          if (yesterdayLog.indian_stocks !== undefined) resolvedInStocks = yesterdayLog.indian_stocks;
          if (yesterdayLog.us_stocks !== undefined) resolvedUsStocks = yesterdayLog.us_stocks;
          if (yesterdayLog.mutual_funds !== undefined) resolvedMf = yesterdayLog.mutual_funds;
          if (yesterdayLog.nps !== undefined) resolvedNps = yesterdayLog.nps;
          if (yesterdayLog.savings !== undefined) resolvedSavings = yesterdayLog.savings;
          if (yesterdayLog.epf !== undefined) resolvedEpf = yesterdayLog.epf;
          if (yesterdayLog.loan !== undefined) resolvedLoan = yesterdayLog.loan;
          if (yesterdayLog.credits !== undefined) resolvedCredits = yesterdayLog.credits;
        }
      }
      dayPnlINR = 0;
      dayPnlPct = 0;
    }

    // Synchronize categoryMetrics currentINR, unrealizedINR, and absoluteReturnPct so Category Breakdowns match 1-to-1
    const categoryOverrides = {
      'in_stocks': resolvedInStocks,
      'us_stocks': resolvedUsStocks,
      'mutual_funds': resolvedMf,
      'nps': resolvedNps,
      'bank': resolvedSavings,
      'epf': resolvedEpf
    };
    categoryMetrics.forEach(c => {
      if (categoryOverrides[c.id] !== undefined) {
        c.currentINR = Number(categoryOverrides[c.id].toFixed(2));
        c.unrealizedINR = Number((c.currentINR - c.investedINR).toFixed(2));
        c.absoluteReturnPct = calculateAbsoluteReturn(c.investedINR, c.currentINR);
      }
    });

    // The allocation chart uses the same canonical category totals as the
    // performance table and portfolio total, including bank and EPF balances.
    const assetAllocation = categoryMetrics
      .filter(category => category.currentINR > 0)
      .map(category => ({
        name: category.name,
        value: Number(category.currentINR.toFixed(2)),
        percentage: Number(((category.currentINR / (finalTotalAssetsINR || 1)) * 100).toFixed(1))
      }));

    const summaryPayload = {
      totalAssetsINR: Number(finalTotalAssetsINR.toFixed(2)),
      totalLiabilitiesINR: Number(resolvedDebt.toFixed(2)),
      netWorthINR: Number(finalNetWorthINR.toFixed(2)),
      totalInvestedINR: Number(totalInvestedINR.toFixed(2)),
      totalInvestedUSD: Number(totalInvestedUSD.toFixed(2)),
      totalGainINR: Number((finalTotalAssetsINR - totalInvestedINR).toFixed(2)),
      totalRealizedPnlINR: Number(totalRealizedPnlINR.toFixed(2)),
      totalRealizedPnlUSD: Number(totalRealizedPnlUSD.toFixed(2)),
      absoluteReturnPct,
      xirrPct,
      dayPnlINR: Number(dayPnlINR.toFixed(2)),
      dayPnlPct,
      fxRate,
      marketStatus: {
        in_stocks: inStocksStatus,
        us_stocks: usStocksStatus,
        mutual_funds: getAssetSessionStatus('mutual_funds', todayStr),
        nps: getAssetSessionStatus('nps', todayStr)
      },
      assetAllocation,
      categoryMetrics
    };
    // Cache with adaptive TTL: 5m during active trading sessions, 15m off-hours
    _summaryCache = summaryPayload;
    const ttl = isAnyMarketOpen() ? SUMMARY_CACHE_TTL_MS : (15 * 60 * 1000);
    _summaryCacheExpiry = Date.now() + ttl;
    return summaryPayload;
  } finally {
    _summaryInFlightPromise = null;
  }
})();

  return _summaryInFlightPromise;
}

export async function warmSummaryCache() {
  try {
    const t0 = Date.now();
    await computeSummaryPayload({ forceRefresh: true });
    console.log(`[Summary Cache] Pre-warmed in-memory portfolio summary in ${Date.now() - t0}ms.`);
  } catch (err) {
    console.warn('[Summary Cache Warm Error]:', err.message);
  }
}

// -------------------------------------------------------------
// Portfolio Summary & Metrics API
// -------------------------------------------------------------
router.get('/summary', async (req, res) => {
  try {
    const forceRefresh = req.query.forceRefresh === 'true';
    const payload = await computeSummaryPayload({ forceRefresh });
    res.json(payload);
  } catch (err) {
    console.error('[API Error - /api/summary]:', err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
