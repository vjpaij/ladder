import fs from 'node:fs';
import path from 'node:path';
import { analyzeTechnicalTrend, normalizePriceSeries, observedReturn } from './technicalIndicators.js';
import { STOCK_EXIT_RULE_VERSION } from './backtestEngine.js';
import { fetchCompanyFundamentals } from './screenerFundamentalsProvider.js';
import { calculateXirr } from '../xirrCalculator.js';
import { getPersistedRate } from '../fxRateStore.js';
import { normalizeSector, resolveEquitySector } from './buyAnalysisService.js';
import { resolveCanonicalBaseSymbol } from './symbolAliasService.js';

export const CANONICAL_GTT_TIERS = new Set(['INITIAL_15PCT', 'SMA30_TREND_EXIT']);

function resolveUsFxRate(holding) {
  return Number(holding?.fx_rate) || Number(getPersistedRate('USD_INR')) || 92.75;
}

function cleanSym(symbol) {
  return String(symbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
}

function priceSeriesFor(symbol, map) {
  const clean = cleanSym(symbol);
  const candidates = [symbol, clean, `${clean}.NS`, `${clean}.BO`].filter(Boolean);
  for (const key of candidates) {
    const series = map?.[key];
    if (series && Object.keys(series).length) return series;
  }
  return {};
}

export function calculateOpenLots(holding, transactions = []) {
  const clean = cleanSym(holding.symbol);
  const rows = transactions.filter(tx => String(tx.holding_id) === String(holding.id)
    || (!tx.holding_id && tx.symbol && cleanSym(tx.symbol) === clean))
    .slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (!rows.length) return [];
  const lots = [];
  for (const tx of rows) {
    const type = String(tx.type || '').toUpperCase();
    const quantity = Number(tx.quantity) || 0;
    const price = Number(tx.price) || 0;
    const charges = Number(tx.charges) || 0;
    const fx = Number(tx.fx_rate) || (holding.currency === 'USD' ? resolveUsFxRate(holding) : 1.0);
    if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'DEMERGER', 'MERGER', 'SWAP', 'RIGHTS', 'ALLOTMENT'].includes(type) && quantity > 0) {
      lots.push({ quantity, remaining: quantity, price, charges, fx, date: tx.date });
    } else if (['BONUS', 'SPLIT'].includes(type) && quantity > 0) {
      lots.push({ quantity, remaining: quantity, price: 0, charges: 0, fx, date: tx.date });
    } else if (['SELL', 'REDEEM', 'REDEMPTION'].includes(type)) {
      let remainingToSell = quantity;
      for (const lot of lots) {
        if (remainingToSell <= 0) break;
        const sold = Math.min(lot.remaining, remainingToSell);
        lot.remaining -= sold;
        remainingToSell -= sold;
      }
    }
  }
  return lots.filter(lot => lot.remaining > 0);
}

export function openCostBasisINR(holding, transactions = [], { inrConversion = false } = {}) {
  const clean = cleanSym(holding.symbol);
  const rows = transactions.filter(tx => String(tx.holding_id) === String(holding.id)
    || (!tx.holding_id && tx.symbol && cleanSym(tx.symbol) === clean))
    .slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (!rows.length) {
    const rawCost = (Number(holding.quantity) || 0) * (Number(holding.avg_buy_price) || 0);
    return inrConversion && holding.currency === 'USD' ? rawCost * resolveUsFxRate(holding) : rawCost;
  }
  const openLots = calculateOpenLots(holding, transactions);
  return openLots.reduce((sum, lot) => {
    const lotCostNative = lot.remaining * lot.price + (lot.quantity > 0 ? lot.remaining / lot.quantity * lot.charges : 0);
    return sum + (inrConversion ? (lotCostNative * (lot.fx || 1.0)) : lotCostNative);
  }, 0);
}

/**
 * Audits recent transaction ledger for this holding to detect intermediate sales or buys
 * within the recent breakdown/review window (last 90 calendar days).
 */
