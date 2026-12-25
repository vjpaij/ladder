import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import { CandlestickChart, Search, X, Plus, CheckCircle2, Edit3, Trash2, ArrowUpDown, ArrowUp, ArrowDown, XCircle, RefreshCw, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import axios from 'axios';
import { useThemeAuth } from '../context/ThemeAuthContext';
import { getQuoteBadgeStatus } from '../utils/dateFormatter';
import { AnimatedPage, AnimatedItem } from '../components/AnimatedPage';
import HoldingDetailModal from '../components/HoldingDetailModal';
import HoldingLogo from '../components/HoldingLogo';

export default function IndianStocksView({ summary, holdings, onDeleteHolding, onEditHolding, onOpenAddModal, onRefresh }) {
  const { formatMoney } = useThemeAuth();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [sortField, setSortField] = useState('name');
  const [sortOrder, setSortOrder] = useState('asc');
  const [selectedHolding, setSelectedHolding] = useState(null);
  const [isRefreshingPrices, setIsRefreshingPrices] = useState(false);
  const [refreshToast, setRefreshToast] = useState(null);
  const closeDetail = useCallback(() => setSelectedHolding(null), []);

  const handleRefreshPrices = async () => {
    setIsRefreshingPrices(true);
    try {
      const res = await axios.post('/api/refresh-prices');
      if (onRefresh) await onRefresh();
      setRefreshToast(res.data?.message || 'Live quotes updated successfully!');
      setTimeout(() => setRefreshToast(null), 4000);
    } catch (err) {
      setRefreshToast('Error refreshing quotes: ' + (err.response?.data?.error || err.message));
      setTimeout(() => setRefreshToast(null), 4000);
    } finally {
      setIsRefreshingPrices(false);
    }
  };

  const rawIndianStocks = useMemo(() => {
    return holdings.filter(h => h.category_id === 'in_stocks');
  }, [holdings]);

  const expectedLastTradingDay = summary?.marketStatus?.in_stocks?.lastTradingDay || null;

  const upToDateCount = useMemo(() => {
    return rawIndianStocks
      .filter(h => (Number(h.quantity) || 0) > 0)
      .filter(h => getQuoteBadgeStatus(h.quote_date, expectedLastTradingDay).isUpToDate).length;
  }, [rawIndianStocks, expectedLastTradingDay]);

  const statusFiltered = useMemo(() => {
    return rawIndianStocks.filter(h => {
      const qty = Number(h.quantity) || 0;
      if (statusFilter === 'active') return qty > 0;
      if (statusFilter === 'closed') return qty === 0;
      return true;
    });
  }, [rawIndianStocks, statusFilter]);

  const searchFiltered = useMemo(() => {
    return statusFiltered.filter(h =>
      (h.name || '').toLowerCase().includes(search.toLowerCase()) ||
      (h.symbol || '').toLowerCase().includes(search.toLowerCase()) ||
      (h.sector || '').toLowerCase().includes(search.toLowerCase())
    );
  }, [statusFiltered, search]);

  const sortedHoldings = useMemo(() => {
    return [...searchFiltered].sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];
      if (typeof aVal === 'string' && typeof bVal === 'string') {
        aVal = aVal.toLowerCase();
        bVal = bVal.toLowerCase();
        if (aVal < bVal) return sortOrder === 'asc' ? -1 : 1;
        if (aVal > bVal) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      }
      aVal = Number(aVal) || 0;
      bVal = Number(bVal) || 0;
      return sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
    });
  }, [searchFiltered, sortField, sortOrder]);

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const tableContainerRef = useRef(null);
  const isInitialMount = useRef(true);

  // When page changes, reset internal table scroll to top and bring table top into viewport
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    if (tableContainerRef.current) {
      tableContainerRef.current.scrollTop = 0;
      const rect = tableContainerRef.current.getBoundingClientRect();
      if (rect.top < 80 || rect.top > window.innerHeight - 150) {
        tableContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, [currentPage]);

  // Reset to first page when search query, filter type or holdings count changes
  useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilter, sortedHoldings.length]);

  const totalRecords = sortedHoldings.length;
  const numericPageSize = pageSize === 'ALL' ? totalRecords : Number(pageSize);
  const totalPages = Math.max(1, Math.ceil(totalRecords / (numericPageSize || 1)));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedHoldings = useMemo(() => {
    if (pageSize === 'ALL') return sortedHoldings;
    const start = (safePage - 1) * numericPageSize;
    return sortedHoldings.slice(start, start + numericPageSize);
  }, [sortedHoldings, safePage, numericPageSize, pageSize]);

  const startRecord = totalRecords === 0 ? 0 : (safePage - 1) * (pageSize === 'ALL' ? totalRecords : numericPageSize) + 1;
  const endRecord = pageSize === 'ALL' ? totalRecords : Math.min(totalRecords, safePage * numericPageSize);

  const totalInvested = useMemo(() => statusFiltered.reduce((sum, h) => sum + (h.investedValueINR || 0), 0), [statusFiltered]);
  const totalCurrent = useMemo(() => statusFiltered.reduce((sum, h) => sum + (h.currentValueINR || 0), 0), [statusFiltered]);
  const totalGain = totalCurrent - totalInvested;
  const roiPct = totalInvested > 0 ? ((totalGain / totalInvested) * 100).toFixed(2) : 0;

  // Closed positions banner totals
  const closedBannerTotals = useMemo(() => {
    if (statusFilter !== 'closed') return null;
    let totalCost = 0;
    let totalRedeemed = 0;
    let totalRealizedPnl = 0;
    statusFiltered.forEach(h => {
      const soldQty = Number(h.sell_qty) || Number(h.sold_qty) || Number(h.buy_qty) || 0;
      const avgBuy = Number(h.avg_buy_price) || 0;
      const realizedPnl = Number(h.realized_pnl) || 0;
      const investedVal = soldQty > 0 ? (soldQty * avgBuy) : (Number(h.investedValueINR) || 0);
      const redeemedVal = Number(h.redeemed_value) > 0 ? Number(h.redeemed_value) : (investedVal + realizedPnl);
      totalCost += investedVal;
      totalRedeemed += redeemedVal;
      totalRealizedPnl += realizedPnl;
    });
    const netPnl = totalRealizedPnl;
    const netRoiPct = totalCost > 0 ? ((netPnl / totalCost) * 100).toFixed(2) : 0;
    return { totalCost, totalRedeemed, netPnl, netRoiPct };
  }, [statusFiltered, statusFilter]);

  // Combined overall performance (Active + Redeemed + Dividends)
  const combinedTotals = useMemo(() => {
    const metrics = summary?.categoryMetrics?.find(c => c.id === 'in_stocks');
    let totalCost = 0;
    rawIndianStocks.forEach(h => {
      // Active cost
      totalCost += (h.investedValueINR || 0);
      // Redeemed cost
      const soldQty = Number(h.sell_qty) || (Number(h.quantity) === 0 ? Number(h.buy_qty) || 0 : 0);
      if (soldQty > 0) {
        const avgBuy = Number(h.avg_buy_price) || 0;
        const txRate = h.txFxRate || 1; 
        totalCost += (soldQty * avgBuy * txRate);
      }
    });

    const pnl = metrics ? ((metrics.realizedINR || 0) + (metrics.unrealizedINR || 0)) : 0;
    const absPct = totalCost > 0 ? (pnl / totalCost) * 100 : 0;
    const xirr = Number(metrics?.xirrPct) || 0;
    const activeXirr = Number(metrics?.activeXirrPct) || 0;
    const closedXirr = Number(metrics?.closedXirrPct) || 0;
    
    return { cost: totalCost, pnl, absPct, xirr, activeXirr, closedXirr };
  }, [rawIndianStocks, summary]);

  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const getSortIcon = (field) => {
    if (sortField !== field) return <ArrowUpDown className="w-3 h-3 text-slate-600 inline ml-1" />;
    return sortOrder === 'asc'
      ? <ArrowUp className="w-3 h-3 text-emerald-400 inline ml-1" />
      : <ArrowDown className="w-3 h-3 text-emerald-400 inline ml-1" />;
  };

  const activeCount = rawIndianStocks.filter(h => (Number(h.quantity) || 0) > 0).length;
  const closedCount = rawIndianStocks.filter(h => (Number(h.quantity) || 0) === 0).length;

  return (
    <>
      <AnimatedPage className="space-y-5">

        {/* Banner */}
        <AnimatedItem>
          <div className="glass-card p-4 sm:p-5 rounded-3xl border border-slate-800 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-5">
            <div>
              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  <motion.span 
                    className="w-1.5 h-1.5 rounded-full bg-emerald-400"
                    animate={{ opacity: [1, 0.3, 1] }}
                    transition={{ duration: 2, repeat: Infinity }}
                  />
                  NSE / BSE LIVE FEED
                </span>
                {summary?.marketStatus?.in_stocks?.specialSessionName && (
                  <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    ✨ {summary.marketStatus.in_stocks.specialSessionName.toUpperCase()}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-xl font-black text-white flex items-center gap-2">
                  <CandlestickChart className="w-5 h-5 text-emerald-400" />
                  Indian Equity
                </h2>
                <motion.button
                  onClick={handleRefreshPrices}
                  disabled={isRefreshingPrices}
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.9 }}
                  className="p-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-emerald-400 border border-slate-800 cursor-pointer transition-all disabled:opacity-50"
                  title="Refresh Indian Stock Quotes"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPrices ? 'animate-spin text-emerald-400' : ''}`} />
                </motion.button>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border flex items-center gap-1.5 ${
                  upToDateCount === activeCount && activeCount > 0
                    ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${upToDateCount === activeCount && activeCount > 0 ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  {upToDateCount === activeCount && activeCount > 0 ? 'All Stocks Up-to-Date' : `${upToDateCount} / ${activeCount} Stocks Up-to-Date`}
                </span>
              </div>
            </div>

            {/* Right: Sleek Multi-Color Hero Value & Action Button */}
            <div className="flex items-center gap-4 sm:gap-6 relative z-10 shrink-0 flex-wrap sm:flex-nowrap justify-between xl:justify-end w-full xl:w-auto">
              <div className="text-right">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-0.5">
                  {statusFilter === 'active' ? 'Active Indian Equity Value' : 'Total Realized Proceeds'}
                </span>
                <div className={`text-2xl sm:text-3xl font-black font-mono bg-clip-text text-transparent ${
                  statusFilter === 'active'
                    ? 'bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-400'
                    : 'bg-gradient-to-r from-amber-400 via-orange-300 to-rose-400'
                }`}>
                  {statusFilter === 'active'
                    ? formatMoney(totalCurrent)
                    : formatMoney(closedBannerTotals?.totalRedeemed || 0)
                  }
                </div>
                <div className="text-[10.5px] font-bold font-mono mt-0.5 flex items-center justify-end gap-1.5 text-slate-400 flex-wrap sm:flex-nowrap">
                  {statusFilter === 'active' ? (
                    <>
                      <span>Cost: <strong className="text-slate-200">{formatMoney(totalInvested, true)}</strong></span>
                      <span className="text-slate-600">•</span>
                      <span className={totalGain >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {totalGain >= 0 ? '+' : ''}{formatMoney(totalGain, true)} ({totalGain >= 0 ? '+' : ''}{roiPct}%)
                      </span>
                      <span className="text-slate-600">•</span>
                      <span className={(Number(combinedTotals?.activeXirr) || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        Active XIRR: {(Number(combinedTotals?.activeXirr) || 0) >= 0 ? '+' : ''}{(Number(combinedTotals?.activeXirr) || 0).toFixed(2)}%
                      </span>
                    </>
                  ) : (
                    <>
                      <span>Cost: <strong className="text-slate-200">{formatMoney(closedBannerTotals?.totalCost || 0, true)}</strong></span>
                      <span className="text-slate-600">•</span>
                      <span className={(closedBannerTotals?.netPnl || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {(closedBannerTotals?.netPnl || 0) >= 0 ? '+' : ''}{formatMoney(closedBannerTotals?.netPnl || 0, true)} ({(closedBannerTotals?.netRoiPct || 0) >= 0 ? '+' : ''}{closedBannerTotals?.netRoiPct || 0}%)
                      </span>
                      <span className="text-slate-600">•</span>
                      <span className={(Number(combinedTotals?.closedXirr) || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        Closed XIRR: {(Number(combinedTotals?.closedXirr) || 0) >= 0 ? '+' : ''}{(Number(combinedTotals?.closedXirr) || 0).toFixed(2)}%
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Add Stock Button */}
              <motion.button
                onClick={onOpenAddModal}
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.97 }}
                className="flex items-center gap-1.5 px-4 py-3 bg-emerald-500 hover:bg-emerald-400 text-obsidian-950 font-black rounded-2xl text-xs shadow-lg shadow-emerald-500/20 cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                Add Stock
              </motion.button>
            </div>
          </div>
        </AnimatedItem>

        {/* Table Container */}
        <AnimatedItem>
          <div className="glass-card rounded-3xl p-5 border border-slate-800">

            {/* Controls Bar */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-5 pb-4 border-b border-slate-800/60">

              {/* Filter Tabs */}
              <div className="flex items-center bg-slate-900/90 p-1 rounded-2xl border border-slate-800 text-xs font-bold">
                <button
                  onClick={() => setStatusFilter('active')}
                  className={`px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-1.5 ${
                    statusFilter === 'active'
                      ? 'bg-emerald-500 text-obsidian-950 shadow-md font-black'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Active Positions ({activeCount})
                </button>
                <button
                  onClick={() => setStatusFilter('closed')}
                  className={`px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-1.5 ${
                    statusFilter === 'closed'
                      ? 'bg-emerald-500 text-obsidian-950 shadow-md font-black'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Fully Redeemed ({closedCount})
                </button>
              </div>

              {/* Search Box */}
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search stocks..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-10 py-1.5 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500"
                />
                {search && (
                  <button type="button" onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-0.5" aria-label="Clear search">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Table */}
            <div ref={tableContainerRef} className="relative overflow-x-auto overflow-y-auto max-h-[640px] rounded-2xl border border-slate-800/80 custom-scrollbar">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-30 bg-slate-900 shadow-sm select-none">
                  {statusFilter === 'closed' ? (
                    <tr className="border-b border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-900 select-none">
                      <th className="sticky left-0 top-0 z-40 bg-slate-900 py-3 px-3 whitespace-nowrap border-r border-slate-800 min-w-[220px]">
                        <div className="flex items-center gap-1.5">
                          <span
                            onClick={() => handleSort('name')}
                            className={`cursor-pointer transition-colors hover:text-white flex items-center gap-0.5 ${sortField === 'name' ? 'text-emerald-400 font-bold' : 'text-slate-400'}`}
                            title="Sort by Name"
                          >
                            Name {getSortIcon('name')}
                          </span>
                          <span className="text-slate-600 select-none">/</span>
                          <span
                            onClick={() => handleSort('symbol')}
                            className={`cursor-pointer transition-colors hover:text-white flex items-center gap-0.5 ${sortField === 'symbol' ? 'text-emerald-400 font-bold' : 'text-slate-400'}`}
                            title="Sort by Ticker Symbol"
                          >
                            Ticker {getSortIcon('symbol')}
                          </span>
                        </div>
                      </th>
                      <th onClick={() => handleSort('sell_qty')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Shares Sold {getSortIcon('sell_qty')}
                      </th>
                      <th onClick={() => handleSort('avg_buy_price')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Avg Buy {getSortIcon('avg_buy_price')}
                      </th>
                      <th onClick={() => handleSort('avg_sell_price')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Avg Sell {getSortIcon('avg_sell_price')}
                      </th>
                      <th onClick={() => handleSort('investedValueINR')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Invested Value {getSortIcon('investedValueINR')}
                      </th>
                      <th onClick={() => handleSort('redeemedValue')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Redeemed Value {getSortIcon('redeemedValue')}
                      </th>
                      <th onClick={() => handleSort('realized_pnl')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Realized P&amp;L {getSortIcon('realized_pnl')}
                      </th>
                      <th onClick={() => handleSort('total_dividends')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Dividend {getSortIcon('total_dividends')}
                      </th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">Actions</th>
                    </tr>
                  ) : (
                    <tr className="border-b border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-900 select-none">
                      <th className="sticky left-0 top-0 z-40 bg-slate-900 py-3 px-3 whitespace-nowrap border-r border-slate-800 min-w-[220px]">
                        <div className="flex items-center gap-1.5">
                          <span
                            onClick={() => handleSort('name')}
                            className={`cursor-pointer transition-colors hover:text-white flex items-center gap-0.5 ${sortField === 'name' ? 'text-emerald-400 font-bold' : 'text-slate-400'}`}
                            title="Sort by Name"
                          >
                            Name {getSortIcon('name')}
                          </span>
                          <span className="text-slate-600 select-none">/</span>
                          <span
                            onClick={() => handleSort('symbol')}
                            className={`cursor-pointer transition-colors hover:text-white flex items-center gap-0.5 ${sortField === 'symbol' ? 'text-emerald-400 font-bold' : 'text-slate-400'}`}
                            title="Sort by Ticker Symbol"
                          >
                            Ticker {getSortIcon('symbol')}
                          </span>
                        </div>
                      </th>
                      <th onClick={() => handleSort('quantity')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Shares {getSortIcon('quantity')}
                      </th>
                      <th onClick={() => handleSort('avg_buy_price')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap" title="Unrealized Average Buy Price">
                        Avg Buy {getSortIcon('avg_buy_price')}
                      </th>
                      <th onClick={() => handleSort('current_price')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Price {getSortIcon('current_price')}
                      </th>
                      <th onClick={() => handleSort('investedValueINR')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Invested Value {getSortIcon('investedValueINR')}
                      </th>
                      <th onClick={() => handleSort('currentValueINR')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Value {getSortIcon('currentValueINR')}
                      </th>
                      <th onClick={() => handleSort('gainINR')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Unrealized P&amp;L {getSortIcon('gainINR')}
                      </th>
                      <th onClick={() => handleSort('realized_pnl')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Realized P&amp;L {getSortIcon('realized_pnl')}
                      </th>
                      <th onClick={() => handleSort('total_dividends')} className="py-3 px-3 text-right cursor-pointer hover:text-white whitespace-nowrap">
                        Dividend {getSortIcon('total_dividends')}
                      </th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">Actions</th>
                    </tr>
                  )}
                </thead>
                <tbody className="[&>tr]:border-b [&>tr]:border-slate-800/40 text-xs">
                  {paginatedHoldings.map((h, i) => {
                    const qty = Number(h.quantity) || 0;
                    const isClosed = qty === 0;
                    const isGainPositive = (h.gainINR || 0) >= 0;

                    // Closed position derived values
                    const soldQty = Number(h.sell_qty) || Number(h.sold_qty) || Number(h.buy_qty) || 0;
                    const avgBuy = Number(h.avg_buy_price) || 0;
                    const investedVal = soldQty > 0 ? (soldQty * avgBuy) : (Number(h.investedValueINR) || 0);
                    const realizedPnl = Number(h.realized_pnl) || 0;
                    const redeemedVal = Number(h.redeemed_value) > 0 ? Number(h.redeemed_value) : (investedVal + realizedPnl);
                    const avgSell = Number(h.avg_sell_price) > 0 ? Number(h.avg_sell_price) : (soldQty > 0 ? (redeemedVal / soldQty) : 0);
                    const realizedPnlPct = investedVal > 0 ? ((realizedPnl / investedVal) * 100).toFixed(2) : 0;
                    const isRealizedPositive = realizedPnl >= 0;

                    return (
                      <motion.tr
                        key={h.id}
                        onClick={() => setSelectedHolding(h)}
                        className={`cursor-pointer transition-all group ${
                          isClosed
                            ? 'bg-slate-900/30 hover:bg-slate-800/50'
                            : 'hover:bg-slate-800/40'
                        }`}
                        initial={{ opacity: 0, x: -5 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: Math.min(i * 0.02, 0.3) }}
                      >
                        <td className="sticky left-0 z-20 bg-slate-900/95 group-hover:bg-slate-900/95 py-3 px-3 border-r border-slate-800 min-w-[220px] transition-colors whitespace-nowrap">
                          <div className="flex items-center gap-2.5">
                            <HoldingLogo 
                              holding={h} 
                              className="w-10 h-10 rounded-xl" 
                              fallbackClass="text-xs"
                              accentColor={isClosed ? '#f59e0b' : '#10b981'}
                            />
                            <div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-[12px] transition-colors block text-slate-100 hover:text-emerald-400">
                                  {h.name}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                <span className="text-[10.5px] text-slate-400 font-mono font-bold">{h.symbol}</span>
                                {h.quote_date && (() => {
                                  const status = getQuoteBadgeStatus(h.quote_date, expectedLastTradingDay);
                                  return (
                                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[8.5px] font-bold ${
                                      status.isUpToDate
                                        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/25'
                                        : 'bg-amber-500/10 text-amber-400/90 border border-amber-500/20'
                                    }`}>
                                      <span className={`w-1.5 h-1.5 rounded-full ${status.isUpToDate ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                                      {status.label}
                                    </span>
                                  );
                                })()}
                              </div>
                              {(h.sector || h.market_cap) && (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                  {h.sector && h.sector !== 'Unknown' && (
                                    <span className="text-[9.5px] font-semibold text-slate-400 dark:text-slate-400 tracking-tight">
                                      {h.sector}
                                    </span>
                                  )}
                                  {h.sector && h.sector !== 'Unknown' && h.market_cap && h.market_cap !== 'Unknown' && (
                                    <span className="text-[9px] text-slate-500">•</span>
                                  )}
                                  {h.market_cap && h.market_cap !== 'Unknown' && (
                                    <span className="text-[9px] px-1.5 py-0.2 rounded font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20">
                                      {h.market_cap}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {statusFilter === 'closed' ? (
                          <>
                            <td className="py-3 px-3 text-right font-mono text-slate-200 font-bold whitespace-nowrap">
                              {soldQty.toLocaleString()}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-300 whitespace-nowrap">
                              {formatMoney(avgBuy, true)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-amber-400 font-bold whitespace-nowrap">
                              {formatMoney(avgSell, true)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-200 font-bold whitespace-nowrap">
                              {formatMoney(investedVal, true)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-100 font-black whitespace-nowrap">
                              {formatMoney(redeemedVal, true)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              <div className={isRealizedPositive ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                                {isRealizedPositive ? '+' : ''}{formatMoney(realizedPnl, true)}
                              </div>
                              <div className={`text-[9px] ${isRealizedPositive ? 'text-emerald-500/70' : 'text-rose-500/70'}`}>
                                {isRealizedPositive ? '+' : ''}{realizedPnlPct}%
                              </div>
                            </td>
                            {/* Closed Position Dividend */}
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              {Number(h.total_dividends || 0) > 0 ? (
                                <span className="text-amber-400 font-bold">
                                  {formatMoney(h.total_dividends, true)}
                                </span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              {qty > 0 ? (
                                <span className="text-slate-200 font-bold">{qty.toLocaleString()}</span>
                              ) : (
                                <span className="text-slate-600 font-medium">0</span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-400 whitespace-nowrap" title="Unrealized Average Buy Price">{formatMoney(h.avg_buy_price, true)}</td>
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              <div className="text-[12px] font-bold text-emerald-400 font-black">
                                {formatMoney(h.current_price, true)}
                              </div>
                              {h.day_change !== undefined && (
                                <div className={`text-[9.5px] font-bold inline-flex items-center justify-end gap-1 whitespace-nowrap ${
                                  (h.day_change || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}>
                                  {(h.day_change || 0) >= 0 ? (
                                    <ArrowUp className="w-2.5 h-2.5 stroke-[3] shrink-0" />
                                  ) : (
                                    <ArrowDown className="w-2.5 h-2.5 stroke-[3] shrink-0" />
                                  )}
                                  <span>{(h.day_change || 0) >= 0 ? '+' : '-'}{formatMoney(Math.abs(h.day_change), true)}</span>
                                  <span className="opacity-80">({(h.day_change_pct || 0) >= 0 ? '+' : ''}{h.day_change_pct || 0}%)</span>
                                </div>
                              )}
                              {h.nse_price > 0 && h.bse_price > 0 && (
                                <div className="text-[9.5px] text-emerald-400/90 font-mono mt-0.5 text-right whitespace-nowrap">
                                  NSE: ₹{h.nse_price} | BSE: ₹{h.bse_price}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-slate-100 whitespace-nowrap">
                              {formatMoney(h.investedValueINR, true)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-black text-slate-100 whitespace-nowrap">
                              {formatMoney(h.currentValueINR, true)}
                            </td>
                            {/* Unrealized P&L */}
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              <div className={isGainPositive ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                                {isGainPositive ? '+' : ''}{formatMoney(h.gainINR || 0, true)}
                              </div>
                              <div className={`text-[9px] ${isGainPositive ? 'text-emerald-500/70' : 'text-rose-500/70'}`}>
                                {isGainPositive ? '+' : ''}{h.gainPct || 0}%
                              </div>
                            </td>
                            {/* Realized P&L */}
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              {Number(h.realized_pnl || 0) !== 0 ? (
                                <span className={Number(h.realized_pnl) >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                                  {Number(h.realized_pnl) >= 0 ? '+' : ''}{formatMoney(h.realized_pnl, true)}
                                </span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            {/* Dividend */}
                            <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                              {Number(h.total_dividends || 0) > 0 ? (
                                <span className="text-amber-400 font-bold">
                                  {formatMoney(h.total_dividends, true)}
                                </span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                          </>
                        )}

                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <button onClick={(e) => { e.stopPropagation(); onDeleteHolding(h.id); }} className="p-1 hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 rounded-lg" title="Delete Position">
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </td>
                      </motion.tr>
                    );
                  })}
                  {sortedHoldings.length === 0 && (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-600 text-xs">
                        No stocks found matching current status filter ({statusFilter})
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {totalRecords > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-slate-800/80 bg-slate-900/40 text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <span>
                    Showing <span className="font-bold text-slate-200">{startRecord}</span> to{' '}
                    <span className="font-bold text-slate-200">{endRecord}</span> of{' '}
                    <span className="font-bold text-slate-200">{totalRecords}</span> stocks
                  </span>
                  <div className="h-3 w-px bg-slate-800 mx-1" />
                  <div className="flex items-center gap-1.5">
                    <span>Show:</span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value));
                        setCurrentPage(1);
                      }}
                      className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 text-xs text-slate-200 focus:outline-none cursor-pointer"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                      <option value="ALL">All ({totalRecords})</option>
                    </select>
                  </div>
                </div>

                {pageSize !== 'ALL' && totalPages > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage(1)}
                      className="p-1 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
                      title="First Page"
                    >
                      <ChevronsLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      className="p-1 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
                      title="Previous Page"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2 font-mono font-medium text-xs text-slate-300">
                      Page <span className="font-bold text-emerald-400">{safePage}</span> of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      className="p-1 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
                      title="Next Page"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage(totalPages)}
                      className="p-1 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
                      title="Last Page"
                    >
                      <ChevronsRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </AnimatedItem>

      </AnimatedPage>

      {selectedHolding && (
        <HoldingDetailModal holding={selectedHolding} onClose={closeDetail} onRefresh={onRefresh} />
      )}
    </>
  );
}
