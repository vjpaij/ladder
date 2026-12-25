import React, { useState, useEffect, lazy, Suspense } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, Trash2, Loader2 } from 'lucide-react';
import { ThemeAuthProvider } from './context/ThemeAuthContext';
import { useThemeAuth } from './context/ThemeAuthContext';
import Sidebar from './components/Sidebar';
import TopNavbar from './components/TopNavbar';
import HoldingDetailModal from './components/HoldingDetailModal';
import EditProfileModal from './components/EditProfileModal';
import ErrorBoundary from './components/ErrorBoundary';
import LoginView from './views/LoginView';
import OverviewView from './views/OverviewView';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { extractErrorMessage } from './utils/extractErrorMessage';

// Code-split secondary views: loaded on demand with auto-retry and stale-bundle recovery
const CalendarView = lazyWithRetry(() => import('./views/CalendarView'), 'CalendarView');
const StockAnalysisView = lazyWithRetry(() => import('./views/StockAnalysisView'), 'StockAnalysisView');
const BuyAnalysisView = lazyWithRetry(() => import('./views/BuyAnalysisView'), 'BuyAnalysisView');
const IndianStocksView = lazyWithRetry(() => import('./views/IndianStocksView'), 'IndianStocksView');
const UsStocksView = lazyWithRetry(() => import('./views/UsStocksView'), 'UsStocksView');
const MutualFundsView = lazyWithRetry(() => import('./views/MutualFundsView'), 'MutualFundsView');
const NpsView = lazyWithRetry(() => import('./views/NpsView'), 'NpsView');
const BankView = lazyWithRetry(() => import('./views/BankView'), 'BankView');
const EpfView = lazyWithRetry(() => import('./views/EpfView'), 'EpfView');
const LiabilitiesView = lazyWithRetry(() => import('./views/LiabilitiesView'), 'LiabilitiesView');
const DividendsView = lazyWithRetry(() => import('./views/DividendsView'), 'DividendsView');
const ReportsView = lazyWithRetry(() => import('./components/ReportsView'), 'ReportsView');
const DatabaseStudioView = lazyWithRetry(() => import('./views/DatabaseStudioView'), 'DatabaseStudioView');
const ExcelToolsView = lazyWithRetry(() => import('./views/ExcelToolsView'), 'ExcelToolsView');
const AddInvestmentView = lazyWithRetry(() => import('./views/AddInvestmentView'), 'AddInvestmentView');
const TradingJournalView = lazyWithRetry(() => import('./views/TradingJournalView'), 'TradingJournalView');

// Minimal loading fallback shown while a lazy chunk is fetching
function ViewLoader() {
  return (
    <div className="flex items-center justify-center w-full h-64">
      <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
    </div>
  );
}

export default function App() {
  return (
    <ThemeAuthProvider>
      <AppInner />
    </ThemeAuthProvider>
  );
}

function AppInner() {
  const { token } = useThemeAuth();
  return token ? <AuthenticatedApp /> : <LoginView />;
}