function auditRecentLedgerActivity(holding, transactions = [], today = new Date().toISOString().slice(0, 10)) {
  const clean = cleanSym(holding.symbol);
  const rows = transactions.filter(tx => String(tx.holding_id) === String(holding.id)
    || (!tx.holding_id && tx.symbol && cleanSym(tx.symbol) === clean))
    .slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  // Look back 90 calendar days from today for active cycle tracking
  const windowDays = 90;
  const cutoffMs = Date.parse(`${today}T00:00:00Z`) - windowDays * 86400000;

  const cycleSells = [];
  const cycleBuys = [];

  for (const tx of rows) {
    const txMs = Date.parse(`${tx.date || ''}T00:00:00Z`);
    if (isNaN(txMs) || txMs < cutoffMs) continue;

    const type = String(tx.type || '').toUpperCase();
    const quantity = Number(tx.quantity) || 0;
    const price = Number(tx.price) || 0;

    if (['SELL', 'REDEEM', 'REDEMPTION'].includes(type) && quantity > 0) {
      cycleSells.push({ date: tx.date, quantity, price, proceeds: quantity * price });
    } else if (['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'DEMERGER', 'MERGER', 'SWAP', 'RIGHTS', 'ALLOTMENT'].includes(type) && quantity > 0) {
      cycleBuys.push({ date: tx.date, quantity, price, cost: quantity * price });
    }
  }

  const recentSharesSold = cycleSells.reduce((sum, s) => sum + s.quantity, 0);
  const totalGrossProceedsLocked = cycleSells.reduce((sum, s) => sum + s.proceeds, 0);
  const avgSellPrice = recentSharesSold > 0 ? totalGrossProceedsLocked / recentSharesSold : null;

  const recentSharesBought = cycleBuys.reduce((sum, b) => sum + b.quantity, 0);
  const totalFreshCostInjected = cycleBuys.reduce((sum, b) => sum + b.cost, 0);
  const avgBuyPrice = recentSharesBought > 0 ? totalFreshCostInjected / recentSharesBought : null;

  const netCycleDelta = recentSharesBought - recentSharesSold;

  return {
    cycleSells,
    cycleBuys,
    recentSharesSold,
    totalGrossProceedsLocked,
    avgSellPrice,
    recentSharesBought,
    totalFreshCostInjected,
    avgBuyPrice,
    netCycleDelta,
    lastSaleDate: cycleSells.length ? cycleSells[cycleSells.length - 1].date : null,
    lastBuyDate: cycleBuys.length ? cycleBuys[cycleBuys.length - 1].date : null
  };
}

/**
 * Deterministic, authentic logical share sizing without arbitrary hardcoded magic constants.
 * Sizing adapts to risk corridor (drawdown from 20w-peak to CMP), fundamental decay, or concentration caps.
 */
function deriveLogicalTrimQuantity({
  currentQuantity,
  currentPrice,
  peak20WeekPrice,
  sma30Week,
  drawdownFrom20WeekHighPct,
  state,
  fundamentals,
  config,
  currentWeightPct,
  totalPortfolioValue
}) {
  if (currentQuantity <= 0 || currentPrice <= 0) {
    return { quantity: 0, method: 'Position closed or invalid price', ratio: 0 };
  }

  // 1. Portfolio Concentration Risk Trim (Highest Priority Sizing)
  const positionLimit = config?.maxPositionWeightPct;
  if (positionLimit && currentWeightPct > positionLimit && totalPortfolioValue > 0) {
    const targetValue = totalPortfolioValue * (positionLimit / 100);
    const excessValue = Math.max(0, (currentQuantity * currentPrice) - targetValue);
    const qty = Math.min(currentQuantity, Math.max(1, Math.ceil(excessValue / currentPrice)));
    return {
      quantity: qty,
      method: `Portfolio concentration cap: Position is ${currentWeightPct.toFixed(1)}% vs your ${positionLimit}% ceiling. Trims ${qty} excess shares to restore target weight.`,
      ratio: qty / currentQuantity
    };
  }

  // 2. Full Exit Candidate (Confluence of Stage 4 decline + fundamental collapse)
  if (state === 'FULL_EXIT_CANDIDATE') {
    return {
      quantity: currentQuantity,
      method: `Full thesis liquidation: 100% of remaining position (${currentQuantity} shares) to protect capital against structural breakdown.`,
      ratio: 1.0
    };
  }

  // 3. Fundamental Trim Candidate (Sized proportionally to margin decay or earnings contraction)
  if (state === 'FUNDAMENTAL_TRIM_CANDIDATE') {
    let decayRatio = 0.33; // baseline one-third trim
    if (fundamentals?.opmDeltaBps && fundamentals.opmDeltaBps < -300) {
      decayRatio = Math.min(0.50, Math.max(0.25, Math.abs(fundamentals.opmDeltaBps) / 1000));
    }
    const qty = Math.min(currentQuantity, Math.max(1, Math.round(currentQuantity * decayRatio)));
    return {
      quantity: qty,
      method: `Fundamental de-risk: Proportional to ${fundamentals?.latestOpmPct !== null ? `${fundamentals.latestOpmPct}% OPM (${fundamentals.opmTrendDirection})` : 'earnings contraction'}. Trims ${qty} shares (${Math.round(decayRatio * 100)}% of current held shares).`,
      ratio: decayRatio
    };
  }

  // 4. Technical Breakdown Trim (Sized by drawdown risk corridor from 20-week high)
  if (state === 'TECHNICAL_TRIM_CANDIDATE') {
    const ddAbs = Math.abs(drawdownFrom20WeekHighPct || 20) / 100;
    // Sized dynamically based on drawdown severity:
    // Pullback <= 20%: 33% standard defensive trim
    // Pullback > 30% severe breakdown / crash: 50% aggressive capital protection
    let dynamicRatio = 0.33;
    if (ddAbs > 0.30) {
      dynamicRatio = 0.50;
    } else if (ddAbs > 0.20) {
      dynamicRatio = Number(Math.min(0.40, ddAbs * 1.3).toFixed(2));
    }
    const qty = Math.min(currentQuantity, Math.max(1, Math.round(currentQuantity * dynamicRatio)));
    return {
      quantity: qty,
      method: `Drawdown risk corridor: Derived from peak ₹${peak20WeekPrice ? peak20WeekPrice.toFixed(0) : '—'} to CMP ₹${currentPrice.toFixed(0)} (${(ddAbs * 100).toFixed(1)}% pullback). Trims ${qty} shares (${Math.round(dynamicRatio * 100)}% of current held shares); keeps core ${currentQuantity - qty} shares riding.`,
      ratio: dynamicRatio
    };
  }

  return { quantity: 0, method: 'No sell trigger', ratio: 0 };
}

/**
 * Builds streamlined 2-tranche staged exit plan & dynamic execution tracker:
 * - Tranche 1 (Initial Stop-Floor Trim): 33% of position at Trailing Stop Floor / Chandelier ATR / 4-Red < 21 EMA.
 * - Tranche 2 (Structural Trend Breakdown): 100% of remaining position on 30-Week SMA breakdown.
 * Tracks recent sales dynamically from ledger; when Tranche 1 is completed and Tranche 2 is not breached,
 * suggested action is to HOLD core position with 0 sales.
 */
/**
 * Resolves the canonical broker catastrophe GTT trigger price for proven winners (>= +15% profit cushion).
 * Option A (OptA2): Places the intraday catastrophe GTT 7% below 30w-SMA to absorb normal NSE intraday
 * wicks (p5 = -5.50%), floored at -15% below avg cost when 30w-SMA lags far below entry.
 * Exit decisions follow 2 consecutive Friday closes below 30w-SMA (never intraday wicks or cmp*0.85 oscillation).
 */
export function resolveWinnerStopTarget({ cmp = 0, avg = 0, sma30 = 0, atrFloor = 0, t1Trigger = 0 } = {}) {
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const avgCatFloor = avg > 0 ? round2(avg * 0.85) : 0;
  const smaCatFloor = sma30 > 0 ? round2(sma30 * 0.93) : 0;
  if (avgCatFloor > 0 && smaCatFloor > 0) {
    return round2(Math.max(avgCatFloor, smaCatFloor));
  }
  if (smaCatFloor > 0) return smaCatFloor;
  if (avgCatFloor > 0) return avgCatFloor;
  if (t1Trigger > 0) return round2(t1Trigger);
  return atrFloor > 0 ? round2(atrFloor) : (cmp > 0 ? round2(cmp * 0.85) : 0);
}

function buildStagedExitPlan({ holding, currentPrice, sma30Week, chandelierStopPrice, trailingFloorPrice, state, action, isRecentBuy, pnlFromLatestBuyPct, suggestedSellQuantity, sizingRatio, sizingMethod, ledgerAudit }) {
  const currentQty = Number(holding.quantity) || 0;
  const avgBuyPrice = Number(holding.avg_buy_price || holding.avgBuyPrice || holding.costBasis) || 0;
  const initialCatStop = avgBuyPrice > 0 ? Number((avgBuyPrice * 0.85).toFixed(2)) : 0;
  const weeklyStopPrice = avgBuyPrice > 0 ? Number((avgBuyPrice * 0.90).toFixed(2)) : 0;
  const stopFloor = Number(trailingFloorPrice || chandelierStopPrice) || 0;
  const sma30Num = Number(sma30Week) || 0;
  const pnlNum = Number(pnlFromLatestBuyPct) || 0;

  // Option A (OptA2) Canonical Weekly-Close + Catastrophe GTT Rule:
  // - Unproven (< +15% gain): -15% intraday catastrophe GTT / -10% Friday weekly close exit.
  // - Proven Winner (>= +15% gain): 2 consecutive Friday closes < 30w-SMA / Catastrophe GTT at max(-15% avg, 30w-SMA -7%).
  const hasProfitCushion = avgBuyPrice <= 0 || (pnlFromLatestBuyPct !== null && pnlFromLatestBuyPct !== undefined && pnlNum >= 15);
  const winnerCatGtt = hasProfitCushion
    ? resolveWinnerStopTarget({ cmp: currentPrice, avg: avgBuyPrice, sma30: sma30Num, atrFloor: stopFloor })
    : 0;
  const sma30Trigger = sma30Num > 0 ? Number(sma30Num.toFixed(2)) : (stopFloor > 0 ? Number(stopFloor.toFixed(2)) : Number(currentPrice));
  const isFullExit = state === 'FULL_EXIT_CANDIDATE' || action === 'FULL_EXIT';
  const isRetestHold = action === 'ACCUMULATION_RETEST';

  const triggerPrice1 = hasProfitCushion
    ? winnerCatGtt
    : (initialCatStop > 0 ? initialCatStop : (stopFloor || currentPrice));

  const tranche1Triggered = !isRetestHold && (isFullExit || (currentPrice > 0 && triggerPrice1 > 0 && currentPrice <= triggerPrice1));
  const totalActionShares = isFullExit ? currentQty : 0;

  const tranche1 = {
    name: hasProfitCushion
      ? '100% Trend Exit (2-Wk Close < 30w-SMA · -7% Cat. GTT)'
      : '100% Capital Defense (-15% Cat. GTT / -10% Fri Close)',
    targetShares: currentQty,
    triggerPrice: triggerPrice1,
    weeklyTriggerPrice: hasProfitCushion ? sma30Trigger : weeklyStopPrice,
    weeklyExitRule: hasProfitCushion ? '2 Fri closes < 30w-SMA' : 'Fri close <= -10%',
    status: isRetestHold ? 'PENDING' : (currentQty > 0 ? (tranche1Triggered ? 'READY' : 'PENDING') : 'INACTIVE'),
    executionNote: isRetestHold
      ? `Initial retest buffer. Catastrophe GTT at ₹${triggerPrice1} (-15% intraday); Friday close review at ₹${weeklyStopPrice} (-10%).`
      : isFullExit
        ? `100% exit triggered (${currentQty} shares).`
        : hasProfitCushion
          ? `Hold 100% (${currentQty} shares). Exit on 2 consecutive Friday closes < 30w-SMA (₹${sma30Trigger}); broker catastrophe GTT sits at ₹${triggerPrice1} (-7% wick buffer, min -15% vs avg).`
          : `Unproven (< +15% gain): Catastrophe GTT at ₹${triggerPrice1} (-15% intraday); exit alert at ₹${weeklyStopPrice} (-10% Friday close).`
  };

  const tranche2 = {
    name: 'Single-Stage M6 Unified Exit',
    targetShares: 0,
    triggerPrice: null,
    status: 'INACTIVE',
    executionNote: hasProfitCushion
      ? 'No partial trims — 100% rides with 2-week 30w-SMA trend confirmation.'
      : 'No 33%/67% split — 100% exit protects initial capital cleanly.'
  };

  return {
    tranche1,
    tranche2,
    isSingleStageStop: true,
    hasProfitCushion,
    totalActionShares,
    catchUpSellQuantity: totalActionShares,
    ledgerAudit: {
      ...ledgerAudit,
      auditMessage: ledgerAudit.recentSharesSold > 0
        ? `Recent ledger activity: ${ledgerAudit.recentSharesSold} sold${ledgerAudit.recentSharesBought > 0 ? `, ${ledgerAudit.recentSharesBought} bought` : ''}. Balance: ${currentQty} shares.`
        : 'Active holding: 100% unified exit rule active.'
    }
  };
}

/** Sum only staged share allocations whose price trigger is crossed and which are not ledger-complete. */
export function calculateTriggeredStagedSell(analysis) {
  const plan = analysis?.stagedExitPlan;
  const currentPrice = Number(analysis?.currentPrice) || 0;
  if (!plan || currentPrice <= 0 || analysis?.action === 'ACCUMULATION_RETEST') return { quantity: 0, triggeredTranches: [] };

  const triggeredTranches = [plan.tranche1, plan.tranche2]
    .filter(tranche => tranche
      && tranche.status !== 'COMPLETED'
      && Number(tranche.targetShares) > 0
      && Number(tranche.triggerPrice) > 0
      && currentPrice <= Number(tranche.triggerPrice));
  const quantity = Math.min(
    Number(analysis.quantity) || 0,
    triggeredTranches.reduce((sum, tranche) => sum + Number(tranche.targetShares || 0), 0)
  );

  return { quantity, triggeredTranches };
}

/**
 * Principal Harvest ("Free Ride" / House Money) Calculator
 * Identifies 2x+ multi-bagger positions and calculates exact shares to withdraw 100% original principal
 */
function calculatePrincipalHarvest(holding, currentPrice, investedValueINR) {
  const quantity = Number(holding.quantity) || 0;
  const currentValueINR = quantity * currentPrice;

  if (quantity <= 0 || currentPrice <= 0 || investedValueINR <= 0) {
    return { isEligible: false, sharesToHarvest: 0, capitalRecoveredINR: 0, remainingShares: quantity };
  }

  const gainPct = (currentValueINR / investedValueINR - 1) * 100;
  const isEligible = gainPct >= 100; // doubled (2x) or more

  if (!isEligible) {
    return {
      isEligible: false,
      gainPct: Number(gainPct.toFixed(2)),
      sharesToHarvest: 0,
      capitalRecoveredINR: 0,
      remainingShares: quantity,
      description: `Current gain is ${gainPct.toFixed(1)}%. Becomes eligible for 100% principal harvest once position doubles (+100%).`
    };
  }

  const sharesToHarvest = Math.min(quantity, Math.ceil(investedValueINR / currentPrice));
  const remainingShares = Math.max(0, quantity - sharesToHarvest);
  const capitalRecoveredINR = sharesToHarvest * currentPrice;

  return {
    isEligible: true,
    gainPct: Number(gainPct.toFixed(2)),
    sharesToHarvest,
    capitalRecoveredINR,
    remainingShares,
    description: `Multi-bagger milestone (+${gainPct.toFixed(1)}% gain): Selling ${sharesToHarvest} shares recovers 100% of your ₹${investedValueINR.toLocaleString('en-IN', { maximumFractionDigits: 0 })} initial principal. The remaining ${remainingShares} shares ride as pure "house money" risk-free.`
  };
}

export function buildStockAnalyses(holdings, historicalPriceMap, { today, backtest, config, transactions = [], dividends = [], metadata = [], fundamentalsMap = {}, categoryId = 'in_stocks', candleCache = {}, activeBuyTheses = null, buyTheses = null, buyAnalyses = null } = {}) {
  // Load or extract active buy theses to guarantee cross-engine mutual exclusivity
  let buyThesesSet = null;
  if (activeBuyTheses || buyTheses) {
    buyThesesSet = new Set((activeBuyTheses || buyTheses).map(s => cleanSym(String(s))));
  } else if (Array.isArray(buyAnalyses)) {
    buyThesesSet = new Set(
      buyAnalyses
        .filter(a => ['STRONG_BUY', 'BUY'].includes(a.buySignal))
        .map(a => cleanSym(String(a.symbol)))
    );
  } else {
    try {
      const snapPath = path.join(process.cwd(), 'data', 'buy_analysis_snapshot.json');
      if (fs.existsSync(snapPath)) {
        const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
        buyThesesSet = new Set(
          (snap.analyses || [])
            .filter(a => ['STRONG_BUY', 'BUY'].includes(a.buySignal))
            .map(a => cleanSym(String(a.symbol)))
        );
      }
    } catch (_) {}
  }
  if (!buyThesesSet) buyThesesSet = new Set();
  const metadataBySymbol = new Map(metadata.map(row => [cleanSym(row.symbol), row]));
  const targetCategory = categoryId || 'in_stocks';
  const targetStocks = holdings.filter(item => 
    item.category_id === targetCategory && 
    Number(item.quantity) > 0 && 
    String(item.status || '').toUpperCase() !== 'REDEEMED'
  );

  // Index transactions and dividends once by holdingId and clean symbol for O(1) lookups
  const txByHolding = new Map();
  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    if (tx.holding_id) {
      const k = String(tx.holding_id);
      let list = txByHolding.get(k);
      if (!list) { list = []; txByHolding.set(k, list); }
      list.push(tx);
    }
    if (tx.symbol) {
      const k = cleanSym(tx.symbol);
      let list = txByHolding.get(k);
      if (!list) { list = []; txByHolding.set(k, list); }
      list.push(tx);
    }
  }

  const divByHolding = new Map();
  for (let i = 0; i < dividends.length; i++) {
    const div = dividends[i];
    if (div.holding_id) {
      const k = String(div.holding_id);
      let list = divByHolding.get(k);
      if (!list) { list = []; divByHolding.set(k, list); }
      list.push(div);
    }
    if (div.symbol) {
      const k = cleanSym(div.symbol);
      let list = divByHolding.get(k);
      if (!list) { list = []; divByHolding.set(k, list); }
      list.push(div);
    }
  }

  const getHoldingTxs = (holding) => {
    const byId = txByHolding.get(String(holding.id));
    if (byId && byId.length) return byId;
    const bySym = txByHolding.get(cleanSym(holding.symbol));
    return bySym || [];
  };

  const getHoldingDivs = (holding) => {
    const byId = divByHolding.get(String(holding.id));
    if (byId && byId.length) return byId;
    const bySym = divByHolding.get(cleanSym(holding.symbol));
    return bySym || [];
  };

  const interim = targetStocks.map(holding => {
    const clean = cleanSym(holding.symbol);
    const meta = metadataBySymbol.get(clean);
    const candleList = candleCache?.[holding.symbol] || candleCache?.[clean] || null;
    const raw = priceSeriesFor(holding.symbol, historicalPriceMap);
    const prices = normalizePriceSeries(raw);
    const hTxs = getHoldingTxs(holding);
    const openLots = calculateOpenLots(holding, hTxs);
    const earliestOpenLotDate = openLots[0]?.date || null;
    const sortedCorpTxs = hTxs
      .filter(t => ['BONUS', 'SPLIT', 'DEMERGER'].includes(String(t.type || '').toUpperCase()) && Number(t.quantity) > 0)
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const latestCorpActionTx = sortedCorpTxs.at(-1) || null;
    const hasPostLotCorpAction = Boolean(earliestOpenLotDate && sortedCorpTxs.some(t => (t.date || '') >= earliestOpenLotDate));

    const buyTxs = hTxs.filter(t => ['BUY', 'INVESTMENT', 'INVESTMENT (SIP)'].includes(t.type)).sort((a,b) => (a.date || '').localeCompare(b.date || ''));
    const firstBuyDate = earliestOpenLotDate || buyTxs[0]?.date || null;
    const latestBuy = buyTxs.at(-1);
    const quantity = Number(holding.quantity) || 0;
    const isUs = targetCategory === 'us_stocks';
    const currency = isUs ? 'USD' : 'INR';
    const currentPrice = Number(holding.current_price) || prices.at(-1)?.close || 0;
    const nativeCurrentPrice = currentPrice;
    const nativeCurrentValue = quantity * nativeCurrentPrice;
    const hDivs = getHoldingDivs(holding);
    const nativeInvestedValue = isUs ? openCostBasisINR(holding, hTxs, { inrConversion: false }) : (Number(holding.investedValueINR) || openCostBasisINR(holding, hTxs));
    const postBonusAvgBuy = quantity > 0 && nativeInvestedValue > 0
      ? Number((nativeInvestedValue / quantity).toFixed(4))
      : (Number(holding.avg_buy_price) || 0);
    // When BONUS/SPLIT occurred after initial purchase, openLots[0].price retains pre-bonus cost while
    // historical prices are split/bonus-adjusted; anchor trend evaluation to post-action adjusted cost basis.
    const entryPrice = hasPostLotCorpAction
      ? (postBonusAvgBuy || Number(holding.avg_buy_price) || 0)
      : (Number(openLots[0]?.price) || postBonusAvgBuy || Number(holding.avg_buy_price) || Number(latestBuy?.price) || 0);
    const trend = analyzeTechnicalTrend(raw, {
      today,
      candleMapList: candleList,
      entryDate: firstBuyDate,
      entryPrice,
      listingDate: meta?.listing_date || holding.listing_date
    });
    const currentValueINR = isUs ? (Number(holding.current_value_inr) || (nativeCurrentValue * resolveUsFxRate(holding))) : nativeCurrentValue;
    const investedValueINR = isUs ? (Number(holding.invested_amount_inr) || openCostBasisINR(holding, hTxs, { inrConversion: true })) : nativeInvestedValue;

    // Compute Holding-Level Cashflows for XIRR (in holding's native currency)
    const flows = hTxs
      .filter(t => ['BUY', 'INVESTMENT', 'INVESTMENT (SIP)', 'SELL', 'REDEEM'].includes(t.type))
      .map(t => {
        const amt = Number(t.total_amount) || (Number(t.quantity) * Number(t.price));
        const ch = Number(t.charges) || 0;
        return {
          date: t.date,
          amount: (t.type === 'BUY' || t.type === 'INVESTMENT' || t.type === 'INVESTMENT (SIP)') ? -(amt + ch) : (amt - ch)
        };
      });
    hDivs.forEach(d => {
      flows.push({ date: d.ex_date || d.payment_date, amount: Number(isUs ? (d.amount_original || d.amount) : (d.amount_inr || d.amount_original || 0)) });
    });
    if (quantity > 0 && nativeCurrentValue > 0) {
      flows.push({ date: today || new Date().toISOString().split('T')[0], amount: nativeCurrentValue });
    }
    const xirrPct = flows.length >= 2 ? calculateXirr(flows) : 0;

    const observed30DayReturn = observedReturn(prices, 30);
    const observed90DayReturn = observedReturn(prices, 90);
    const quoteDate = holding.quote_date || prices.at(-1)?.date || null;
    const lastPriceDate = prices.at(-1)?.date || null;
    const historyQuoteGapPct = currentPrice > 0 && prices.at(-1)?.close > 0
      ? Math.abs(prices.at(-1).close / currentPrice - 1) * 100
      : null;
    const historyAgeDays = lastPriceDate && today
      ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastPriceDate}T00:00:00Z`)) / 86400000)
      : null;
    const staleHistory = historyAgeDays === null || historyAgeDays > 10 || historyAgeDays < 0;
    const inconsistentLatestPrice = historyAgeDays !== null && historyAgeDays <= 3
      && historyQuoteGapPct !== null && historyQuoteGapPct > 45;

    const symClean = cleanSym(holding.symbol);
    const funds = fundamentalsMap[symClean] || { status: 'UNAVAILABLE', source: null, observations: [] };

    return {
      holdingId: String(holding.id),
      symbol: holding.symbol,
      name: holding.name || holding.symbol,
      sector: resolveEquitySector({ holdingSector: holding.sector, meta, fundamentals: funds, name: holding.name, symbol: holding.symbol }),
      market_cap: (holding.market_cap && holding.market_cap !== 'Unknown')
        ? holding.market_cap
        : (meta?.mcap_category && meta.mcap_category !== 'Unknown')
          ? meta.mcap_category
          : (meta?.capitalisation && meta.capitalisation !== 'Unknown')
            ? meta.capitalisation
            : 'Small Cap',
      market_cap_cr: meta?.market_cap || null,
      quantity,
      currentPrice: nativeCurrentPrice,
      currentValue: nativeCurrentValue,
      currentValueINR,
      investedValue: nativeInvestedValue,
      investedValueINR,
      avgBuyPrice: quantity > 0 ? (nativeInvestedValue / quantity) : (Number(holding.avg_buy_price) || 0),
      xirrPct,
      market: isUs ? 'US' : 'IN',
      currency,
      nsePrice: Number(holding.nse_price) || 0,
      bsePrice: Number(holding.bse_price) || 0,
      dayChange: holding.day_change !== undefined ? Number(holding.day_change) : undefined,
      dayChangePct: holding.day_change_pct !== undefined ? Number(holding.day_change_pct) : undefined,
      quoteDate,
      history: prices.slice(-252).map(row => ({ date: row.date, price: row.close })),
      observed30DayReturn,
      observed90DayReturn,
      ...trend,
      ...(staleHistory ? {
        state: 'DATA_UNAVAILABLE',
        dataQuality: historyAgeDays === null ? 'MISSING_PRICE_HISTORY' : 'STALE_PRICE_HISTORY',
        invalidation: `Latest stored daily close is ${historyAgeDays ?? 'unknown'} calendar days old; refresh prices before evaluating exit rules.`
      } : {}),
      ...(inconsistentLatestPrice ? {
        state: 'DATA_UNAVAILABLE',
        dataQuality: 'PRICE_HISTORY_QUOTE_MISMATCH',
        invalidation: `Latest stored close differs from the holding quote by ${historyQuoteGapPct.toFixed(1)}%. Reconcile quotes before evaluating trend rules.`
      } : {}),
      historyQuoteGapPct,
      latestStoredClose: prices.at(-1)?.close ?? null,
      historyAgeDays,
      latestCorpAction: latestCorpActionTx ? {
        type: String(latestCorpActionTx.type || '').toUpperCase(),
        date: latestCorpActionTx.date,
        quantity: Number(latestCorpActionTx.quantity) || 0
      } : null,
      fundamentals: funds,
      ruleVersion: STOCK_EXIT_RULE_VERSION
    };
  });

  const totalValue = interim.reduce((sum, item) => sum + item.currentValueINR, 0);

  return interim.map(item => {
    const currentWeightPct = totalValue > 0 ? item.currentValueINR / totalValue * 100 : 0;
    let state = item.state;
    let action = 'MONITOR';

    // 1. Transaction Ledger Audit for Staged Execution & Accumulation Tracking
    const holdingRow = holdings.find(h => String(h.id) === item.holdingId) || item;
    const holdingTxs = getHoldingTxs(holdingRow);
    const ledgerAudit = auditRecentLedgerActivity(holdingRow, holdingTxs, today);

    // Fresh buy tracking: identify positions bought within the last 5 trading days
    const buyTxs = holdingTxs.filter(t => ['BUY', 'INVESTMENT', 'INVESTMENT (SIP)'].includes(t.type)).sort((a,b) => (a.date || '').localeCompare(b.date || ''));
    const latestBuy = buyTxs.at(-1);
    const latestBuyDate = latestBuy?.date || null;
    const rawLatestBuyPrice = Number(latestBuy?.price) || Number(holdingRow.avg_buy_price) || Number(item.avgBuyPrice) || item.currentPrice;
    const hasCorpActionAfterLatestBuy = Boolean(
      latestBuyDate && item.latestCorpAction?.date && item.latestCorpAction.date >= latestBuyDate
    );
    const latestBuyPrice = hasCorpActionAfterLatestBuy
      ? (Number(item.avgBuyPrice) || Number(holdingRow.avg_buy_price) || rawLatestBuyPrice)
      : rawLatestBuyPrice;
    const pnlFromLatestBuyPct = latestBuyPrice > 0 ? Number(((item.currentPrice / latestBuyPrice - 1) * 100).toFixed(2)) : 0;
    const hasKnownCostBasis = Boolean(latestBuy?.price || Number(holdingRow.avg_buy_price) > 0 || Number(item.avgBuyPrice) > 0);
    const overallAvgPrice = Number(item.avgBuyPrice) || Number(holdingRow.avg_buy_price) || latestBuyPrice;
    const overallPnlPct = (hasKnownCostBasis && overallAvgPrice > 0 && item.currentPrice > 0)
      ? Number(((item.currentPrice / overallAvgPrice - 1) * 100).toFixed(2))
      : pnlFromLatestBuyPct;
    
    // Count actual trading days since latest purchase
    const tradingDatesSinceBuy = (item.history || []).map(r => r.date).filter(d => latestBuyDate && d >= latestBuyDate && d <= today);
    const tradingDaysSinceBuy = latestBuyDate ? Math.max(0, tradingDatesSinceBuy.length - 1) : 999;
    const isRecentBuy = Boolean(latestBuyDate && tradingDaysSinceBuy <= 5);

    // 2. Confluence Decision State Evaluation
    const isStage2Bull = item.weinsteinStage === 2;
    const isStage4Bear = item.weinsteinStage === 4;
    const isTechBreakdown = item.state === 'TECHNICAL_TRIM_CANDIDATE';
    const stopFloorPrice = item.trailingFloorPrice || item.chandelierStopPrice;
    const isStopFloorBreached = stopFloorPrice !== null
      && stopFloorPrice !== undefined
      && item.currentPrice <= stopFloorPrice;
    // Rigorous fundamental decay definition:
    // 1. Severe PAT collapse (< -25% YoY)
    // 2. Margin squeeze with earnings drop (OPM contracting AND YoY PAT < -10%)
    // 3. Dual contraction (Sales < -10% AND YoY PAT < -10%)
    const isSeverePatCollapse = item.fundamentals?.yoyPatGrowthPct !== null && item.fundamentals?.yoyPatGrowthPct !== undefined && item.fundamentals?.yoyPatGrowthPct < -25;
    const isMarginDecayWithEarningsDrop = item.fundamentals?.opmTrendDirection === 'CONTRACTING' && (item.fundamentals?.yoyPatGrowthPct !== null && item.fundamentals?.yoyPatGrowthPct !== undefined && item.fundamentals?.yoyPatGrowthPct < -10);
    const isDualContraction = item.fundamentals?.yoySalesGrowthPct !== null && item.fundamentals?.yoySalesGrowthPct !== undefined && item.fundamentals?.yoySalesGrowthPct < -10
      && item.fundamentals?.yoyPatGrowthPct !== null && item.fundamentals?.yoyPatGrowthPct !== undefined && item.fundamentals?.yoyPatGrowthPct < -10;
    const isFundsDecaying = isSeverePatCollapse || isMarginDecayWithEarningsDrop || isDualContraction;
    const isGovernanceRedFlag = item.fundamentals?.promoterPledgePct > 20;
    const has4RedBreakdown = Boolean(item.has4RedCandlesBelow21Ema);
    const isDataUnavailable = item.state === 'DATA_UNAVAILABLE' && (!item.isIpo || item.dailyObservations < 10 || item.dataQuality === 'PRICE_HISTORY_QUOTE_MISMATCH' || item.dataQuality === 'INSUFFICIENT_HISTORY');
    const isIpoHolding = Boolean(!isDataUnavailable && item.isIpo && item.dailyObservations >= 10 && item.dataQuality !== 'PRICE_HISTORY_QUOTE_MISMATCH');
    const hasProfitCushion = !hasKnownCostBasis || (overallPnlPct !== null && overallPnlPct !== undefined && Number(overallPnlPct) >= 15);

    const isWeeklyBelow10Pct = Boolean(hasKnownCostBasis && !hasProfitCushion && item.weeklyClose > 0 && overallAvgPrice > 0 && item.weeklyClose <= overallAvgPrice * 0.90);
    const is2WkBelowSma30 = Boolean((item.weeksBelowAverage >= 2 && item.sma30Week > 0) || isTechBreakdown);

    // 2. Option A (OptA2) Weekly-Close + Catastrophe GTT Decision Evaluation (100% Unified Exit)
    if (isDataUnavailable) {
      state = 'DATA_UNAVAILABLE';
      action = 'NO_RECOMMENDATION';
    } else if (isIpoHolding) {
      // Adaptive IPO Protection (Option A): -15% Catastrophe GTT or -10% Friday Close when unproven; weekly trailing break if in profit
      if (overallPnlPct <= -20.0 || (item.ipoLow > 0 && item.currentPrice < item.ipoLow * 0.85)) {
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (hasKnownCostBasis && overallPnlPct <= -15.0) {
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (isWeeklyBelow10Pct) {
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (isRecentBuy && overallPnlPct < 0) {
        state = 'NORMAL';
        action = 'ACCUMULATION_RETEST';
      } else if (hasProfitCushion && item.trailingFloorPrice > 0 && item.weeklyClose > 0 && item.weeklyClose <= item.trailingFloorPrice) {
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else {
        state = 'NORMAL';
        action = 'HOLD_AND_COMPOUND';
      }
    } else {
      // Option A Institutional Weekly Trend & Catastrophe GTT Engine
      if (hasKnownCostBasis && overallPnlPct !== null && overallPnlPct !== undefined && overallPnlPct <= -15.0) {
        // -15% Intraday Catastrophe GTT: Exit 100% immediately to cap black-swan downside
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (isWeeklyBelow10Pct) {
        // -10% Friday Weekly Close Failure (< +15% unproven): Exit 100% cleanly
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (!hasProfitCushion && (is2WkBelowSma30 && isStage4Bear)) {
        // Structural bear breakdown on unproven holding
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (!hasProfitCushion) {
        // Unproven (< +15%): Ignore weekday wicks above -15% catastrophe GTT; review -10% on completed Friday close
        state = 'NORMAL';
        action = isRecentBuy && overallPnlPct < 0 ? 'ACCUMULATION_RETEST' : 'HOLD_AND_COMPOUND';
      } else if (is2WkBelowSma30 || ((isTechBreakdown || isStage4Bear) && (isFundsDecaying || isGovernanceRedFlag))) {
        // Proven Winner (>= +15%): 2 consecutive Friday weekly closes below 30w-SMA -> 100% Exit
        state = 'FULL_EXIT_CANDIDATE';
        action = 'FULL_EXIT';
      } else if (item.weeksBelowAverage === 1 || item.state === 'WATCH') {
        // 1 weekly close below 30w-SMA: Watch only, await 2nd Friday close before selling
        state = 'WATCH';
        action = 'MONITOR';
      } else {
        // Healthy Winner Compounding: Ignore all weekday volatility and let compounders run 100%
        state = 'NORMAL';
        action = 'HOLD_AND_COMPOUND';
      }
    }

    // 3. Dynamic Logical Sizing & Staged Exit Plan Construction
    const baseSizing = deriveLogicalTrimQuantity({
      currentQuantity: item.quantity,
      currentPrice: item.currentPrice,
      peak20WeekPrice: item.peak20WeekPrice,
      sma30Week: item.sma30Week,
      drawdownFrom20WeekHighPct: item.drawdownFrom20WeekHighPct,
      state,
      fundamentals: item.fundamentals,
      config,
      currentWeightPct,
      totalPortfolioValue: totalValue
    });

    const stagedExitPlan = buildStagedExitPlan({
      holding: item,
      currentPrice: item.currentPrice,
      peak20WeekPrice: item.peak20WeekPrice,
      sma30Week: item.sma30Week,
      chandelierStopPrice: item.chandelierStopPrice,
      trailingFloorPrice: item.trailingFloorPrice,
      state,
      action,
      isRecentBuy,
      pnlFromLatestBuyPct: overallPnlPct,
      suggestedSellQuantity: baseSizing.quantity || 0,
      sizingRatio: baseSizing.ratio,
      sizingMethod: baseSizing.method,
      ledgerAudit
    });

    let suggestedSellQuantity = null;
    let sizingMethod = baseSizing.method;

    const isT1Done = stagedExitPlan.tranche1?.status === 'COMPLETED';
    const isT2Ready = stagedExitPlan.tranche2?.status === 'READY';

    if (action === 'ACCUMULATION_RETEST') {
      suggestedSellQuantity = 0;
      sizingMethod = `Fresh buy within 5-day noise corridor (P&L ${pnlFromLatestBuyPct >= 0 ? '+' : ''}${pnlFromLatestBuyPct}%). Holding through initial retest volatility without premature exit.`;
    } else if (state === 'FULL_EXIT_CANDIDATE' || action === 'FULL_EXIT') {
      suggestedSellQuantity = item.quantity;
      sizingMethod = `M6 Unified 100% Exit (${item.quantity} shares) triggered cleanly by confirmed capital-defense or weekly 30w-SMA rule.`;
    } else if (config?.maxPositionWeightPct && currentWeightPct > config.maxPositionWeightPct && baseSizing.quantity > 0) {
      state = 'PORTFOLIO_RISK_TRIM';
      action = 'REVIEW_RISK_TRIM';
      suggestedSellQuantity = baseSizing.quantity;
      sizingMethod = baseSizing.method;
    } else if (state === 'WATCH' || action === 'MONITOR') {
      suggestedSellQuantity = null;
      sizingMethod = `Watch (1 weekly close < 30w-SMA): Await 2nd consecutive Friday weekly close below ₹${Number(item.sma30Week || 0).toFixed(2)} before selling.`;
    } else if (action === 'HOLD_AND_COMPOUND') {
      suggestedSellQuantity = null;
      sizingMethod = stagedExitPlan.tranche1?.executionNote || `Holding 100% (${item.quantity} shares) cleanly above M6 trigger ₹${stagedExitPlan.tranche1?.triggerPrice || '—'}.`;
    }

    // 5. Principal Harvest ("Free Ride") Option
    const principalHarvest = calculatePrincipalHarvest(item, item.currentPrice, item.investedValueINR);

    // 6. Anti-Early-Exit Compounding Shield
    const compoundingShield = {
      isActive: (state === 'NORMAL' && (isStage2Bull || (isIpoHolding && !isStopFloorBreached && !has4RedBreakdown))),
      title: isIpoHolding ? 'Compounding Active (Adaptive IPO Base)' : 'Compounding Active (Stage 2 Bull)',
      message: isIpoHolding
        ? 'This holding is in a healthy post-listing adaptive base trading safely above its trailing stop floor. Trailing stop protection is active.'
        : 'This holding is in a healthy Stage 2 structural uptrend trading above its trailing safety corridor. Standard bull market consolidations (-15% to -25%) are normal volatility in high-growth Indian compounders. Do not cut early.',
      trailingFloorPrice: item.trailingFloorPrice,
      bufferToTrailingFloorPct: item.bufferToTrailingFloorPct
    };

    // 7. Human-Readable Explanation
    let explanation = '';
    if (state === 'DATA_UNAVAILABLE') {
      explanation = item.invalidation || 'Insufficient price history to evaluate trend.';
    } else if (action === 'ACCUMULATION_RETEST') {
      explanation = `Fresh buy within 5-day noise corridor (P&L ${pnlFromLatestBuyPct >= 0 ? '+' : ''}${pnlFromLatestBuyPct}%). Holding through initial retest volatility without premature exit.`;
    } else if (isT1Done && !isT2Ready && suggestedSellQuantity === 0) {
      explanation = `Tranche 1 trim completed (${ledgerAudit.recentSharesSold} shares sold). Holding core balance of ${item.quantity} shares; final Tranche 2 exit triggers if price breaches 30-week SMA at ₹${stagedExitPlan.tranche2?.triggerPrice}.`;
    } else if (isT2Ready) {
      explanation = `Structural trend breakdown below 30-week SMA (CMP ₹${item.currentPrice.toFixed(2)} vs SMA ₹${stagedExitPlan.tranche2?.triggerPrice}). Review final Tranche 2 exit of remaining ${suggestedSellQuantity} shares.`;
    } else if (pnlFromLatestBuyPct <= -8.0 && state === 'TECHNICAL_TRIM_CANDIDATE') {
      explanation = `Hard risk circuit-breaker: Position is down ${Math.abs(pnlFromLatestBuyPct)}% from entry (CMP ₹${item.currentPrice.toFixed(2)} vs entry ₹${latestBuyPrice.toFixed(2)}), exceeding the 8.0% risk buffer. Review defensive Tranche 1 trim (${suggestedSellQuantity} shares).`;
    } else if (state === 'PORTFOLIO_RISK_TRIM') {
      explanation = `Position weight is ${currentWeightPct.toFixed(2)}%, above your ${config.maxPositionWeightPct}% risk ceiling. The system calculates trimming ${suggestedSellQuantity} shares to return allocation to target ceiling.`;
    } else if (isStopFloorBreached && state === 'TECHNICAL_TRIM_CANDIDATE') {
      const dropPct = stopFloorPrice > 0 ? (((stopFloorPrice - item.currentPrice) / stopFloorPrice) * 100).toFixed(1) : '—';
      explanation = `Trailing stop floor breached! Live CMP ₹${item.currentPrice.toFixed(2)} is ${dropPct}% below stop floor ₹${stopFloorPrice.toFixed(2)}. Review selling ${suggestedSellQuantity} shares (${stagedExitPlan.catchUpSellQuantity > stagedExitPlan.tranche1?.targetShares ? 'staged multi-tranche catch-up' : 'Tranche 1 trim'}); no order is placed automatically.`;
    } else if (has4RedBreakdown && state === 'TECHNICAL_TRIM_CANDIDATE') {
      explanation = `Short-term breakdown: 4 consecutive daily red candles closed below 21-day EMA (${item.distanceToDailyEma21Pct}% below EMA). Review trimming Tranche 1 (${suggestedSellQuantity} shares) to de-risk.`;
    } else if (compoundingShield.isActive) {
      explanation = isIpoHolding
        ? (hasProfitCushion
            ? `Adaptive IPO Shield Active: Trading safely above adaptive trailing floor (+${item.bufferToTrailingFloorPct}% buffer to stop ₹${item.trailingFloorPrice}).`
            : `Adaptive IPO Shield Active: Catastrophe GTT at ₹${stagedExitPlan.tranche1?.triggerPrice} (-15% intraday) / Friday close exit at ₹${stagedExitPlan.tranche1?.weeklyTriggerPrice} (-10%).`)
        : (hasProfitCushion
            ? `Compounding Active: Holding 100% above 30w-SMA (₹${Number(item.sma30Week || 0).toFixed(2)}). Catastrophe GTT at ₹${stagedExitPlan.tranche1?.triggerPrice} (-7% wick buffer).`
            : `Above catastrophe GTT (₹${overallAvgPrice > 0 ? (overallAvgPrice * 0.85).toFixed(2) : '—'}) / Friday -10% (₹${overallAvgPrice > 0 ? (overallAvgPrice * 0.90).toFixed(2) : '—'}). Hold 100%.`);
    } else if (state === 'TECHNICAL_TRIM_CANDIDATE') {
      explanation = `Three completed weekly closes are below a falling 30-week average (CMP ₹${item.currentPrice} vs SMA ₹${item.sma30Week?.toFixed(1)}). Review trimming Tranche 1 (${suggestedSellQuantity} shares) while letting core position ride.`;
    } else if (state === 'FUNDAMENTAL_TRIM_CANDIDATE') {
      const patDrop = item.fundamentals?.yoyPatGrowthPct;
      const patNote = patDrop !== null && patDrop !== undefined ? ` (YoY PAT ${patDrop > 0 ? `+${patDrop}%` : `${patDrop}%`})` : '';
      explanation = `Fundamentals show earnings deterioration (${item.fundamentals?.opmTrendDirection?.toLowerCase()} margins at ${item.fundamentals?.latestOpmPct || '—'}%${patNote}). Review trimming ${suggestedSellQuantity} shares in line with earnings deceleration.`;
    } else if (state === 'FULL_EXIT_CANDIDATE') {
      if (hasKnownCostBasis && overallPnlPct <= -15.0) {
        explanation = `-15% Catastrophe GTT Breached: Down ${overallPnlPct}% vs Avg ₹${overallAvgPrice.toFixed(2)}. Exit 100% (${suggestedSellQuantity} shs).`;
      } else if (isWeeklyBelow10Pct) {
        explanation = `-10% Friday Weekly Close Failure: Closed week at ₹${item.weeklyClose?.toFixed(2)} vs Avg ₹${overallAvgPrice.toFixed(2)}. Exit 100% (${suggestedSellQuantity} shs).`;
      } else if (is2WkBelowSma30) {
        explanation = `${item.weeksBelowAverage >= 2 ? '2 Consecutive Weekly Closes' : 'Confirmed Trend Break'} Below 30w-SMA (₹${Number(item.sma30Week || 0).toFixed(2)}). Exit 100% (${suggestedSellQuantity} shs).`;
      } else {
        explanation = `Bearish breakdown with fundamental deterioration. Exit 100% (${suggestedSellQuantity} shs).`;
      }
    } else if (state === 'WATCH') {
      explanation = `1 weekly close below 30w-SMA (₹${Number(item.sma30Week || 0).toFixed(2)}). Awaiting 2nd Friday close before exit.`;
    } else {
      explanation = hasProfitCushion
        ? `Healthy winner (+${overallPnlPct}%): Hold 100% through daily noise above 30w-SMA (₹${Number(item.sma30Week || 0).toFixed(2)}). Catastrophe GTT ₹${stagedExitPlan.tranche1?.triggerPrice}.`
        : `Above catastrophe GTT (₹${overallAvgPrice > 0 ? (overallAvgPrice * 0.85).toFixed(2) : '—'}) / Friday -10% (₹${overallAvgPrice > 0 ? (overallAvgPrice * 0.90).toFixed(2) : '—'}). Hold 100%.`;
    }

    return {
      ...item,
      state,
      action,
      currentWeightPct,
      suggestedSellQuantity,
      sizingMethod,
      referencePrice: item.currentPrice,
      referencePriceDate: item.quoteDate,
      estimatedGrossProceedsINR: suggestedSellQuantity ? suggestedSellQuantity * item.currentPrice : null,
      technicalState: item.state,
      stopFloorBreached: isStopFloorBreached,
      has4RedBreakdown,
      isRecentBuy,
      pnlFromLatestBuyPct,
      latestBuyPrice,
      latestBuyDate,
      tradingDaysSinceBuy,
      liveBufferToTrailingFloorPct: item.trailingFloorPrice > 0
        ? Number(((item.currentPrice / item.trailingFloorPrice - 1) * 100).toFixed(2))
        : null,
      tag4Red21Ema: item.has4RedCandlesBelow21Ema ? '4 Red < 21 EMA' : null,
      explanation,
      stagedExitPlan,
      // Flat multi-stage share breakdown for direct access across UI, Action Plan, and CSV
      tranche1Shares: stagedExitPlan.tranche1?.targetShares || 0,
      tranche1Trigger: stagedExitPlan.tranche1?.triggerPrice || 0,
      tranche1Status: stagedExitPlan.tranche1?.status || 'PENDING',
      tranche2Shares: stagedExitPlan.tranche2?.targetShares || 0,
      tranche2Trigger: stagedExitPlan.tranche2?.triggerPrice || 0,
      tranche2Status: stagedExitPlan.tranche2?.status || 'PENDING',
      totalActionShares: suggestedSellQuantity || 0,
      principalHarvest,
      compoundingShield,
      invalidation: item.invalidation || 'Review rules'
    };
  });
}

export function buildPortfolioSummary(analyses) {
  const totalValueINR = analyses.reduce((sum, item) => sum + item.currentValueINR, 0);
  const totalCostINR = analyses.reduce((sum, item) => sum + item.investedValueINR, 0);
  const counts = analyses.reduce((result, item) => {
    result[item.state] = (result[item.state] || 0) + 1;
    return result;
  }, {});
  return {
    activePositions: analyses.length,
    totalValueINR,
    totalCostINR,
    unrealizedPnlINR: totalValueINR - totalCostINR,
    states: counts,
    compoundingCount: analyses.filter(item => item.compoundingShield?.isActive).length,
    stopFloorBreachesCount: analyses.filter(item => item.stopFloorBreached).length,
    fourRedBelow21EmaCount: analyses.filter(item => item.has4RedCandlesBelow21Ema).length,
    withPriceHistory: analyses.filter(item => item.weeklyObservations > 0).length,
    fundamentalsAvailable: analyses.filter(item => item.fundamentals.status === 'AVAILABLE').length
  };
}

/**
 * Single Canonical Catastrophe-GTT & Weekly-Close Alert Resolver (Option A / OptA2).
 * Separates broker intraday catastrophe GTT (noise-buffered) from Friday close exit alerts,
 * guarantees 100% parity with Sell Analysis, and resets legacy non-Option-A GTT tiers cleanly.
 */
export function resolveCanonicalGttOrder(a, activeGtt = null) {
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const cmp = Number(a.currentPrice || a.cmp) || 0;
  const avg = Number(a.avgBuyPrice) || 0;
  const qty = Number(a.quantity || a.qty) || 0;
  const val = round2(qty * cmp);
  const pnlPct = avg > 0 && cmp > 0 ? round2(((cmp - avg) / avg) * 100) : round2(Number(a.pnlPct) || 0);

  const ema50 = round2(a.ema50 || a.daily21Ema?.ema50 || 0);
  const sma30 = round2(a.sma30Week || a.sma30 || 0);
  const atrFloor = round2(a.trailingFloorPrice || a.chandelierStopPrice || 0);

  const t1Trigger = round2(a.stagedExitPlan?.tranche1?.triggerPrice || a.tranche1Trigger || 0);
  const hasProfitCushion = avg <= 0 || pnlPct >= 15;

  let action = 'MAINTAIN GTT SL';
  let actionType = 'MAINTAIN';
  let targetSlPrice = 0;
  const targetQty = qty;
  let trancheStage = 'CATASTROPHE GTT (-15%)';
  let tier = 'INITIAL_15PCT';
  let reason = '';
  let badgeColor = 'amber';
  let weeklyExitPrice = 0;
  let weeklyExitRule = '';

  if (hasProfitCushion) {
    targetSlPrice = resolveWinnerStopTarget({ cmp, avg, sma30, atrFloor, t1Trigger });
    weeklyExitPrice = sma30 > 0 ? sma30 : targetSlPrice;
    weeklyExitRule = '2 Fri closes < 30w-SMA';
    const isAvgFloorActive = avg > 0 && sma30 > 0 && round2(avg * 0.85) > round2(sma30 * 0.93);
    trancheStage = isAvgFloorActive ? '30W-SMA EXIT · -15% AVG CAT. GTT' : '30W-SMA EXIT · -7% CAT. GTT';
    tier = 'SMA30_TREND_EXIT';
    action = isAvgFloorActive ? 'SET CAT. GTT -> -15% AVG (100%)' : 'SET CAT. GTT -> 30W-SMA -7% (100%)';
    actionType = 'AMEND_CORE_RUNNER';
    badgeColor = 'cyan';
    reason = isAvgFloorActive
      ? `Winner (+${pnlPct.toFixed(1)}%): Close alert 2 Fri < 30w-SMA (₹${weeklyExitPrice.toFixed(2)}). Catastrophe GTT at ₹${targetSlPrice.toFixed(2)} (-15% vs avg; 30w-SMA lags).`
      : `Winner (+${pnlPct.toFixed(1)}%): Close alert 2 Fri < 30w-SMA (₹${weeklyExitPrice.toFixed(2)}). Catastrophe GTT at ₹${targetSlPrice.toFixed(2)} (-7% wick buffer below 30w-SMA).`;
  } else {
    targetSlPrice = avg > 0 ? round2(avg * 0.85) : (t1Trigger > 0 ? t1Trigger : round2(cmp * 0.85));
    weeklyExitPrice = avg > 0 ? round2(avg * 0.90) : (cmp > 0 ? round2(cmp * 0.90) : targetSlPrice);
    weeklyExitRule = 'Fri close <= -10%';
    trancheStage = 'CATASTROPHE GTT (-15%) · FRI -10%';
    tier = 'INITIAL_15PCT';
    action = 'SET CAT. GTT -> -15% (100%)';
    actionType = 'SET_INITIAL';
    badgeColor = 'amber';
    reason = `Unproven (< +15% gain): Catastrophe GTT at ₹${targetSlPrice.toFixed(2)} (-15% intraday); exit alert at ₹${weeklyExitPrice.toFixed(2)} (-10% Friday close).`;
  }

  const activeGttPrice = activeGtt && Number(activeGtt.triggerPrice) > 0 ? round2(Number(activeGtt.triggerPrice)) : null;
  const activeGttQty = activeGtt && Number(activeGtt.targetQty) > 0 ? Number(activeGtt.targetQty) : null;
  const setAtDate = activeGtt?.setAt ? String(activeGtt.setAt).slice(0, 10) : null;
  const isLegacyGttTier = Boolean(activeGtt?.tier && !CANONICAL_GTT_TIERS.has(activeGtt.tier));
  const hasPostGttCorpAction = Boolean(
    activeGttPrice !== null && a.latestCorpAction?.date && (!setAtDate || a.latestCorpAction.date >= setAtDate)
  );
  const isActiveGttInvalidAboveCmp = Boolean(
    activeGttPrice !== null && cmp > 0 && activeGttPrice >= cmp && targetSlPrice < cmp
  );
  const isTierTransition = Boolean(activeGtt?.tier && activeGtt.tier !== tier);

  // Only ratchet upward on valid, SAME canonical-tier GTTs; NEVER lock legacy INITIAL_8PCT / INITIAL_10PCT / BREAKEVEN_LOCK above Option A.
  if (!isLegacyGttTier && !isTierTransition && !isActiveGttInvalidAboveCmp && !hasPostGttCorpAction && cmp > 0 && targetSlPrice < cmp) {
    if (activeGttPrice !== null && targetSlPrice < activeGttPrice && activeGttPrice < cmp) {
      targetSlPrice = activeGttPrice;
    }
  }

  const isPriceBelowCatGtt = cmp > 0 && targetSlPrice > 0 && cmp <= targetSlPrice;
  const isMidWeekWatch = Boolean(
    !isPriceBelowCatGtt && weeklyExitPrice > 0 && cmp > 0 && cmp <= weeklyExitPrice
  );
  const isConfirmedExit = a.state === 'FULL_EXIT_CANDIDATE' || a.action === 'FULL_EXIT' || isPriceBelowCatGtt;
  let gttStatus = 'ACTION_REQUIRED_NEW';
  let gttStatusLabel = 'ACTION: SET NEW GTT';
  let gttStatusBadge = 'amber';
  let slDelta = 0;
  let slDeltaPct = 0;
  let isActionRequired = true;

  const formatSignedRupees = (val) => `${val >= 0 ? '+' : '-'}₹${Math.abs(val).toFixed(2)}`;
  const hasMeaningfulReset = activeGttPrice !== null
    && Math.abs(targetSlPrice - activeGttPrice) >= Math.max(0.50, activeGttPrice * 0.005);

  if (isConfirmedExit) {
    gttStatus = 'STOP_BREACHED_SELL_NOW';
    gttStatusLabel = 'STOP BREACHED — SELL NOW';
    gttStatusBadge = 'rose';
    isActionRequired = true;
    action = 'EXECUTE 100% EXIT NOW';
    reason = `FULL EXIT TRIGGERED: Exit 100% (${targetQty} shs) at CMP ₹${cmp.toFixed(2)} (Cat. GTT ₹${targetSlPrice.toFixed(2)} / Fri alert ₹${weeklyExitPrice.toFixed(2)}).`;
  } else if (!activeGttPrice) {
    gttStatus = 'ACTION_REQUIRED_NEW';
    gttStatusLabel = 'ACTION: SET NEW GTT';
    gttStatusBadge = 'amber';
    isActionRequired = true;
  } else if (hasPostGttCorpAction || isActiveGttInvalidAboveCmp) {
    slDelta = round2(targetSlPrice - activeGttPrice);
    slDeltaPct = round2(((targetSlPrice - activeGttPrice) / activeGttPrice) * 100);
    gttStatus = 'ACTION_REQUIRED_AMEND';
    gttStatusLabel = hasPostGttCorpAction ? `RE-SET GTT (POST-${a.latestCorpAction.type})` : 'AMEND GTT (> CMP)';
    gttStatusBadge = 'amber';
    isActionRequired = true;
    reason = hasPostGttCorpAction
      ? `${a.latestCorpAction.type} adjustment (${a.latestCorpAction.date}): Broker GTT ₹${activeGttPrice.toFixed(2)} is stale/pre-${a.latestCorpAction.type}; reset to ₹${targetSlPrice.toFixed(2)} (${targetQty} shs).`
      : `Broker GTT trigger ₹${activeGttPrice.toFixed(2)} sits at/above CMP ₹${cmp.toFixed(2)}; reset to ₹${targetSlPrice.toFixed(2)} (${targetQty} shs).`;
  } else if (isLegacyGttTier && (hasMeaningfulReset || (activeGttQty !== null && activeGttQty !== targetQty))) {
    slDelta = round2(targetSlPrice - activeGttPrice);
    slDeltaPct = round2(((targetSlPrice - activeGttPrice) / activeGttPrice) * 100);
    gttStatus = 'ACTION_REQUIRED_AMEND';
    gttStatusLabel = `RESET LEGACY (${formatSignedRupees(slDelta)})`;
    gttStatusBadge = slDelta < 0 ? 'amber' : 'cyan';
    isActionRequired = true;
    reason = `Legacy ${activeGtt.tier} GTT (₹${activeGttPrice.toFixed(2)}) reset to Option A ${tier === 'SMA30_TREND_EXIT' ? '30w-SMA -7% Cat. GTT' : '-15% Cat. GTT'} at ₹${targetSlPrice.toFixed(2)} (${targetQty} shs). Fri alert: ₹${weeklyExitPrice.toFixed(2)} (${weeklyExitRule}).`;
  } else if (isTierTransition && hasMeaningfulReset) {
    slDelta = round2(targetSlPrice - activeGttPrice);
    slDeltaPct = round2(((targetSlPrice - activeGttPrice) / activeGttPrice) * 100);
    gttStatus = 'ACTION_REQUIRED_AMEND';
    gttStatusLabel = tier === 'SMA30_TREND_EXIT' ? 'AMEND GTT (30W-SMA -7%)' : 'AMEND GTT (-15% CAT.)';
    gttStatusBadge = 'cyan';
    isActionRequired = true;
    reason = `${tier === 'SMA30_TREND_EXIT' ? `Graduated to Winner (+${pnlPct.toFixed(1)}%)` : 'Returned below +15% cushion'}: Update Cat. GTT from ₹${activeGttPrice.toFixed(2)} to ₹${targetSlPrice.toFixed(2)} (${targetQty} shs). Fri alert: ₹${weeklyExitPrice.toFixed(2)} (${weeklyExitRule}).`;
  } else if (targetSlPrice >= round2(activeGttPrice * 1.005) || (activeGttQty !== null && activeGttQty !== targetQty)) {
    slDelta = round2(targetSlPrice - activeGttPrice);
    slDeltaPct = round2(((targetSlPrice - activeGttPrice) / activeGttPrice) * 100);
    gttStatus = 'ACTION_REQUIRED_AMEND';
    gttStatusLabel = Math.abs(slDelta) >= 0.5 ? `AMEND GTT (${formatSignedRupees(slDelta)})` : `AMEND GTT (${targetQty} shs)`;
    gttStatusBadge = 'emerald';
    isActionRequired = true;
    reason = `GTT Amendment: Catastrophe trigger ₹${targetSlPrice.toFixed(2)} for ${targetQty} shs (Broker: ₹${activeGttPrice.toFixed(2)}). ${reason}`;
  } else if (isMidWeekWatch) {
    gttStatus = 'WATCH_WEEKLY_CLOSE';
    gttStatusLabel = 'WATCH (AWAIT FRI CLOSE)';
    gttStatusBadge = 'amber';
    isActionRequired = false;
    reason = `Mid-week test below Fri alert ₹${weeklyExitPrice.toFixed(2)} (${weeklyExitRule}). Catastrophe GTT remains at ₹${targetSlPrice.toFixed(2)}.`;
  } else {
    gttStatus = 'UP_TO_DATE';
    gttStatusLabel = 'IN SYNC (ACTIVE)';
    gttStatusBadge = 'slate';
    isActionRequired = false;
    reason = `Cat. GTT Active: ₹${activeGttPrice.toFixed(2)} (${targetQty} shs). Fri close alert: ₹${weeklyExitPrice.toFixed(2)} (${weeklyExitRule}).`;
  }

  const distanceToSlPct = cmp > 0 && targetSlPrice > 0 ? Number((((cmp - targetSlPrice) / cmp) * 100).toFixed(2)) : 0;
  const isNearSl = isConfirmedExit || (distanceToSlPct <= 3.0 && distanceToSlPct >= 0);

  return {
    symbol: a.symbol,
    canonicalSymbol: resolveCanonicalBaseSymbol(a.symbol),
    name: a.name,
    qty,
    targetQty,
    trancheStage,
    cmp,
    avgBuyPrice: round2(avg),
    val,
    pnlPct,
    targetSlPrice,
    weeklyExitPrice,
    weeklyExitRule,
    isMidWeekWatch,
    isLegacyGttTier,
    legacyTier: isLegacyGttTier ? activeGtt.tier : null,
    tier,
    action,
    actionLabel: action,
    actionType,
    distanceToSlPct,
    slBufferPct: distanceToSlPct,
    isNearSl,
    isBreached: isConfirmedExit,
    badgeColor,
    reason,
    rationale: reason,
    ema50,
    sma30,
    weinsteinStage: a.weinsteinStage || 2,
    sector: a.sector ? normalizeSector(a.sector) : resolveEquitySector({ meta: a, fundamentals: a.fundamentals, name: a.name, symbol: a.symbol }),
    activeGttPrice,
    activeGttSetAt: activeGtt?.setAt || null,
    gttStatus,
    gttStatusLabel,
    gttStatusBadge,
    slDelta,
    slDeltaPct,
    isActionRequired
  };
}
