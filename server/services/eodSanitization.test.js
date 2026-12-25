import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import fxRouter from '../routes/fx.js';
import { buildCanonicalLivePriceMap } from './priceEngine.js';
import { getHistoricalFxRatesMap, recordDailyFxRate } from './fxRateStore.js';
import { parseCompactedHistoricalPricesStream, detectHalfAdjustedDates } from './historicalPriceStore.js';
import { getQuoteBadgeStatus } from '../../src/utils/dateFormatter.js';
import {
  sanitizeEodLogRow,
  isValidEodDbRow,
  mapDbPnlRowToLocalLog,
  mapLocalLogToDbPnlRow,
  findDriftedMarketHoldingIds
} from './eodSync.js';

test('sanitizeEodLogRow heals Dec-11 partial NPS-only total_assets_inr & -2.35 Cr cliff when category columns exist', () => {
  const prevDec10 = sanitizeEodLogRow({
    log_date: '2026-12-10',
    total_assets_inr: 23910037.56,
    total_liabilities_inr: 4371284.20,
    net_worth_inr: 19538753.36,
    indian_stocks: 10209131.16,
    us_stocks: 1601881.94,
    mutual_funds: 4771666.83,
    nps: 555599.76,
    savings: 1852268.87,
    epf: 4919489,
    loan: 4365966,
    credits: 5318.20,
    daily_pnl_inr: -335461.04
  });

  const corruptDec11 = {
    id: 'c6acab60',
    log_date: '2026-12-11',
    total_assets_inr: 558493.19,
    total_liabilities_inr: 4371284.20,
    net_worth_inr: -3812791.01,
    daily_pnl_inr: -23532487.57,
    indian_stocks: 10274082.85,
    us_stocks: 1615258.01,
    mutual_funds: 4776046.62,
    nps: 558493.19,
    savings: 1852268.87,
    epf: 4919489,
    breakdown: {
      epf: 0,
      nps: 558493.19,
      rbl: 0,
      sbi: 0,
      debt: 4371284.20,
      hdfc: 0,
      idfc: 0,
      indusind: 0,
      mutual_funds: 0,
      indian_stocks: 0,
      us_stocks: 0
    }
  };

  assert.equal(isValidEodDbRow(corruptDec11), false);

  const healed = sanitizeEodLogRow(corruptDec11, prevDec10);
  assert.ok(Math.abs(healed.total_assets - 23995638.54) < 0.05, `Expected healed total_assets ~23995638.54, got ${healed.total_assets}`);
  assert.ok(Math.abs(healed.wealth - 19624354.34) < 0.05, `Expected healed wealth ~19624354.34, got ${healed.wealth}`);
  assert.ok(Math.abs(healed.daily_pnl - 85600.98) < 0.05, `Expected healed daily_pnl ~85600.98, got ${healed.daily_pnl}`);
  assert.equal(Number(healed.indian_stocks), 10274082.85);
  assert.equal(Number(healed.epf), 4919489);

  // Also ensure without prevRow, an absurd repaired-wealth cliff resets to 0 instead of preserving -2.35 Cr
  const healedNoPrev = sanitizeEodLogRow(corruptDec11);
  assert.equal(healedNoPrev.daily_pnl, 0);
});

test('mapLocalLogToDbPnlRow omits unsupported updated_at and produces valid Supabase pnl_history rows', () => {
  const localLog = {
    date: '2026-12-11',
    wealth: 19624354.34,
    total_assets: 23995638.54,
    debt: 4371284.20,
    loan: 4365966,
    credits: 5318.20,
    savings: 1852268.87,
    indian_stocks: 10274082.85,
    us_stocks: 1615258.01,
    mutual_funds: 4776046.62,
    nps: 558493.19,
    epf: 4919489,
    daily_pnl: 85600.98,
    pnl_pct: 0.44
  };

  const mapped = mapLocalLogToDbPnlRow(localLog);
  assert.equal('updated_at' in mapped, false, 'pnl_history schema must not include updated_at');
  assert.equal(isValidEodDbRow(mapped), true);

  const roundTrip = mapDbPnlRowToLocalLog(mapped);
  assert.equal(roundTrip.date, '2026-12-11');
  assert.equal(roundTrip.wealth, 19624354.34);
  assert.equal(roundTrip.daily_pnl, 85600.98);
});

