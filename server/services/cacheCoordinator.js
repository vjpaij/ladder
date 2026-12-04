/**
 * Centralized Cache Invalidation Coordinator
 *
 * Eliminates cross-endpoint cache drift (e.g. /api/summary vs /api/holdings vs
 * /api/daily-pnl) by allowing every domain module to register its invalidator
 * without circular imports, and ensuring every mutation or live quote update
 * clears all derived portfolio caches atomically.
 */

const invalidators = new Map();

export function registerCacheInvalidator(name, fn) {
  if (typeof name === 'string' && typeof fn === 'function') {
    invalidators.set(name, fn);
  }
}

export function invalidateAllPortfolioCaches({
  includeTransactions = false,
  includeBuyAnalysis = false,
  includeStockIntelligence = true,
  includeBenchmark = false
} = {}) {
  const coreKeys = [
    'canonicalPortfolio',
    'summary',
    'holdings',
    'calendarValuation',
    'dailyPnl'
  ];

  if (includeTransactions) coreKeys.push('txDates');
  if (includeStockIntelligence) coreKeys.push('stockIntelligence');
  if (includeBuyAnalysis) coreKeys.push('buyAnalysis');
  if (includeBenchmark) coreKeys.push('benchmark');

  for (const key of coreKeys) {
    const fn = invalidators.get(key);
    if (fn) {
      try {
        fn();
      } catch (err) {
        console.warn(`[CacheCoordinator] Failed to invalidate ${key}:`, err.message);
      }
    }
  }
}