function AuthenticatedApp() {
  const { setFxRate, showError, showSuccess, showPrompt } = useThemeAuth();
  const [currentView, setCurrentView] = useState('overview');
  // Instant SWR hydration within the current browser tab session (never serve stale cross-session localStorage on fresh login)
  const [summary, setSummary] = useState(() => {
    try {
      if (sessionStorage.getItem('ladder_fresh_login') === '1') return null;
      const raw = sessionStorage.getItem('ladder_cache_summary');
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  });
  const [holdings, setHoldings] = useState(() => {
    try {
      if (sessionStorage.getItem('ladder_fresh_login') === '1') return [];
      const raw = sessionStorage.getItem('ladder_cache_holdings');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(h => h.id !== '443a9aff-f457-4c80-90a1-9157172cfaa9') : [];
    } catch { return []; }
  });
  const [liabilities, setLiabilities] = useState(() => {
    try {
      if (sessionStorage.getItem('ladder_fresh_login') === '1') return [];
      const raw = sessionStorage.getItem('ladder_cache_liabilities');
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);
  const [targetPortfolio, setTargetPortfolio] = useState(null);
  const [selectedHoldingModal, setSelectedHoldingModal] = useState(null);
  const [deleteConfirmHolding, setDeleteConfirmHolding] = useState(null);
  const [isDeletingHolding, setIsDeletingHolding] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(new Date().toLocaleTimeString());
  const [toast, setToast] = useState(null);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const reportsBackHandlerRef = React.useRef(null);

  const handleGlobalBack = () => {
    if (currentView === 'reports' && reportsBackHandlerRef.current) {
      const handled = reportsBackHandlerRef.current();
      if (handled) return;
    }
    setTargetPortfolio(null);
    setCurrentView('overview');
  };

  useEffect(() => {
    try {
      sessionStorage.removeItem('ladder_fresh_login');
    } catch {}
    // Fast mount: read warm coalesced server snapshot immediately (<30ms) without forcing redundant double recompute
    fetchDashboardData(false, false);

    // Defer background price auto-sync by 1.5s so initial dashboard render has 100% priority
    const loginRefreshTimer = setTimeout(() => {
      handleRefreshPrices({ trigger: 'LOGIN', silent: true });
    }, 1500);

    // Refresh periodically while the dashboard is open (60s, paused when tab is hidden to prevent 429/502 bursts).
    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchDashboardData(true);
    }, 60000);

    // Throttled refresh when user switches back to this tab (min 30s cooldown prevents double-firing focus + visibilitychange)
    let lastFocusRefresh = Date.now();
    const handleFocus = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastFocusRefresh < 30000) return;
      lastFocusRefresh = now;
      fetchDashboardData(true);
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      clearTimeout(loginRefreshTimer);
      clearInterval(pollInterval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, []);

  // Global Auto-Select: Highlight existing text or numbers on focus/click so edits overwrite immediately
  useEffect(() => {
    let activeFocusedTarget = null;

    const handleFocusIn = (e) => {
      const target = e.target;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.readOnly &&
        !target.disabled
      ) {
        const inputType = (target.type || 'text').toLowerCase();
        const selectableTypes = ['text', 'number', 'search', 'tel', 'url', 'email', 'password', ''];
        if (target.tagName === 'TEXTAREA' || selectableTypes.includes(inputType)) {
          activeFocusedTarget = target;
          setTimeout(() => {
            try {
              if (document.activeElement === target && typeof target.select === 'function') {
                target.select();
              }
            } catch (err) {
              // Ignore if element type does not support text selection range
            }
          }, 0);
        }
      }
    };

    const handleMouseUp = (e) => {
      const target = e.target;
      if (
        target &&
        target === activeFocusedTarget &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.readOnly &&
        !target.disabled
      ) {
        setTimeout(() => {
          activeFocusedTarget = null;
        }, 150);
      }
    };

    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('mouseup', handleMouseUp, true);

    return () => {
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('mouseup', handleMouseUp, true);
    };
  }, []);

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  const fetchDashboardData = async (isSilent = false, forceRefresh = false, retryCount = 0) => {
    try {
      const qs = forceRefresh ? '?forceRefresh=true' : '';
      const [sumRes, holdRes, liabRes] = await Promise.all([
        axios.get(`/api/summary${qs}`),
        axios.get(`/api/holdings${qs}`),
        axios.get('/api/liabilities')
      ]);
      const cleanHoldings = Array.isArray(holdRes.data)
        ? holdRes.data.filter(h => h.id !== '443a9aff-f457-4c80-90a1-9157172cfaa9')
        : [];
      setSummary(sumRes.data);
      setHoldings(cleanHoldings);
      setLiabilities(liabRes.data);
      setLastUpdated(new Date().toLocaleTimeString());

      // Persist snapshot to sessionStorage for fast tab navigation within the active session
      try {
        sessionStorage.setItem('ladder_cache_summary', JSON.stringify(sumRes.data));
        sessionStorage.setItem('ladder_cache_holdings', JSON.stringify(cleanHoldings));
        sessionStorage.setItem('ladder_cache_liabilities', JSON.stringify(liabRes.data));
      } catch (_) {}

      // Sync live FX rate into global context so all currency conversions use today's real rate
      if (sumRes.data.fxRate) setFxRate(sumRes.data.fxRate);
      // Only broadcast calendar reload on explicit non-silent refreshes (prevents 60s /api/daily-pnl storms)
      if (!isSilent || forceRefresh) {
        window.dispatchEvent(new CustomEvent('ladder-data-updated'));
      }
    } catch (err) {
      const status = err.response?.status;
      // Retry transient Render wake-up / gateway 502/503/504 responses automatically
      if (retryCount < 3 && (!status || status === 502 || status === 503 || status === 504)) {
        await new Promise(resolve => setTimeout(resolve, 1500 * (retryCount + 1)));
        return fetchDashboardData(isSilent, forceRefresh, retryCount + 1);
      }
      if (!isSilent) {
        console.error('[App] Failed to fetch dashboard data:', err);
        const responseData = err.response?.data;
        const isUnreachableApi = !err.response || (
          err.response.status === 500 && typeof responseData === 'string'
        );
        setToast({
          type: 'error',
          message: isUnreachableApi
            ? 'API server unavailable. Start the app with npm run dev to run the API and web app together.'
            : 'Dashboard request failed: ' + extractErrorMessage(err)
        });
      }
    }
  };

  const handleRefreshPrices = async (options = {}) => {
    const isSilent = options.silent || false;
    const trigger = options.trigger || 'MANUAL';
    if (!isSilent) {
      setIsRefreshing(true);
    }
    try {
      const refreshRes = await axios.post('/api/refresh-prices', { trigger });
      if (refreshRes.data?.queued) {
        // Poll until background login sync finishes (delta pull + live prices + EOD catch-up)
        let updatedCount = 0;
        let missedEodRebuilt = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          try {
            const st = await axios.get('/api/refresh-prices/status');
            updatedCount = Number(st.data?.updatedCount) || 0;
            missedEodRebuilt = Boolean(st.data?.missedEodRebuilt);
            if (!st.data?.active) break;
          } catch {
            break;
          }
        }
        // Always refresh dashboard (and Calendar/Trend/FX listeners when changes occurred) once login sync settles
        if (updatedCount > 0 || missedEodRebuilt || trigger === 'LOGIN') {
          await fetchDashboardData(true, updatedCount > 0 || missedEodRebuilt);
        }
      } else {
        await fetchDashboardData(true, true);
      }
      if (!isSilent) {
        setToast({
          type: 'success',
          message: 'Live prices, mutual fund NAVs & FX rates synced successfully!'
        });
      }
    } catch (err) {
      console.error('[App] Error refreshing prices:', err);
      if (!isSilent) {
        setToast({
          type: 'error',
          message: 'Could not refresh prices: ' + extractErrorMessage(err)
        });
      }
    } finally {
      if (!isSilent) {
        setIsRefreshing(false);
      }
    }
  };

  const handleDeleteHolding = (id) => {
    const holding = holdings.find(h => h.id === id);
    if (!holding) return;
    setDeleteConfirmHolding(holding);
  };

  const handleConfirmDeleteHolding = async () => {
    if (!deleteConfirmHolding) return;
    setIsDeletingHolding(true);
    const label = deleteConfirmHolding.name || deleteConfirmHolding.symbol;
    try {
      await axios.delete(`/api/holdings/${deleteConfirmHolding.id}`);
      setDeleteConfirmHolding(null);
      await fetchDashboardData();
      setToast({ type: 'success', message: `Position "${label}" removed from portfolio.` });
    } catch (err) {
      showError('Error deleting holding: ' + (err.response?.data?.error || err.message));
    } finally {
      setIsDeletingHolding(false);
    }
  };

  const handleEditHolding = async (holding) => {
    const newQtyStr = await showPrompt(`New quantity for ${holding.name}:`, holding.quantity);
    if (newQtyStr === null) return;
    const newQty = Number(newQtyStr);

    let newPriceStr = null;
    let newPrice = Number(holding.current_price);
    
    // Always ask for price, even for mutual funds, if they want to override
    newPriceStr = await showPrompt(`Current price (${holding.currency}):`, holding.current_price);
    if (newPriceStr !== null) {
      newPrice = Number(newPriceStr);
    }
    
    axios.put(`/api/holdings/${holding.id}`, {
      ...holding,
      quantity: Number(newQty),
      current_price: Number(newPrice)
    }).then(() => {
      fetchDashboardData();
      setToast({ type: 'success', message: `${holding.name} updated.` });
    }).catch(err => {
      showError('Error updating holding: ' + (err.response?.data?.error || err.message));
    });
  };

  const handleCloseBankAccount = async (holding, reopen = false, reopenBalance = 0) => {
    if (reopen) {
      try {
        await axios.put(`/api/holdings/${holding.id}`, { ...holding, quantity: 1, current_price: reopenBalance });
        await fetchDashboardData();
        setToast({ type: 'success', message: `${holding.name} reopened.` });
      } catch (err) {
        setToast({ type: 'error', message: `Could not reopen ${holding.name}: ${err.message}` });
      }
      return;
    }
    try {
      await axios.put(`/api/holdings/${holding.id}`, {
        ...holding,
        quantity: 0,
        current_price: 0
      });
      await fetchDashboardData();
      setToast({ type: 'success', message: `${holding.name} closed.` });
    } catch (err) {
      setToast({ type: 'error', message: `Could not close ${holding.name}: ${err.message}` });
    }
  };

  const handleCloseLiability = async (liability, reopen = false, reopenBalance = 0) => {
    if (reopen) {
      try {
        await axios.put(`/api/liabilities/${liability.id}`, {
          ...liability,
          outstanding_balance: Number(reopenBalance)
        });
        await fetchDashboardData();
        setToast({ type: 'success', message: `${liability.name} reopened.` });
      } catch (err) {
        setToast({ type: 'error', message: `Could not reopen ${liability.name}: ${err.message}` });
      }
      return;
    }
    try {
      await axios.put(`/api/liabilities/${liability.id}`, {
        ...liability,
        outstanding_balance: 0
      });
      await fetchDashboardData();
      setToast({ type: 'success', message: `${liability.name} closed.` });
    } catch (err) {
      setToast({ type: 'error', message: `Could not close ${liability.name}: ${err.message}` });
    }
  };

  const renderView = () => {
    switch (currentView) {
      case 'overview':
        return <OverviewView key="overview" summary={summary} holdings={holdings} liabilities={liabilities} onNavigate={setCurrentView} />;
      case 'calendar':
        return <CalendarView key="calendar" />;
      case 'stock_analysis':
        return <StockAnalysisView key="stock_analysis" holdings={holdings} onSelectHolding={setSelectedHoldingModal} onRefresh={fetchDashboardData} />;
      case 'buy_analysis':
        return <StockAnalysisView key="stock_analysis_buy" initialTab="buy" holdings={holdings} onSelectHolding={setSelectedHoldingModal} onRefresh={fetchDashboardData} />;
      case 'stock_journal':
      case 'trade_journal':
        return <TradingJournalView key="trade_journal" holdings={holdings} onSelectHolding={setSelectedHoldingModal} />;
      case 'indian_stocks':
        return <IndianStocksView key="indian_stocks" summary={summary} holdings={holdings} onDeleteHolding={handleDeleteHolding} onEditHolding={handleEditHolding} onRefresh={fetchDashboardData} onOpenAddModal={() => { setTargetPortfolio('in_stocks'); setCurrentView('add_investment'); }} />;
      case 'us_stocks':
        return <UsStocksView key="us_stocks" summary={summary} holdings={holdings} onDeleteHolding={handleDeleteHolding} onEditHolding={handleEditHolding} onRefresh={fetchDashboardData} onOpenAddModal={() => { setTargetPortfolio('us_stocks'); setCurrentView('add_investment'); }} />;
      case 'mutual_funds':
        return <MutualFundsView key="mutual_funds" summary={summary} holdings={holdings} onDeleteHolding={handleDeleteHolding} onEditHolding={handleEditHolding} onRefresh={fetchDashboardData} onOpenAddModal={() => { setTargetPortfolio('mutual_funds'); setCurrentView('add_investment'); }} />;
      case 'nps':
        return <NpsView key="nps" summary={summary} holdings={holdings} onDeleteHolding={handleDeleteHolding} onEditHolding={handleEditHolding} onRefresh={fetchDashboardData} onOpenAddModal={() => { setTargetPortfolio('nps'); setCurrentView('add_investment'); }} />;
      case 'bank':
        return <BankView key="bank" holdings={holdings} onSelectHolding={(h) => setSelectedHoldingModal(h)} onCloseHolding={handleCloseBankAccount} onOpenAddModal={() => { setTargetPortfolio('bank'); setCurrentView('add_investment'); }} />;
      case 'epf':
        return <EpfView key="epf" holdings={holdings} onSelectHolding={(h) => setSelectedHoldingModal(h)} onOpenAddModal={() => { setTargetPortfolio('epf'); setCurrentView('add_investment'); }} />;
      case 'liabilities':
        return <LiabilitiesView key="liabilities" liabilities={liabilities} onSelectHolding={(h) => setSelectedHoldingModal(h)} onCloseLiability={handleCloseLiability} onOpenAddModal={() => { setTargetPortfolio('loans'); setCurrentView('add_investment'); }} />;
      case 'dividends':
        return <DividendsView key="dividends" holdings={holdings} onRefresh={fetchDashboardData} />;
      case 'reports':
        return <ReportsView key="reports" summary={summary} holdings={holdings} registerBackHandler={(fn) => { reportsBackHandlerRef.current = fn; }} />;
      case 'database':
        return <DatabaseStudioView key="database" />;
      case 'excel_tools':
        return <ExcelToolsView key="excel_tools" onRefresh={fetchDashboardData} />;
      case 'add_investment':
        return <AddInvestmentView key="add_investment" initialPortfolio={targetPortfolio} onRefresh={fetchDashboardData} />;
      default:
        return <OverviewView key="overview" summary={summary} holdings={holdings} liabilities={liabilities} onNavigate={setCurrentView} />;
    }
  };

  return (
    <div className="flex min-h-screen bg-obsidian-950 text-slate-100 antialiased font-sans p-2 sm:p-3 md:p-4 gap-3 md:gap-4 overflow-hidden">
      
      {/* Left Sidebar */}
      <Sidebar
        currentView={currentView}
        setCurrentView={setCurrentView}
        summary={summary}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
      />

      {/* Right Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 h-[calc(100vh-1rem)] md:h-[calc(100vh-2rem)] gap-3 md:gap-4">
        
        <ErrorBoundary>
          <TopNavbar
            currentView={currentView}
            onRefreshPrices={handleRefreshPrices}
            isRefreshing={isRefreshing}
            lastUpdated={lastUpdated}
            holdings={holdings}
            liabilities={liabilities}
            onSelectHolding={(h) => setSelectedHoldingModal(h)}
            onNavigate={(view) => { setTargetPortfolio(null); setCurrentView(view); }}
            onOpenProfile={() => setIsEditProfileOpen(true)}
            summary={summary}
          />
        </ErrorBoundary>

        <main className="flex-1 glass-card border border-slate-800 rounded-3xl overflow-y-auto w-full relative">
          <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
            <ErrorBoundary key={currentView} resetKey={currentView}>
              <Suspense fallback={<ViewLoader />}>
                {renderView()}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>

      </div>

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl shadow-2xl backdrop-blur-2xl border flex items-center gap-3 ${
              toast.type === 'error'
                ? 'bg-rose-950/90 border-rose-800/80 text-rose-200'
                : 'bg-slate-900/95 border-emerald-500/40 text-slate-100'
            }`}
          >
            <div className={`w-2 h-2 rounded-full ${toast.type === 'error' ? 'bg-rose-500' : 'bg-emerald-400 animate-pulse'}`} />
            <span className="text-xs font-bold">{toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Holding Detail Modal */}
      {selectedHoldingModal && (
        <HoldingDetailModal
          holding={selectedHoldingModal}
          onClose={() => setSelectedHoldingModal(null)}
          onRefresh={fetchDashboardData}
        />
      )}

      {/* Floating Bottom-Right Back Button (Persistent, Transparent, Only Arrow Symbol) */}
      <AnimatePresence>
        {currentView && currentView !== 'overview' && (
          <motion.button
            initial={{ scale: 0, opacity: 0, y: 15 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0, opacity: 0, y: 15 }}
            onClick={handleGlobalBack}
            className="fixed bottom-6 right-6 z-40 w-11 h-11 rounded-full bg-slate-900/30 hover:bg-slate-900/60 dark:bg-slate-800/40 dark:hover:bg-slate-700/60 backdrop-blur-md border border-slate-400/20 dark:border-slate-600/30 text-slate-800 dark:text-white shadow-xl cursor-pointer transition-all hover:scale-110 flex items-center justify-center group"
            title="Back"
          >
            <ArrowLeft className="w-5 h-5 group-hover:-translate-x-0.5 transition-transform" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Edit Profile Modal */}
      <EditProfileModal
        isOpen={isEditProfileOpen}
        onClose={() => setIsEditProfileOpen(false)}
      />

      {/* Standard Themed Position Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteConfirmHolding && (
          <div 
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
            onClick={() => !isDeletingHolding && setDeleteConfirmHolding(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              className="modal-surface w-full max-w-sm rounded-2xl border border-slate-700/80 p-5 shadow-2xl space-y-4"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-500 shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white">Delete Position</h3>
                  <span className="text-[10px] text-slate-500 uppercase tracking-wider font-mono">Portfolio Scheme</span>
                </div>
              </div>

              <div className="text-xs space-y-1.5 leading-relaxed text-slate-700 dark:text-slate-300">
                <p>
                  Are you sure you want to delete <span className="font-bold text-rose-500">{deleteConfirmHolding.name || deleteConfirmHolding.symbol}</span>?
                </p>
                <p className="text-[11px] text-slate-500 pt-1">
                  This will permanently remove this position and all its transactions from your portfolio. This action cannot be undone.
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={isDeletingHolding}
                  onClick={() => setDeleteConfirmHolding(null)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingHolding}
                  onClick={handleConfirmDeleteHolding}
                  className="rounded-xl px-4 py-1.5 text-xs font-black bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-500/25 transition-all cursor-pointer disabled:opacity-50"
                >
                  {isDeletingHolding ? 'Deleting...' : 'Delete'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