test('/api/fx-history excludes weekend dates and always populates lowDate & highDate', async () => {
  const app = express();
  app.use('/api', fxRouter);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/fx-history?timeframe=1M`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.series) && body.series.length > 0, 'Expected non-empty FX series');
    for (const pt of body.series) {
      const [y, m, d] = String(pt.date).split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      assert.ok(dow !== 0 && dow !== 6, `FX history must exclude weekend date ${pt.date}`);
    }
    assert.ok(body.stats?.highDate, 'stats.highDate must be populated');
    assert.ok(body.stats?.lowDate, 'stats.lowDate must be populated');
    assert.ok(Number(body.stats.low) <= Number(body.stats.high));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('buildCanonicalLivePriceMap uses settled Friday FX on non-trading weekend & recordDailyFxRate rejects Sat/Sun', () => {
  const beforeKeys = Object.keys(getHistoricalFxRatesMap());
  recordDailyFxRate('2026-12-12', 92.42);
  recordDailyFxRate('2026-12-13', 92.40);
  const afterMap = getHistoricalFxRatesMap();
  assert.equal(afterMap['2026-12-12'], undefined);
  assert.equal(afterMap['2026-12-13'], undefined);
  assert.equal(Object.keys(afterMap).length, beforeKeys.length);

  const { livePriceMap, effectiveUsFx } = buildCanonicalLivePriceMap({
    holdings: [{ id: 'h-avgo', symbol: 'AVGO', category_id: 'us_stocks', quantity: 1.7878, current_price: 325.59 }],
    transactions: [],
    liabilities: [],
    todayStr: '2026-12-12',
    fxRate: 92.657,
    historicalPricesCache: { AVGO: { '2026-12-10': 341.58, '2026-12-11': 350.80 } }
  });
  assert.equal(livePriceMap.AVGO, 350.80);
  assert.equal(effectiveUsFx, afterMap['2026-12-11']);
});

test('findDriftedMarketHoldingIds flags cloud double-counted qty drift while deduplicating tx IDs', () => {
  const swandefId = '6b3014ef-9a22-43d4-a203-d8a095553726';
  const mfId = '10000000-4000-4000-8000-000007f2c14f';
  const cleanId = 'clean-stock-1';

  const txs = [
    { id: 't1', holding_id: swandefId, type: 'BUY', quantity: 117 },
    { id: 't2', holding_id: swandefId, type: 'SELL', quantity: 67 },
    { id: 't2', holding_id: swandefId, type: 'SELL', quantity: 67 }, // duplicate TX row must be ignored
    { id: 't3', holding_id: mfId, type: 'BUY', quantity: 7711.2360 },
    { id: 't4', holding_id: mfId, type: 'BUY', quantity: 14.4992 },
    { id: 't4', holding_id: mfId, type: 'BUY', quantity: 14.4992 }, // duplicate TX row must be ignored
    { id: 't5', holding_id: cleanId, type: 'BUY', quantity: 25 }
  ];

  const deltaRows = [
    { id: swandefId, category_id: 'in_stocks', quantity: 0 },           // corrupted by unpatched cloud double-sell
    { id: mfId, category_id: 'mutual_funds', quantity: 7740.2344 },     // corrupted by unpatched cloud double-buy
    { id: cleanId, category_id: 'in_stocks', quantity: 25 },            // clean quote update
    { id: 'bank-1', category_id: 'savings', quantity: 1 }               // non-market category ignored
  ];

  const drifted = findDriftedMarketHoldingIds(deltaRows, txs);
  assert.deepEqual(drifted, [swandefId, mfId]);
});

test('parseCompactedHistoricalPricesStream matches JSON compaction and preserves held/index/MF/NPS history', async () => {
  const tmpFile = path.join(os.tmpdir(), `hist_stream_test_${Date.now()}.json`);
  const oldSeries = {};
  for (let i = 0; i < 400; i++) {
    const dt = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
    oldSeries[dt] = 100 + i;
  }
  const sample = {
    'CUPID': { ...oldSeries },
    '^NSEI': { ...oldSeries },
    'SM010002': { ...oldSeries },
    '122639': { ...oldSeries },
    'UNHELD_STOCK': { ...oldSeries }
  };
  fs.writeFileSync(tmpFile, JSON.stringify(sample), 'utf-8');
  try {
    const cutoffDate = '2024-11-01';
    const parsed = await parseCompactedHistoricalPricesStream(tmpFile, new Set(['CUPID']), cutoffDate);
    assert.equal(Object.keys(parsed.CUPID).length, 400);
    assert.equal(Object.keys(parsed['^NSEI']).length, 400);
    assert.equal(Object.keys(parsed.SM010002).length, 400);
    assert.equal(Object.keys(parsed['122639']).length, 400);
    assert.ok(Object.keys(parsed.UNHELD_STOCK).length < 400 && Object.keys(parsed.UNHELD_STOCK).length > 50);
    assert.ok(Object.keys(parsed.UNHELD_STOCK).every(d => d >= cutoffDate));
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test('hasStaleActiveHistoricalPrices detects missed prior trading days on active holdings and skips when current', async () => {
  const { hasStaleActiveHistoricalPrices } = await import('../routes/search.js');
  const holdings = [
    { symbol: 'RADICO', category_id: 'in_stocks', quantity: 23 },
    { symbol: 'MSFT', category_id: 'us_stocks', quantity: 5 },
    { symbol: 'EXITED', category_id: 'in_stocks', quantity: 0 }
  ];

  // Missing Dec 14-16 after weekend Dec 11
  assert.equal(
    hasStaleActiveHistoricalPrices(holdings, {
      RADICO: { '2026-12-11': 4650.4 },
      MSFT: { '2026-12-16': 422.29 },
      EXITED: { '2026-11-01': 100 }
    }, '2026-12-17'),
    true
  );

  // Up to date through last completed session Dec 16 -> 0ms no-op
  assert.equal(
    hasStaleActiveHistoricalPrices(holdings, {
      RADICO: { '2026-12-16': 4395 },
      MSFT: { '2026-12-16': 422.29 },
      EXITED: { '2026-11-01': 100 }
    }, '2026-12-17'),
    false
  );
});

test('detectHalfAdjustedDates blocks SBCL-style premature 2:1 bonus back-adjustment while allowing clean feeds', () => {
  const storedSeries = {
    '2026-12-11': 1263.2,
    '2026-12-14': 1219.0,
    '2026-12-15': 1170.6,
    '2026-12-16': 1171.3,
    '2026-12-17': 1188.3,
    '2026-12-18': 1259.9
  };
  const corruptedYahoo = {
    '2026-12-11': 1263.2,
    '2026-12-14': 1219.0,
    '2026-12-15': 390.2,
    '2026-12-16': 390.43,
    '2026-12-17': 396.1,
    '2026-12-18': 419.97,
    '2026-12-21': 378.0,
    '2026-12-22': 376.23,
    '2026-12-23': 388.47,
    '2026-12-24': 385.4
  };
  const blocked = detectHalfAdjustedDates(corruptedYahoo, storedSeries, new Set());
  for (const dt of ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23']) {
    assert.ok(blocked.has(dt), `Expected ${dt} to be blocked as half-adjusted`);
  }

  const cleanFeed = {
    '2026-12-14': 1219.0,
    '2026-12-15': 1170.6,
    '2026-12-16': 1171.3
  };
  assert.equal(detectHalfAdjustedDates(cleanFeed, storedSeries, new Set()).size, 0);
});

test('getQuoteBadgeStatus marks prior completed trading day up-to-date when backend passes holiday lastTradingDay', () => {
  const status = getQuoteBadgeStatus('24 Dec 2026', '2026-12-24');
  assert.equal(status.isUpToDate, true);
  assert.equal(status.isLastTradingDay, true);
  const stale = getQuoteBadgeStatus('20 Dec 2026', '2026-12-24');
  assert.equal(stale.isUpToDate, false);
});
