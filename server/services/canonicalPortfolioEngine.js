import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from '../db.js';
import {
  fetchFxRate,
  liveQuoteCache,
  resolveHoldingPrice,
  buildCanonicalLivePriceMap,
  formatCleanQuoteDate
} from './priceEngine.js';
import { getHistoricalFxRate, getPersistedRate } from './fxRateStore.js';
import { getHistoricalPricesMap } from './historicalPriceStore.js';
import { computeHoldingValueINR } from './portfolioCalculator.js';
import { getAssetSessionStatus, getTodayIST, isUsMarketOpen } from './marketCalendar.js';
import { resolveCanonicalSector } from './stockIntelligence/buyAnalysisService.js';
import { registerCacheInvalidator } from './cacheCoordinator.js';
import { getEodLogs } from '../routes/calendar.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// RAM cache for data/asset_metadata.json (mtime-guarded)
let _localMetaCache = null;
let _localMetaMtimeMs = 0;

function getLocalAssetMetadata() {
  const localPath = path.join(__dirname, '../../data/asset_metadata.json');
  try {
    if (!fs.existsSync(localPath)) return [];
    const stat = fs.statSync(localPath);
    if (_localMetaCache && stat.mtimeMs === _localMetaMtimeMs) return _localMetaCache;
    _localMetaCache = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    _localMetaMtimeMs = stat.mtimeMs;
    return _localMetaCache;
  } catch (e) {
    console.warn('[CanonicalPortfolio] Local asset_metadata.json read error:', e.message);
    return _localMetaCache || [];
  }
}

export function resolveCanonicalMarketCap(meta = {}, holding = {}) {
  const categoryId = String(holding?.category_id || meta?.category_id || '').toLowerCase();
  const isEquity = categoryId === 'in_stocks' || categoryId === 'us_stocks' || categoryId.includes('stock') || categoryId.includes('equity');
  if (!isEquity) return null;

  if (meta?.mcap_category && meta.mcap_category !== 'Unknown') return meta.mcap_category;
  if (meta?.capitalisation && meta.capitalisation !== 'Unknown') return meta.capitalisation;
  if (holding?.market_cap && holding.market_cap !== 'Unknown') return holding.market_cap;
  const cr = Number(meta?.market_cap);
  if (cr > 0) {
    if (cr >= 500000) return 'Mega Cap';
    if (cr >= 85000) return 'Large Cap';
    if (cr >= 27500) return 'Mid Cap';
    if (cr >= 5000) return 'Small Cap';
    return 'Micro Cap';
  }
  return 'Small Cap';
}

let _canonicalCache = null;
let _canonicalCacheExpiry = 0;
let _canonicalInFlight = null;
const CANONICAL_TTL_MS = 60_000;

export function invalidateCanonicalPortfolioCache() {
  _canonicalCache = null;
  _canonicalCacheExpiry = 0;
  _canonicalInFlight = null;
}

registerCacheInvalidator('canonicalPortfolio', invalidateCanonicalPortfolioCache);

/**
 * Computes the single authoritative portfolio snapshot shared by /api/holdings and /api/summary.
 * Guarantees exact 1-to-1 cent parity across all views for invested value, current value,
 * realized P&L, unrealized P&L, and holdings quantities.
 */
export async function computeCanonicalPortfolioSnapshot({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && _canonicalCache && now < _canonicalCacheExpiry) {
    return _canonicalCache;
  }
  if (!forceRefresh && _canonicalInFlight) {
    return _canonicalInFlight;
  }

  _canonicalInFlight = (async () => {
    try {
      const [fxRate, holdings, categories, liabilities, allTxs, allDivs, dbMeta] = await Promise.all([
        fetchFxRate(),
        db.select('holdings'),
        db.select('categories'),
        db.select('liabilities'),
        db.select('transactions'),
        db.select('dividends'),
        db.select('asset_metadata').catch(() => [])
      ]);

      const catMap = {};
      (categories || []).forEach(c => { catMap[c.id] = c; });

      // Pre-group transactions by holding_id and symbol
      const txsByHolding = new Map();
      for (const t of (allTxs || [])) {
        const k1 = t.holding_id;
        const k2 = t.symbol;
        if (k1) {
          let list = txsByHolding.get(k1);
          if (!list) { list = []; txsByHolding.set(k1, list); }
          list.push(t);
        }
        if (k2 && k2 !== k1) {
          let list = txsByHolding.get(k2);
          if (!list) { list = []; txsByHolding.set(k2, list); }
          list.push(t);
        }
      }

      // Pre-group dividends by holding_id and symbol
      const divsByHolding = new Map();
      for (const d of (allDivs || [])) {
        const k1 = d.holding_id;
        const k2 = d.symbol;
        if (k1) {
          let list = divsByHolding.get(k1);
          if (!list) { list = []; divsByHolding.set(k1, list); }
          list.push(d);
        }
        if (k2 && k2 !== k1) {
          let list = divsByHolding.get(k2);
          if (!list) { list = []; divsByHolding.set(k2, list); }
          list.push(d);
        }
      }

      const usTxs = (allTxs || []).filter(t => t.currency === 'USD' && t.type === 'BUY');
      const usFxMap = {};
      usTxs.forEach(t => {
        const key = t.holding_id || t.symbol;
        if (!usFxMap[key]) usFxMap[key] = { totalUSD: 0, totalINR: 0 };
        const amt = Number(t.total_amount) || 0;
        const rate = Number(t.fx_rate) || (t.date ? getHistoricalFxRate(t.date) : null) || getPersistedRate('USD_INR') || fxRate || 1.0;
        usFxMap[key].totalUSD += amt;
        usFxMap[key].totalINR += amt * rate;
      });

      const metadataMap = {};
      if (Array.isArray(dbMeta)) {
        dbMeta.forEach(m => {
          if (m.symbol) {
            metadataMap[m.symbol] = m;
            metadataMap[m.symbol.toUpperCase()] = m;
            metadataMap[m.symbol.toLowerCase()] = m;
            metadataMap[m.symbol.replace(/\.(NS|BO)$/i, '').toUpperCase()] = m;
          }
        });
      }
      const localMeta = getLocalAssetMetadata();
      if (Array.isArray(localMeta)) {
        localMeta.forEach(m => {
          if (m.symbol) {
            metadataMap[m.symbol] = { ...(metadataMap[m.symbol] || {}), ...m };
            metadataMap[m.symbol.toUpperCase()] = metadataMap[m.symbol];
            metadataMap[m.symbol.toLowerCase()] = metadataMap[m.symbol];
            metadataMap[m.symbol.replace(/\.(NS|BO)$/i, '').toUpperCase()] = metadataMap[m.symbol];
          }
        });
      }

      const historicalPricesCache = getHistoricalPricesMap();
      const todayStr = getTodayIST();
      const usStocksStatus = getAssetSessionStatus('us_stocks', todayStr);
      const todayUsTxs = (allTxs || []).filter(t => t.currency === 'USD' && t.date === todayStr);
      const eodLogs = getEodLogs();
      const pastLogs = (eodLogs || []).filter(l => l.date < todayStr).sort((a, b) => b.date.localeCompare(a.date));

      const { livePriceMap: canonicalPriceMap, effectiveUsFx, isInStocksInvariant, isMfInvariant, isNpsInvariant } = buildCanonicalLivePriceMap({
        holdings,
        transactions: allTxs,
        liabilities: liabilities || [],
        todayStr,
        fxRate,
        historicalPricesCache,
        pastEodLogs: eodLogs
      });

      const formatted = (holdings || []).map(h => {
        const isHoldingInvariant = (isInStocksInvariant && h.category_id === 'in_stocks') ||
          (isMfInvariant && h.category_id === 'mutual_funds') ||
          (isNpsInvariant && h.category_id === 'nps');
        const isUSD = h.currency === 'USD';
        const liveRate = isUSD ? effectiveUsFx : 1.0;
        let txRate = 1.0;
        if (isUSD) {
          const m = usFxMap[h.id] || usFxMap[h.symbol];
          txRate = (m && m.totalUSD > 0) ? (m.totalINR / m.totalUSD) : (getHistoricalFxRate(h.created_at) || getPersistedRate('USD_INR') || fxRate || 1.0);
        }

        const isFundOrNps = h.category_id === 'mutual_funds' || h.category_id === 'nps';
        const precisionDigits = isFundOrNps ? 4 : 2;

        // Transactions FIFO simulation for this holding
        const txs = (txsByHolding.get(h.id) || (h.symbol ? txsByHolding.get(h.symbol) : null) || [])
          .slice()
          .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

        let openLots = [];
        let totalBuyQty = 0;
        let totalBuyCostUSD = 0;
        let totalBuyCostINR = 0;
        let totalSellQty = 0;
        let grossSellProceedsUSD = 0;
        let grossSellProceedsINR = 0;
        let netSellProceedsUSD = 0;
        let netSellProceedsINR = 0;
        let realizedTradingPnlUSD = 0;
        let realizedTradingPnlINR = 0;

        for (const tx of txs) {
          const type = (tx.type || 'BUY').toUpperCase();
          const qty = Number(tx.quantity) || 0;
          const price = Number(tx.price) || 0;
          const charges = Number(tx.charges) || 0;
          const lotFxRate = isUSD ? (Number(tx.fx_rate) || getHistoricalFxRate(tx.date) || txRate || 1.0) : 1.0;

          if (type === 'BUY' || type === 'INVESTMENT' || type === 'INVESTMENT (SIP)') {
            totalBuyQty += qty;
            const amtUSD = qty * price;
            const amtINR = amtUSD * lotFxRate;

            totalBuyCostUSD += amtUSD + charges;
            totalBuyCostINR += amtINR + (charges * lotFxRate);

            openLots.push({
              qty,
              rem: qty,
              priceUSD: price,
              chargesUSD: charges,
              fxRate: lotFxRate
            });
          } else if (type === 'BONUS' || type === 'SPLIT') {
            if (qty > 0) {
              totalBuyQty += qty;
              openLots.push({
                qty,
                rem: qty,
                priceUSD: 0,
                chargesUSD: 0,
                fxRate: lotFxRate,
                amount: 0
              });
            }
          } else if (type === 'SELL' || type === 'REDEEM' || type === 'REDEMPTION') {
            totalSellQty += qty;
            const rawProceedsUSD = qty * price;
            const rawProceedsINR = rawProceedsUSD * lotFxRate;
            grossSellProceedsUSD += rawProceedsUSD;
            grossSellProceedsINR += rawProceedsINR;
            netSellProceedsUSD += Math.max(0, rawProceedsUSD - charges);
            netSellProceedsINR += Math.max(0, rawProceedsINR - (charges * lotFxRate));

            let remToSell = qty;
            let costSoldUSD = 0;
            let costSoldINR = 0;

            for (const lot of openLots) {
              if (remToSell <= 0) break;
              if (lot.rem > 0) {
                const take = Math.min(lot.rem, remToSell);
                lot.rem -= take;
                const lotChargeRatioUSD = (lot.qty > 0 && lot.chargesUSD > 0) ? (take / lot.qty) * lot.chargesUSD : 0;

                costSoldUSD += (take * lot.priceUSD) + lotChargeRatioUSD;
                costSoldINR += (take * lot.priceUSD * lot.fxRate) + (lotChargeRatioUSD * lot.fxRate);
                remToSell -= take;
              }
            }

            realizedTradingPnlUSD += (rawProceedsUSD - charges - costSoldUSD);
            realizedTradingPnlINR += (rawProceedsINR - (charges * lotFxRate) - costSoldINR);
          }
        }

        // Dividends for this holding
        const divs = divsByHolding.get(h.id) || (h.symbol ? divsByHolding.get(h.symbol) : null) || [];
        let totalDividendsUSD = 0;
        let totalDividendsINR = 0;
        for (const d of divs) {
          const dAmtOrig = Number(d.amount_original) || 0;
          const dAmtINR = Number(d.amount_inr) || 0;
          const dFx = Number(d.fx_rate) || 1.0;
          if (isUSD) {
            totalDividendsUSD += dAmtOrig || (dAmtINR / dFx);
            totalDividendsINR += dAmtINR || (dAmtOrig * dFx);
          } else {
            totalDividendsINR += dAmtINR || dAmtOrig;
            totalDividendsUSD += dAmtOrig || dAmtINR;
          }
        }

        const activeLots = openLots.filter(l => l.rem > 0);
        const openShares = activeLots.reduce((s, l) => s + l.rem, 0);

        let openCostUSD = 0;
        let openCostINR = 0;
        for (const lot of activeLots) {
          const lotChargeUSD = (lot.qty > 0 && lot.chargesUSD > 0) ? (lot.rem / lot.qty) * lot.chargesUSD : 0;
          openCostUSD += (lot.rem * lot.priceUSD) + lotChargeUSD;
          openCostINR += (lot.rem * lot.priceUSD * lot.fxRate) + (lotChargeUSD * lot.fxRate);
        }

        const unrealizedAvgBuyUSD = openShares > 0 ? (openCostUSD / openShares) : (Number(h.avg_buy_price) || 0);
        const unrealizedAvgBuyINR = openShares > 0 ? (openCostINR / openShares) : (Number(h.avg_buy_price) || 0);

        const consolidatedAvgBuyUSD = totalBuyQty > 0 ? (totalBuyCostUSD / totalBuyQty) : (Number(h.avg_buy_price) || 0);
        const consolidatedAvgBuyINR = totalBuyQty > 0 ? (totalBuyCostINR / totalBuyQty) : (Number(h.avg_buy_price) || 0);

        const qty = Number(h.quantity) || 0;
        const isClosed = qty <= 0;

        let finalAvgBuyPrice = 0;
        if (!isClosed) {
          finalAvgBuyPrice = isUSD ? unrealizedAvgBuyUSD : unrealizedAvgBuyINR;
          if (txs.length === 0 || openShares <= 0) {
            finalAvgBuyPrice = Number(h.avg_buy_price) || 0;
          }
        } else {
          finalAvgBuyPrice = isUSD ? consolidatedAvgBuyUSD : consolidatedAvgBuyINR;
          if (txs.length === 0 || totalBuyQty <= 0) {
            finalAvgBuyPrice = Number(h.avg_buy_price) || 0;
          }
        }

        const liveQuote = liveQuoteCache.get(h.symbol);
        const currentPriceNum = (canonicalPriceMap && (canonicalPriceMap[h.id] !== undefined || canonicalPriceMap[h.symbol] !== undefined))
          ? (canonicalPriceMap[h.id] ?? canonicalPriceMap[h.symbol])
          : resolveHoldingPrice(h, liveQuote);

        const soldQty = isClosed
          ? (Number(h.sell_qty) || totalSellQty || Number(h.buy_qty) || 0)
          : totalSellQty;
        const avgSellPrice = totalSellQty > 0
          ? Number((isUSD ? (grossSellProceedsUSD / totalSellQty) : (grossSellProceedsINR / totalSellQty)).toFixed(precisionDigits))
          : (Number(h.avg_sell_price) || 0);
        const redeemedValue = Number((isUSD ? netSellProceedsUSD : netSellProceedsINR).toFixed(2));
        const grossRedeemed = Number((isUSD ? grossSellProceedsUSD : grossSellProceedsINR).toFixed(2));

        const currentValueOriginal = qty * currentPriceNum;
        const currentValueINR = computeHoldingValueINR(h, currentPriceNum, liveRate);

        const investedValueOriginal = !isClosed ? (qty * finalAvgBuyPrice) : 0;
        const investedValueINR = !isClosed ? (isUSD ? (openCostINR > 0 ? openCostINR : investedValueOriginal * txRate) : investedValueOriginal) : 0;
        const investedValueUSD = isUSD
          ? (!isClosed
              ? (openCostUSD > 0 ? openCostUSD : (qty * finalAvgBuyPrice))
              : (totalBuyCostUSD > 0 ? totalBuyCostUSD : (soldQty * finalAvgBuyPrice)))
          : (fxRate > 0 ? investedValueINR / fxRate : 0);

        const gainINR = !isClosed ? (currentValueINR - investedValueINR) : 0;
        const gainPct = (!isClosed && investedValueINR > 0) ? Number(((gainINR / investedValueINR) * 100).toFixed(2)) : 0;

        const unrealizedPnlOriginal = !isClosed ? (currentValueOriginal - investedValueOriginal) : 0;
        const unrealizedPnlINR = gainINR;

        const realizedPnlUSD = (txs.length > 0) ? realizedTradingPnlUSD : (Number(h.realized_pnl) || 0);
        const realizedPnlINR = (txs.length > 0) ? realizedTradingPnlINR : ((Number(h.realized_pnl) || 0) * (isUSD ? fxRate : 1.0));
        const totalDividends = Number((isUSD ? totalDividendsUSD : totalDividendsINR).toFixed(2));

        // Calculate Day Change & Day Change %
        let prevPrice = currentPriceNum;
        let dayChange = (liveQuote && liveQuote.dayChange !== undefined) ? liveQuote.dayChange : h.day_change;
        let dayChangePct = (liveQuote && liveQuote.dayChangePct !== undefined) ? liveQuote.dayChangePct : h.day_change_pct;

        if (isHoldingInvariant) {
          dayChange = 0;
          dayChangePct = 0;
          prevPrice = currentPriceNum;
        } else if (dayChange === undefined || dayChangePct === undefined) {
          const cleanSym = (h.symbol || '').replace(/\.(NS|BO)$/i, '');
          const hist = historicalPricesCache[h.symbol] || historicalPricesCache[cleanSym] || historicalPricesCache[`${cleanSym}.NS`] || {};
          const dates = Object.keys(hist).sort();
          if (dates.length >= 2) {
            prevPrice = Number(hist[dates[dates.length - 2]]) || currentPriceNum;
          } else if (dates.length === 1) {
            prevPrice = Number(hist[dates[0]]) || currentPriceNum;
          }
          dayChange = currentPriceNum - prevPrice;
          dayChangePct = prevPrice > 0 ? Number(((dayChange / prevPrice) * 100).toFixed(2)) : 0;
        } else {
          prevPrice = currentPriceNum - Number(dayChange);
        }

        const cleanSym = (h.symbol || '').replace(/\.(NS|BO)$/i, '').trim();
        const meta = metadataMap[h.symbol] || metadataMap[cleanSym] || metadataMap[cleanSym.toUpperCase()] || {};

        const isEquity = h.category_id === 'in_stocks' || h.category_id === 'us_stocks';
        let finalSector = null;
        if (isEquity) {
          const rawSector = (meta.sector && meta.sector !== 'Unknown')
            ? meta.sector
            : (h.sector && h.sector !== 'Unknown' && h.sector !== 'US Equities' && h.sector !== 'General')
              ? h.sector
              : resolveCanonicalSector(meta, h.name, h.symbol);
          finalSector = (rawSector && rawSector !== 'Unknown') ? rawSector : null;
        }
        const finalMcap = resolveCanonicalMarketCap(meta, h);

        let finalName = h.name;
        if (h.category_id === 'us_stocks' && typeof finalName === 'string') {
          finalName = finalName.replace(/\b(Common Stock|Capital Stock|Registry Share|Registry Shares|Class A|Class B|Class C|Ordinary Shares|Ordinary Share)\b/ig, '')
            .replace(/,\s*Inc\.?$/i, ' Inc.')
            .replace(/,\s*Corp\.?$/i, ' Corp.')
            .replace(/[,\.\-\s]+$/, '')
            .trim();
        }

        return {
          ...h,
          name: finalName || h.name,
          avg_buy_price: Number(finalAvgBuyPrice.toFixed(precisionDigits)),
          unrealized_avg_buy_price: Number((isUSD ? unrealizedAvgBuyUSD : unrealizedAvgBuyINR).toFixed(precisionDigits)),
          consolidated_avg_buy_price: Number((isUSD ? consolidatedAvgBuyUSD : consolidatedAvgBuyINR).toFixed(precisionDigits)),
          current_price: currentPriceNum,
          nse_price: (liveQuote && liveQuote.nse_price > 0) ? liveQuote.nse_price : (Number(h.nse_price) || 0),
          bse_price: (liveQuote && liveQuote.bse_price > 0) ? liveQuote.bse_price : (Number(h.bse_price) || 0),
          sector: finalSector,
          market_cap: finalMcap,
          market_cap_cr: finalMcap ? (meta.market_cap || null) : null,
          industry: meta.industry || null,
          category_name: catMap[h.category_id] ? catMap[h.category_id].name : h.category_id,
          category_color: catMap[h.category_id] ? catMap[h.category_id].color : '#3B82F6',
          fxRate: liveRate,
          txFxRate: Number(txRate.toFixed(2)),
          day_change: isFundOrNps ? Number(Number(dayChange || 0).toFixed(4)) : Number(Number(dayChange || 0).toFixed(2)),
          day_change_pct: Number(Number(dayChangePct || 0).toFixed(2)),
          prev_price: isFundOrNps ? Number(prevPrice.toFixed(4)) : Number(prevPrice.toFixed(2)),
          quote_date: liveQuote?.quoteDate || (h.quote_date ? formatCleanQuoteDate(h.quote_date) : null),
          currentValueOriginal: Number(currentValueOriginal.toFixed(2)),
          currentValueINR: Number(currentValueINR.toFixed(2)),
          investedValueINR: Number(investedValueINR.toFixed(2)),
          investedValueOriginal: Number(investedValueOriginal.toFixed(2)),
          investedValueUSD: Number(investedValueUSD.toFixed(2)),
          gainINR: Number(gainINR.toFixed(2)),
          gainPct: Number(gainPct),
          unrealized_pnl: Number((isUSD ? unrealizedPnlOriginal : unrealizedPnlINR).toFixed(2)),
          unrealized_pnl_inr: Number(unrealizedPnlINR.toFixed(2)),
          unrealized_pnl_pct: Number(gainPct),
          realized_pnl: Number((isUSD ? realizedPnlUSD : realizedPnlINR).toFixed(2)),
          realized_pnl_inr: Number(realizedPnlINR.toFixed(2)),
          realized_pnl_total: Number(((isUSD ? realizedPnlUSD : realizedPnlINR) + (isUSD ? totalDividendsUSD : totalDividendsINR)).toFixed(2)),
          total_dividends: totalDividends,
          total_dividends_inr: Number(totalDividendsINR.toFixed(2)),
          sold_qty: soldQty,
          avg_sell_price: avgSellPrice,
          redeemed_value: redeemedValue,
          gross_redeemed: grossRedeemed
        };
      }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      // Non-trading-day EOD cent-parity alignments (shared so /api/holdings & /api/summary agree 100%)
      if (pastLogs.length > 0) {
        const latestPast = pastLogs[0];

        if (todayUsTxs.length === 0 && !isUsMarketOpen() && (usStocksStatus.status === 'NON_TRADING_DAY' || usStocksStatus.status === 'PRE_MARKET') && latestPast.us_stocks > 0) {
          const activeUs = formatted.filter(h => h.category_id === 'us_stocks' && Number(h.quantity) > 0);
          if (activeUs.length > 0) {
            const target = Number(Number(latestPast.us_stocks).toFixed(2));
            const currentSum = Number(activeUs.reduce((sum, h) => sum + (h.currentValueINR || 0), 0).toFixed(2));
            const diff = Number((target - currentSum).toFixed(2));
            if (Math.abs(diff) > 0 && Math.abs(diff) <= 0.05) {
              activeUs[0].currentValueINR = Number((activeUs[0].currentValueINR + diff).toFixed(2));
              activeUs[0].unrealized_pnl_inr = Number((activeUs[0].currentValueINR - activeUs[0].investedValueINR).toFixed(2));
              activeUs[0].gainINR = activeUs[0].unrealized_pnl_inr;
            }
          }
        }

        if (isMfInvariant && latestPast.mutual_funds > 0) {
          const activeMf = formatted.filter(h => h.category_id === 'mutual_funds' && Number(h.quantity) > 0);
          if (activeMf.length > 0) {
            const target = Number(Number(latestPast.mutual_funds).toFixed(2));
            const currentSum = Number(activeMf.reduce((sum, h) => sum + (h.currentValueINR || 0), 0).toFixed(2));
            const diff = Number((target - currentSum).toFixed(2));
            if (Math.abs(diff) > 0 && Math.abs(diff) <= 0.50) {
              activeMf[0].currentValueINR = Number((activeMf[0].currentValueINR + diff).toFixed(2));
              activeMf[0].unrealized_pnl_inr = Number((activeMf[0].currentValueINR - activeMf[0].investedValueINR).toFixed(2));
              activeMf[0].gainINR = activeMf[0].unrealized_pnl_inr;
            }
          }
        }

        if (isInStocksInvariant && latestPast.indian_stocks > 0) {
          const activeIn = formatted.filter(h => h.category_id === 'in_stocks' && Number(h.quantity) > 0);
          if (activeIn.length > 0) {
            const target = Number(Number(latestPast.indian_stocks).toFixed(2));
            const currentSum = Number(activeIn.reduce((sum, h) => sum + (h.currentValueINR || 0), 0).toFixed(2));
            const diff = Number((target - currentSum).toFixed(2));
            if (Math.abs(diff) > 0 && Math.abs(diff) <= 0.50) {
              activeIn[0].currentValueINR = Number((activeIn[0].currentValueINR + diff).toFixed(2));
              activeIn[0].unrealized_pnl_inr = Number((activeIn[0].currentValueINR - activeIn[0].investedValueINR).toFixed(2));
              activeIn[0].gainINR = activeIn[0].unrealized_pnl_inr;
            }
          }
        }
      }

      const result = {
        formattedHoldings: formatted,
        rawHoldings: holdings || [],
        categories: categories || [],
        liabilities: liabilities || [],
        transactions: allTxs || [],
        dividends: allDivs || [],
        fxRate,
        effectiveUsFx,
        canonicalPriceMap,
        isInStocksInvariant,
        isMfInvariant,
        isNpsInvariant,
        eodLogs: eodLogs || [],
        pastLogs
      };

      _canonicalCache = result;
      _canonicalCacheExpiry = Date.now() + CANONICAL_TTL_MS;
      return result;
    } finally {
      _canonicalInFlight = null;
    }
  })();

  return _canonicalInFlight;
}
