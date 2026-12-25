# Workspace Rules for Ladder Project

## Core Operating Philosophy & Critical Thinking Mandates

- **NEVER BE A "YES MAN" — CHALLENGE DIVERGENT PREMISES CONSTRUCTIVELY**:
  The agent MUST NEVER act as a passive "yes man" who reflexively agrees with, rubber-stamps, or flatters every assumption, question, or proposal made by the user. If the user's premise or suggestion differs from empirical financial data, backtested results, sound mathematics, or established risk-management principles, the agent MUST respectfully challenge the user, articulate the counter-perspective, and lay out downstream risks and trade-offs. The ultimate objective is never argument for its own sake, but ensuring that every final decision is **practical, logical, robust, and demonstrably right**.

- **DATA-DRIVEN & EMPIRICALLY PROVEN DECISIONS — SUBSTANTIAL EVIDENCE MANDATE**:
  All decisions, architectural changes, algorithm adjustments, threshold tunings, and code refactors MUST be strictly data-driven and empirically proven wherever applicable and necessary. Intuitive speculation, unverified heuristics, and superficial patches are prohibited. Before altering core logic (such as risk corridors, buy/sell rules, valuation formulas, or ingestion pipelines), the agent MUST substantiate the change with solid evidence (multi-year backtests, trade ledgers, win rates, P&L deltas, or mathematical proofs) and present the evidence transparently.

## Agent Delegation & Model Rules

1. **DIRECT ANTIGRAVITY EXECUTION (OPENROUTER DELEGATION DISABLED)**:
   - Per explicit user instruction, OpenRouter (openrouter-delegate MCP) delegation is **OFF**. Handle all code, debugging, and documentation tasks directly using Antigravity.

## Mandatory Pre-Execution & Post-Execution Rules

1. **FIRST STEP - READ MASTER CONTEXT (`LADDER.md`)**:
   - Before planning, designing, or implementing any code changes, refactors, bug fixes, or integrations, you **MUST** read [LADDER.md](file:///c:/Users/Vijay%20Pai/MyData/Projects/ladder/LADDER.md).
   - Fully understand the architectural layout, UI/UX guidelines, existing data models, API endpoints, and component hierarchy.

2. **MANDATORY END-TO-END DEPENDENCY MAPPING & UNIVERSAL VIEW SYNCHRONIZATION**:
   **ZERO TOLERANCE FOR OUT-OF-SYNC PAGES OR DISPARATE CALCULATION ENGINES**:
   - **UNIFIED REAL-TIME SOURCE OF TRUTH**: All pages (Dashboard, Calendar, Portfolios, Detail Modals, Reports) MUST update dynamically in real time and share the exact same underlying calculation engine (`computePortfolioValuation` and `liveQuoteCache`). Never create separate, ad-hoc, or divergent calculation formulas or scripts for individual pages.
   - **DYNAMIC ZERO-SCRIPT SYNCHRONIZATION**: Today's current day metrics (Net Worth, Total Assets, Total Liabilities, Day P&L, and Category Breakdowns) across all views (including Calendar Heatmap and Holding Detail timelines) MUST compute dynamically on-the-fly from live database holdings and price feeds. No manual or background batch scripts should ever be required for the current day to be in sync.
   - **MANDATORY CROSS-PAGE AUDIT BEFORE COMPLETION**: Before completing any task, delivering a response, or presenting data to the user, you **MUST autonomously verify every single affected view and section** (Dashboard, Calendar, Indian Equity, US Equity, Mutual Funds, NPS, Bank, EPF, Liabilities, Dividends, Reports, and Holding Detail Modals) to confirm that all records, totals, and breakdowns match with exact 1-to-1 parity down to the cent.
   - Whenever modifying calculations, transaction handling, price feeds, or corporate actions, you **MUST** autonomously audit, update, and verify all 6 interconnected pipelines across the application:
   - **Pipeline 1 (Database & Ingestion Layer)**: Supabase tables (`holdings`, `transactions`, `dividends`, `liabilities`), ingestion scripts, and validation engines.
   - **Pipeline 2 (Real-Time Price & Forex Engine)**: `liveQuoteCache`, `priceEngine.js`, `/api/fx-rate`, and `ThemeAuthContext.jsx`.
   - **Pipeline 3 (Holding Detail & Dense Timeline)**: `/api/holding/:id/detail`, FIFO lot engine, Tracker Chart, Actual Chart, and transaction ledger.
   - **Pipeline 4 (Portfolio Summaries & Hero Metrics)**: `/api/summary`, `/api/holdings`, `OverviewView.jsx`, and TopNavbar.
   - **Pipeline 5 (Time-Series & Calendar Heatmap)**: `data/portfolio_eod_logs.json`, `pnl_history`, and `/api/daily-pnl`. Historical past sessions are stored in EOD logs while today's snapshot is computed dynamically in real time. Historical script `rebuild_portfolio_eod.mjs` is only for backfilling past multi-year histories.
   - **Pipeline 6 (UI/UX, Themes & Precision)**: High-contrast light/dark themes, exact 2-decimal floating precision, `DD-MM-YYYY` dates, and non-repetitive text.

3. **FINAL STEP - UPDATE MASTER CONTEXT & DOCUMENTATION (`LADDER.md` & `README.md`)**:
   - Whenever any file, feature, or architecture in the codebase is modified, added, or deleted, you **MUST** update both [LADDER.md](file:///c:/Users/Vijay%20Pai/MyData/Projects/ladder/LADDER.md) and [README.md](file:///c:/Users/Vijay%20Pai/MyData/Projects/ladder/README.md).
   - Record all changes in the **Change Log & Maintenance History** table in `LADDER.md` with:
     - Version increment (e.g. `v1.1.0`)
     - Date
     - Clear description of architectural, feature, or database changes
     - Author/Agent identifier
   - Ensure `README.md` accurately describes current features, architecture, scripts, and workflows.

4. **MANDATORY CONFIRMATION ON ALL DELETE ACTIONS**:
   - Any user action that deletes or removes data (holdings, transactions, recurring SIPs, profile media) MUST always prompt for explicit user confirmation (`window.confirm`) displaying the asset or schedule name before executing. Never perform unconfirmed deletions.

5. **MANDATORY FINANCIAL DATA INTEGRITY & ANTI-HALLUCINATION PROTOCOL**:
   - **ZERO ASSUMPTIONS & ZERO HARDCODED HEURISTICS**: Financial figures must NEVER be guessed, simulated with arbitrary noise, or approximated with heuristic percentages. If an NAV or price feed is unavailable, the system must retain the verified last-known closing quote with zero synthetic fluctuation.
   - **DATABASE QUERY PAGINATION GUARD**: All database queries on `transactions`, `holdings`, `dividends`, `liabilities`, and `pnl_history` MUST implement explicit pagination loops (`range(from, from + batchSize - 1)`) or exact row count checks. Never execute unpaginated `.select('*')` on tables that can exceed Supabase's default 1,000-row limit.
   - **WEEKEND & NON-TRADING MARKET INVARIANCE**: On Saturdays, Sundays, and exchange holidays, all equity, MF, and NPS asset valuations MUST strictly carry forward Friday's finalized closing valuations. Daily P&L for non-trading sessions MUST strictly equal `₹0.00 (0.00%)` with `0 changes` unless a manual user deposit/withdrawal occurred.
   - **MANDATORY PRE-HANDOFF AUTOMATED INTEGRITY TEST**: Before marking any task complete or delivering numbers to the user, you **MUST execute `node scripts/verify_financial_integrity.mjs`** and obtain a 100% PASS across all 5 financial invariance assertions (Balance Sheet equation, Cross-Endpoint Parity, Pagination Safety, and Weekend Invariance).

6. **ZERO UNNECESSARY TEXT & MINIMALIST FINTECH AESTHETICS**:
   - **NO DESCRIPTIVE PARAGRAPHS OR SUBTITLES**: Never add explanatory subtitles, filler paragraphs, or descriptive blurbs under headers, cards, or metrics (e.g. 'Institutional-grade asset allocation...', 'Categorized via internet data...', 'Track date-by-date performance...').
   - Keep headers, cards, tables, and views ultra-clean, minimal, and elegant. Let data, metrics, charts, and clean titles speak for themselves without verbose statements or clutter.

7. **MANDATORY THEME-MATCHED POPUP, MODAL & DIALOG ARCHITECTURE**:
   - **UNIFIED DESIGN SYSTEM PARITY**: Every modal, dialog, and popup in the project MUST use the exact project theme tokens: `modal-surface reports-card` for the outer container, `border border-inherit`, `reports-subcard` for internal cards/forms, `text-inherit` or `--text-primary` for typography, and React `createPortal(..., document.body)` for true viewport centering and scroll isolation.
   - **ZERO HARDCODED GREY OVERLAYS & SILLY BUTTON CLUTTER**: Never use hardcoded dark grey slabs (`bg-slate-900`, `bg-slate-800`), saturated solid blocks, or redundant cancel buttons (e.g. displaying "+ Cancel" in headers beside "X"). Keep header controls minimal (clean title icon, primary action trigger if applicable, and standard "X" close button). Form actions (Save/Cancel) must live strictly within the form action footer.

8. **NPS DAILY SCRAPING & RESILIENT FALLBACK PROTOCOL**:
   - The system uses the official Protean CRA scraper (`https://www.npscra.proteantech.in`) and the `nps_daily_navs` table in Supabase as the primary source of truth for daily NPS NAVs.
   - Scheduled workflows and server routines MUST run automatically to scrape and persist daily NAV files into Supabase to prevent data gaps.
   - For missing past dates or when official Protean archives are temporarily unavailable, secondary aggregators like `npsnav.in` are permitted and documented fallbacks/backfills to ensure historical valuations remain complete and uninterrupted.

9. **STRICT TRADE/TRANSACTION DATE PARITY (NEVER ENTRY TIMESTAMP)**:
   - All financial valuations, EOD snapshots, P&L calculations, and ledger balances MUST strictly compute based on the **actual trade/transaction date** (`transaction.date` or `log_date`), NEVER the system entry timestamp (`created_at`).
   - **PREMATURE SNAPSHOT BAN**: No EOD snapshot may EVER be recorded in `pnl_history` for date $D$ before date $D$'s market session has completed and official prices/NAVs have been published and verified. Current day metrics must strictly remain dynamic in real-time.

10. **MANDATORY PAST-DATE TRANSACTION CASCADE & CONTINUOUS VIEW SYNCHRONIZATION**:
   - When any transaction, balance adjustment, corporate action, or holding entry is added, modified, or deleted for a past date ($T < \text{Today}$):
     - **Holdings & Current State**: The holding's entire chronological history from inception to present MUST be re-simulated via `recalculateHoldingState` (FIFO lots, buy quantity, sell quantity, average cost, net bank balance).
     - **Calendar & Historical EOD Logs**: All intermediate historical EOD logs in `pnl_history` and `data/portfolio_eod_logs.json` between date $T$ and yesterday MUST be synchronized (via `rebuild_portfolio_eod.mjs`), ensuring that EVERY historical day on the Calendar heatmap and every subsequent date correctly reflects the change.
     - **Universal View Synchronization**: All views (Dashboard, Calendar, Indian Equity, US Equity, Mutual Funds, NPS, Fixed Income, Liabilities, Reports, and Holding Detail Modals) MUST maintain 100% mathematical parity down to the cent with zero discrepancy.

11. **MANDATORY IN-MEMORY REACTIVE CACHING & EGRESS PROTECTION PROTOCOL**:
    - **ZERO REDUNDANT CLOUD NETWORK SWEEPS**: To strictly protect free cloud database tier limits (5 GB monthly egress), all read-heavy repetitive operations (`/api/summary`, `/api/holdings`, `/api/liabilities`, `/api/dividends`) MUST read from the server-side in-memory cache (`db.select` with `dbCache`).
    - **IMMEDIATE MUTATION INVALIDATION**: Whenever any transaction, holding, dividend, or liability record is inserted, updated, or deleted, the in-memory cache MUST immediately be invalidated via `db.invalidateCache()`, ensuring real-time UI responsiveness without wasteful network egress.
    - **ZERO RUNAWAY AUDIT TRIGGERS**: Never introduce database triggers that serialize full JSON row snapshots on high-frequency tables (such as holdings or transactions), preventing database disk bloat.

12. **CLOUD COMPRESSED BACKUP & 10-DAY RETENTION PROTOCOL**:
    - Complete database snapshots MUST be compressed losslessly with gzip (`.json.gz`, shrinking storage by ~93%) and stored in Supabase Cloud Storage (`ladder_backups` bucket).
    - Retention policy: **Unlimited backups within 10 days**. Any backup snapshots older than 10 days MUST automatically be pruned.
    - Automated daily execution: Daily backup runs automatically at 08:25 AM IST (just before 08:30 AM IST) via Express server scheduler and GitHub Actions (`daily_backup.yml`).
    - Manual backup & restoration: Supported directly via the user Profile dropdown menu ("Backup Database Now", "Restore Database" modal), `ExcelToolsView.jsx`, and CLI scripts (`scripts/backup_manager.mjs`, `scripts/restore_backup.mjs`), with explicit safety confirmations before executing any database overwrite.

13. **STRICT ANTI-HARDCODING & DYNAMIC ENGINE ARCHITECTURE PROTOCOL**:
    - **ZERO HARDCODED DATES, YEARS, OR HEURISTICS**: Never hardcode static calendar years, time-locked dates, single-year arrays/sets, or static assumptions in application code or backend services.
    - **DYNAMIC ALGORITHMIC IMPLEMENTATION**: Any functionality that is dynamic in nature (market trading schedules, exchange holidays, calendar dates, tax brackets, date arithmetic, recurring intervals) MUST be implemented algorithmically or through extensible multi-year dynamic registries (such as `server/services/marketCalendar.js`) capable of seamlessly evaluating across arbitrary future years (e.g. 2026, 2027, 2028, and beyond) without code modifications.

14. **MANDATORY CLIENT-SIDE AUTH SYNCHRONIZATION & INTERCEPTOR ARCHITECTURE**:
    - Axios and native `fetch` MUST implement synchronous token propagation and global request interceptors to guarantee that zero HTTP requests are dispatched without `Authorization: Bearer <token>` when a token exists in `localStorage`.
    - `login()` and `logout()` handlers in `ThemeAuthContext.jsx` MUST immediately and synchronously update `axios.defaults.headers.common.Authorization` prior to triggering component state changes, preventing child component `useEffect` race conditions on initial login and eliminating transient 401 "Authentication required" connection errors.

15. **VITE DEV SERVER WATCHER & PERSISTENCE ISOLATION PROTOCOL**:
    - All server-side data, cache, and script persistence files (`data/**`, `scripts/**`, `scratch/**`, `server/**`, `.json`, `.csv`, `.log`) MUST strictly be ignored by the Vite file watcher in `vite.config.js` via `server.watch.ignored`.
    - Prevents unwanted Vite full-page reloads, input focus resets, and UI flickering during automated background data syncing, price polling, and self-healing execution.

16. **AUTOMATED BACKGROUND SELF-HEALING & MISSING DATA RECOVERY PROTOCOL**:
    - The backend Express server MUST run background self-healing routines (`server/services/selfHealingService.js`) to continuously detect and heal missing historical FX rates, equity quotes, and mutual fund/NPS NAVs across past transactions and holdings.
    - If a market rate or NAV is temporarily unavailable, the system must persist the last-known quote and automatically correct it once upstream data becomes available, ensuring permanent financial ledger integrity without manual script execution.

17. **STRICT PROHIBITION ON AD-HOC STANDALONE SYNC SCRIPTS & MANDATORY ATOMIC CANONICAL DOMAIN ARCHITECTURE**:
    - **ZERO AD-HOC STANDALONE SYNC SCRIPTS**: Never create external or standalone reconciliation scripts (`*Sync.js`, ad-hoc batch repairers) to stitch together diverging database tables after the fact. Patching symptoms with disconnected background scripts creates technical debt, hidden race conditions, and maintenance sprawl.
    - **SINGLE CANONICAL DOMAIN SERVICE CONTRACT**: Any business entity represented across multiple database tables (such as dividends in `dividends` and `transactions`, or corporate actions across holdings and lots) MUST be managed strictly and exclusively through a single canonical domain service (e.g. `server/services/dividendService.js` and `server/services/corporateActionService.js`).
    - **ATOMIC MUTATIONS & UNIVERSAL VIEW PARITY ON WRITE**: All operations (insert, update, delete) MUST execute atomically across all underlying tables in a single write path, immediately trigger `recalculateHoldingState`, trigger past-date EOD rebuilds when applicable, and invalidate in-memory caches. All reading endpoints and views (Dashboard, KPI cards, Detail Modals, Ledgers, and Domain Hubs) MUST query the exact same canonical service to guarantee 100% real-time mathematical parity down to the cent without requiring background synchronization scripts.

18. **ZERO-CASCADE WRITE-THROUGH CACHING & INTRADAY EGRESS PROTECTION PROTOCOL**:
    - **WRITE-THROUGH IN-MEMORY CACHE (24-HOUR RESIDENCY)**: High-frequency relational tables (`transactions`, `holdings`, `categories`, `liabilities`, `dividends`) MUST remain resident in Node.js RAM (`dbCache`) with a 24-hour TTL. Mutations (`insert`, `update`, `delete`) MUST perform in-place write-through updates on the in-memory array (`dbCache`) rather than dropping the table and triggering a full 11,400-row cloud re-query.
    - **ZERO-CASCADE CROSS-INVALIDATION BAN**: Stock quote fluctuations, NAV updates, and holding adjustments MUST NEVER delete or invalidate the `transactions` cache. Historical transactions (dates, quantities, amounts) are invariant to market ticks and must remain cached indefinitely.
    - **INTRADAY QUOTES STRICTLY IN-MEMORY**: Live price ticks fetched during market trading hours must reside strictly in `liveQuoteCache` memory and in-memory holding objects. The server MUST NEVER issue continuous database `PATCH` calls to Supabase for intraday quote changes. Official holding closing prices are persisted strictly once at EOD (after market close at 06:30 PM IST or during scheduled EOD rebuild).
    - **SCOPED NPS & SUB-TABLE QUERIES ONLY**: Scrapers, rebuild scripts, and cron workers MUST query `nps_daily_navs` strictly scoped by `.in('scheme_code', heldNpsCodes)` and `.gte('nav_date', baselineDate)`. Unconstrained full-table scans across all 53,000+ historical rows across all schemes in India are strictly forbidden.
    - **STRIP REPRESENTATION ON DATABASE WRITES**: All database updates and deletes MUST omit `.select()` when the response body is not strictly required, enforcing empty `204 No Content` headers with 0 response bytes to protect cloud egress limits.

19. **ZERO-UNCACHED READS & CLIENT-SERVER POLLING GUARDRAILS PROTOCOL**:
    - **UNIVERSAL IN-MEMORY READ PATH**: Every API endpoint and data controller (`/api/summary`, `/api/holdings`, `/api/liabilities`, `/api/dividends`, `/api/sips`, `/api/holding/:id/detail`, `/api/daily-pnl`, `/api/reports`) MUST read exclusively from resident in-memory caches (`db.select()`, `liveQuoteCache`). Never issue direct, ad-hoc `supabase.from(...).select('*')` calls from route controllers or detail modals.
    - **CLIENT POLLING INTERVAL MINIMUMS**: Polling loops inside React components (`setInterval` in `App.jsx`, `HoldingDetailModal.jsx`, `CalendarView.jsx`) MUST never be set below 30 seconds. Sub-second and aggressive single-digit polling intervals are strictly prohibited. Modals and pages must refresh dynamically on explicit user mutations (`mutate`, `save`, `delete`) rather than aggressive polling loops.

20. **CLOUD CI/CD RUNNER EGRESS QUARANTINE & DUAL-EXECUTION BAN**:
    - **ZERO UNCONTROLLED CLOUD CRON OVERHEAD**: Cloud CI/CD workflows (`.github/workflows/`) run in ephemeral virtual machines with zero resident cache and zero disk snapshots; any batch script executed in cloud CI/CD downloads 100% of data cold over the public internet.
    - **DUAL-EXECUTION BAN**: Never run duplicate scheduled jobs simultaneously on both local Express daemons and cloud GitHub Actions. When the application is operated via local daemon, cloud CI/CD crons must be paused or disabled to prevent redundant 30+ MB/day bandwidth drains.
    - **EMERGENCY QUOTA QUARANTINE**: When cloud database free-tier allowance falls below 20% (< 1.0 GB remaining), cloud CI/CD scheduled workflows MUST be quarantined (disabled or commented out) in favor of the local zero-egress Express server.

21. **ZERO-EGRESS LOCAL DISK SNAPSHOT PERSISTENCE & COLD-BOOT IMMUNITY**:
    - **DEBOUNCED WRITE-THROUGH SNAPSHOTS**: Node.js RAM cache (`dbCache`) MUST continuously persist state to a local disk snapshot (`data/db_cache_snapshot.json`) with debounced write-through saves on any insert, update, or delete.
    - **ZERO-EGRESS SERVER BOOT**: On server startup, development restart, machine reboot, or crash recovery, `warmCache()` MUST restore table collections from the local disk snapshot first. Re-fetching tables from the cloud on server boot is strictly prohibited unless the local snapshot is absent or older than 24 hours.

22. **MARKET-HOURS GATING & NON-TRADING DAY RUNNER INVARIANCE PROTOCOL**:
    - **DYNAMIC TRADING SESSION GATING**: Live tickers, price engines, NAV pollers, and background calculation loops MUST strictly gate execution against active exchange hours via `isAnyMarketOpen()` and `isTradingDay()`.
    - **OFF-MARKET ZERO-ACTIVITY INVARIANCE**: Outside official trading hours (nights, weekends, and national exchange holidays), all active live price polling MUST automatically pause with zero database queries. Scrapers and background sync routines must never probe cloud tables for non-existent weekend price changes.

23. **BACKUP PROJECTION SCOPING & UNBOUNDED TABLE SCAN BAN**:
    - **SCOPED BACKUP PROJECTIONS**: Backup routines (`scripts/backup_manager.mjs`) MUST NEVER perform unbounded full-table scans across broad national aggregators (such as `nps_daily_navs` containing 53,000+ unheld schemes). Public market datasets in backups must strictly be scoped to user-held portfolio assets (`heldNpsCodes`) or active scheme subsets.
    - **MANDATORY LOSSLESS GZIP COMPRESSION**: All cloud backups MUST be compressed losslessly with gzip (`.json.gz`) before cloud transmission, guaranteeing >90% reduction in storage and bandwidth.

24. **AUTONOMOUS ARCHITECTURAL INTEGRITY & CONTINUOUS RULE GOVERNANCE PROTOCOL**:
    - **MANDATORY PROACTIVE RULE CODIFICATION**: Whenever an agent identifies an architectural bug, design flaw, resource leak, or divergence from real-world fintech standards, the agent MUST NOT merely apply a superficial local patch. The agent is explicitly authorized and mandated to autonomously formulate, codify, and append a permanent, binding numbered rule in `.agents/AGENTS.md` and log the architectural evolution in `LADDER.md`.
    - **PERMANENT GUARDRAIL IMMUNITY**: Rules once codified in `AGENTS.md` represent non-negotiable workspace law and cannot be bypassed, watered down, or reverted by subsequent agents or automated refactors.

25. **MANDATORY ZERO-STATIC-SNAPSHOT MODAL REACTIVITY & 6-TIER PROPAGATION PROTOCOL**:
    - **ZERO STATIC DATA OBJECT STATE IN MODALS/POPUPS**: Modals, popups, side drawers, and detail dialogs MUST NEVER store raw data objects (e.g. `holding`, `log`, `scheme`) directly in component state (`const [modalLog, setModalLog] = useState(null)` is strictly prohibited).
    - **MANDATORY IDENTIFIER KEY & DYNAMIC DERIVATION**: All modals MUST store strictly an identifier key (`const [selectedModalKey, setSelectedModalKey] = useState(null)`) and dynamically derive the active record via `useMemo` from the parent polling collection (`const modalLog = useMemo(() => displayLogs.find(...), [displayLogs, selectedModalKey])`), guaranteeing that background polling updates immediately update on-screen modal metrics reactively without requiring closing and reopening.
    - **MANDATORY 6-TIER PROPAGATION AUDIT BEFORE HANDOFF**: Any modification to quotes, transactions, corporate actions, balance adjustments, or calculations MUST autonomously verify full 6-tier propagation across Database -> Calculation Engine -> API Controllers -> Global Client Polling -> Primary Views -> Open Modal Popups with 100% mathematical parity and zero human intervention.

26. **MANDATORY AUTOMATED SERVER RESTART & STALE SESSION PURGE PROTOCOL**:
    - **AUTOMATIC STALE PROCESS PURGE & CLEAN REBOOT**: Whenever any code changes, refactors, or feature updates are applied to the codebase (frontend or backend), the agent MUST NOT leave old or frozen dev server processes running. The agent MUST proactively terminate stale Node.js sessions (`Get-Process -Name node | Stop-Process -Force`) and cleanly launch `npm start` as a daemon.
    - **MANDATORY DUAL-PORT LIVE VERIFICATION (3000 & 5000)**: Before completing any task, the agent MUST autonomously verify that both the Vite frontend server on port 3000 and the Express backend server on port 5000 are actively listening and successfully serving fresh code (e.g. testing `GET http://localhost:3000/` and `GET http://localhost:5000/api/summary`), eliminating "Failed to fetch dynamically imported module", white screens, or frozen dev sessions without requiring manual user restarts.

27. **ABSOLUTE NON-TRADING VALUATION INVARIANCE & MULTI-TIER DRIFT QUARANTINE PROTOCOL**:
    - **UNIVERSAL INVARIANT CARRY-FORWARD**: On non-trading days and outside active market trading hours for an asset, the valuation across ALL endpoints and views (`/api/summary`, `/api/daily-pnl`, Calendar Heatmap, Dashboard Overview, Trend Chart, Category Ledgers, and Holdings Tables) MUST strictly carry forward the finalized closing valuations of the last completed trading session.
    - **ZERO PHANTOM DELTA GUARANTEE**: Net Worth, Total Assets, Total Liabilities, Category Breakdowns (Indian Equity, US Equity, Mutual Funds, NPS, Fixed Income, Debt), Asset Deltas, and Daily P&L MUST remain strictly invariant with ₹0.00 (0.00%) change unless a verified user cash deposit or withdrawal transaction occurred on that date.
    - **ZERO SPREAD INJECTION BAN**: Off-market route handlers must NEVER inject live price ticks, forex fluctuations, or in-memory holding prices into non-trading day valuation snapshots.
    - **PREVENTATIVE MULTI-ASSERTION INTEGRITY TEST**: Automated pre-handoff verification (`verify_financial_integrity.mjs`) MUST strictly assert not only `Day P&L === 0` and `Day P&L % === 0`, but also that `Net Worth === previousSessionNetWorth`, `Total Assets === previousSessionTotalAssets`, and `Asset Delta === 0` across both Summary and Calendar endpoints, mathematically barring phantom holiday gains or losses from ever reaching the UI.

28. **DYNAMIC MULTI-ASSET TRADING CALENDAR & NON-HARDCODED SESSION PROTOCOL**:
    - **NO RIGID BINARY WEEKEND OR FIXED HOLIDAY ASSUMPTIONS**: Trading vs. non-trading day status MUST NEVER be hard-bound to blunt day-of-week checks (e.g. `dow === 6 || dow === 0`) or static holiday lists.
    - **SPECIAL TRADING SESSIONS NATIVE SUPPORT**: The calendar engine (`marketCalendar.js`) MUST natively support special trading sessions:
      1. Special Saturday live trading sessions (e.g. Disaster Recovery site failovers, Budget Day sessions) which ARE active trading days for Indian equities.
      2. Diwali Muhurat Trading on festival holidays (evening festive trading window, e.g. 18:15 to 19:15 IST) which IS an active trading session with live price ticks.
      3. Dynamic extensible registry (`SPECIAL_TRADING_SESSIONS`, `registerSpecialTradingSession`, `SPECIAL_NON_TRADING_DAYS`, `registerSpecialHoliday`).
    - **MULTI-ASSET INDEPENDENT VALUATION**: Each asset class MUST evaluate independently based on its underlying exchange and market:
      - Indian Equities (`in_stocks`): NSE/BSE calendar (including Muhurat & Saturday DR sessions).
      - US Equities (`us_stocks`): NYSE/NASDAQ calendar (trades independently on Indian holidays like Gandhi Jayanti, Diwali, Holi).
      - Mutual Funds (`mutual_funds`) & NPS (`nps`): AMFI and Protean CRA NAV declaration schedules.
      - Cash (`bank`), `epf`, and Liabilities (`debt`): Continuous transaction-driven ledgers.
    - **GRANULAR ASSET-LEVEL INVARIANCE**: An asset that is non-trading or pre-market carries forward its verified last-known closing valuation with zero artificial drift. An asset that is actively trading updates dynamically with live market quotes. Total portfolio metrics reflect the exact mathematical sum of all active and invariant assets.

## Mandatory Git Push & Release Workflow Rules

When asked to commit, release, or push code to Git:

1. **Security & Secrets Audit**:
   - Verify that no passwords, API keys, JWT tokens, secrets, or `.env` files are committed or published.
   - Confirm `.gitignore` properly excludes `.env`, `.env.local`, `node_modules/`, and build artifacts.

2. **Documentation & Changelog Sync**:
   - Update `README.md` and `CHANGELOG.md` with all latest features, architecture changes, and bug fixes before committing.

3. **No Emoticons / Emojis**:
   - Ensure clean professional text only. **Do NOT use any emoticons or emojis** in commit messages, `README.md`, `CHANGELOG.md`, `LADDER.md`, or PR descriptions.

4. **Branch & Merge Workflow**:
   - Always create a feature branch (e.g., `feature/supabase-integration` or `release/v1.1.0`).
   - Commit changes to the feature branch.
   - Switch to `main` branch, merge the feature branch into `main`, and then push `main` to remote `origin`.
   - **Do NOT delete the feature or release branch after merging**. Keep all feature/release branches intact in Git history.

5. **Short & Precise Commit Messages**:
   - Keep commit messages **short but precise** (e.g. `feat: dashboard charts precision and interaction upgrade`). Avoid overly long or verbose commit titles.

6. **Build & Verify Before Finalizing Changes**:
   - Before completing any task or pushing code, you **MUST** ensure the current code doesn't break by verifying it. Run `npm run build` or the corresponding test/build commands to catch syntax errors or unresolved variables (e.g. `ReferenceError` during mapping). Never leave a file with untested breaking changes.

7. **Dual-Port Dev & Backend Daemon Health Check**:
   - Before handing over any task, you **MUST** verify that both the Vite dev server (port 3000) and the Express backend server (port 5000) are active and healthy. If either is down, restart the dev environment cleanly via `npm start`.

---

## Data Integrity, Cache Safety & Persistence Guardrails

29. **MANDATORY DUAL-WRITE VERIFICATION & WAL PERSISTENCE PROTOCOL**:
   - Every `db.insert()`, `db.update()`, and `db.delete()` call in `server/db.js` MUST record the operation in `data/pending_writes.json` (Write-Ahead Log / WAL) BEFORE attempting the Supabase remote write. This guarantees that no user data entry is ever silently lost due to transient network failures or Supabase RLS errors.
   - The WAL flusher background service (`server/services/walFlusherService.js`) MUST run at server startup and retry all WAL entries on a 30-second interval. Entries are removed from the WAL ONLY after Supabase confirms the write.
   - Supabase write failures MUST NEVER be silently caught and discarded with only a `console.warn`. They MUST result in WAL recording AND surface a non-blocking amber warning to the UI via the `/api/sync-status` endpoint.
   - Agents MUST NEVER modify `db.insert()`, `db.update()`, or `db.delete()` without preserving the WAL recording code path. Any agent removing or bypassing the WAL without explicit user consent is in direct violation of this rule.

30. **MANDATORY DUAL-SNAPSHOT CACHE PROTECTION & ATOMIC WRITE PROTOCOL**:
   - `saveCacheSnapshotToDisk()` MUST ALWAYS perform an atomic two-phase write: (1) write to `data/db_cache_snapshot.tmp.json`, (2) `fs.renameSync()` to `data/db_cache_snapshot.json`, (3) copy to `data/db_cache_snapshot.bak.json`. Every snapshot MUST include a `"checksum"` (SHA-256 of the `tables` payload) verified on every read before the file is trusted.
   - If both `db_cache_snapshot.json` and `db_cache_snapshot.bak.json` fail checksum validation, the system MUST fall back to the Supabase cold-fetch path and log a critical error. It MUST NEVER silently serve corrupted or empty data.
   - `data/db_cache_snapshot.json`, `data/db_cache_snapshot.bak.json`, and `data/pending_writes.json` are SACRED FILES. No agent script, ingestion script, cleanup routine, or refactor may delete, truncate, or overwrite these files outside of `server/db.js` internal methods. Any agent that does so is in direct violation of this rule.
   - `vite.config.js` `server.watch.ignored` must permanently exclude all `data/**` files. Any agent modifying `vite.config.js` MUST preserve these exclusions.

31. **MANDATORY LIVE-CACHE-FIRST BACKUP SOURCE OF TRUTH PROTOCOL**:
   - The backup system MUST NEVER read directly from Supabase to produce a backup. Backups MUST read from the server's live in-memory `dbCache` via the internal `GET /api/internal/full-snapshot` endpoint, which is the canonical source of truth including all uncommitted WAL entries.
   - Before any backup executes, the WAL flusher MUST be invoked to completion (with a 30-second per-table timeout). If WAL entries remain after the flush attempt, the backup MUST still include them from local cache and MUST mark the backup filename and metadata as `PARTIAL` to signal incomplete cloud sync.
   - Every backup JSON MUST include an `"integrity"` section with per-table row counts from both cache and Supabase, and a `"synced": true/false` flag per table.
   - The UI backup trigger MUST call `/api/sync-status` first and display a divergence warning confirmation dialog before proceeding if any sync gaps are detected.

32. **MANDATORY SUPABASE RESTORE SERVICE-ROLE KEY & RLS BYPASS PROTOCOL**:
   - The restore operation (`scripts/restore_backup.mjs` and `POST /api/cloud-backups/restore`) MUST use the **Supabase Service Role key** (`SUPABASE_SERVICE_ROLE_KEY` from `.env`), never the anonymous `anon` key. The anon key is subject to Row-Level Security `WITH CHECK` policies that will reject bulk inserts on protected tables such as `categories`.
   - The restore route MUST perform a pre-restore safety backup BEFORE wiping any table. If the safety backup fails, the restore MUST abort.
   - The `users` table MUST NEVER be wiped and restored via the backup/restore system. User credentials are managed exclusively via `data/users.json` and the local auth system.
   - After a restore completes, the system MUST: (1) rebuild the in-memory cache from the freshly restored Supabase data, (2) overwrite `data/db_cache_snapshot.json` with the fresh data, (3) clear `data/pending_writes.json`.
   - Agents modifying the restore path MUST preserve service-role client usage and MUST NOT downgrade to the anon key.

33. **MANDATORY FINANCIAL DATA ANTI-HALLUCINATION, LIVE QUOTE RECONCILIATION & CORPORATE ACTION CONTINUITY PROTOCOL**:
   - **ZERO UNVALIDATED UPSTREAM FEED INGESTION**: Upstream pricing feeds (e.g. Yahoo Finance, third-party aggregators) are inherently susceptible to unadjusted corporate actions, bad ticks, ticker mapping anomalies, and synthetic distortions. The system MUST NEVER blindly consume raw historical price series without automated validation (`dataIntegrityValidator.js`).
   - **LIVE QUOTE PARITY & BAD-TICK SELF-HEALING**: Every active holding's latest historical close in `history` MUST be cross-verified against `holding.current_price` (the authoritative live NSE/BSE MAX quote). Any divergence $>5\%$ must automatically be flagged, reconciled to the verified holding quote, and audited in the data integrity report (`dataIntegrity.reconciliationsApplied`), preventing bad ticks from falsifying 30-week moving averages or resetting breakdown weeks (e.g. MSUMI bad tick 40.22 vs verified 33.63).
   - **CORPORATE ACTION CONTINUITY & EX-DEMERGER NORMALIZATION**: Single-day price step drops $>20\%$ in Indian cash equities must strictly be cross-verified against confirmed corporate actions (splits, bonuses, demergers in `transactions` or `KNOWN_CORPORATE_ACTIONS`). For confirmed actions (such as the April 2026 Vedanta demerger factor 0.3508 or bonus issues), pre-action historical prices MUST strictly be scaled to the post-action capital base before computing technical indicators (30-week SMA, Weinstein stage, ATR trailing stops). Exit recommendations (e.g. Trim or Full Exit) MUST NEVER be generated from raw, unadjusted spin-off drops.
   - **IN-MEMORY CACHE MTIME HOT-RELOAD & STALENESS BAN**: `historicalPriceStore.js` MUST track file modification timestamps (`mtimeMs`). Whenever `data/historical_prices.json` is modified on disk, the in-memory cache MUST automatically detect and reload the fresh dataset on the very next read. Serving stale in-memory arrays after disk changes is strictly prohibited.
   - **MANDATORY PRE-HANDOFF ACCURACY TEST**: Before completing any task affecting equity analysis, quotes, or transactions, agents MUST execute `node scripts/verify_stock_data_accuracy.mjs` and obtain a 100% PASS with 0 unverified anomalies and 100% data health score.

34. **MANDATORY COMPLETE ASSET & COMPANY NAME VISIBILITY & ZERO UNHANDLED TRUNCATION PROTOCOL**:
   - **ZERO BLUNT CLIPPING WITHOUT HOVER VISIBILITY**: Company names, stock tickers, fund titles, and financial instrument descriptions must NEVER be bluntly truncated or clipped with ellipsis (`...`) without accessible full-text hover visibility.
   - **MANDATORY NATIVE HOVER TOOLTIPS (`title={fullName}`)**: Wherever spatial constraints in dense fintech tables, cards, side drawers, or mobile viewports require CSS truncation (`truncate`, `overflow-hidden`, `text-ellipsis`) to preserve layout alignment, the element MUST ALWAYS provide native `title={fullName}` (or `title={item.name || item.symbol}`) so that hovering immediately reveals the complete unclipped name.
   - **ELIMINATION OF ARTIFICIAL RESTRICTIVE FIXED WIDTHS**: Never impose overly narrow, arbitrary fixed widths (such as `max-w-[120px]` or `max-w-[130px]`) where horizontal space permits. Use flexible fluid containers (`min-w-0 flex-1 max-w-[240px]`) allowing full company titles to display cleanly without premature truncation.

35. **MANDATORY CRITICAL CHALLENGE & ANTI-YES-MAN PROTOCOL**:
   - **ZERO PASSIVE ACQUIESCENCE**: The agent is explicitly forbidden from acting as a passive "yes man" who reflexively nods, flatters, or rubber-stamps user assumptions, requests, or questions without rigorous critical evaluation.
   - **MANDATORY CONSTRUCTIVE CHALLENGE**: Whenever the user's suggestion, question, or design premise differs from verified empirical data, sound financial mathematics, established risk-management tenets, or architectural logic, the agent MUST respectfully challenge the user, lay out counter-perspectives, and explain downstream risks.
   - **PRACTICAL, LOGICAL & CORRECT DECISIONS**: The overarching objective is never argumentative friction, but ensuring that the final architectural, algorithmic, and financial decision is practical, robust, logical, and demonstrably right for long-term portfolio success.

36. **MANDATORY EMPIRICAL SUBSTANTIATION & DATA-DRIVEN VALIDATION PROTOCOL**:
   - **ZERO UNFOUNDED SPECULATION**: All decisions, rule adjustments, algorithm modifications, parameter tunings, and code refactors MUST be strictly data-driven and empirically proven wherever applicable and necessary.
   - **SUBSTANTIAL EVIDENCE MANDATE**: Before altering trading rules, indicator formulas, entry/exit criteria, or calculation engines, the agent MUST gather and analyze substantial evidence (e.g. multi-year historical backtests, trade counts, win-loss ratios, drawdown profiles, transaction ledger replays, or mathematical proofs).
   - **TRANSPARENT EVIDENCE AUDITING**: Any proposed modification or technical advice presented to the user must cite concrete empirical metrics and data points rather than subjective impressions or unverified heuristics.

37. **MANDATORY MUTUAL FUND SIP EXACT TRADE-DATE NAV PARITY & CONTINUOUS SELF-HEALING PROTOCOL**:
   - **ZERO STALE OR PRIOR-DATE NAV EXECUTION (SEBI REGULATION CONGRUENCE)**: Under SEBI mutual fund guidelines, all purchase transactions (SIP or lumpsum) initiated before cut-off time on trading day $T$ must strictly be allocated units at day $T$'s official closing NAV. The system MUST NEVER execute, record, or allocate units using day $T-1$ or older NAVs.
   - **IRONCLAD TRADE-DATE EQUALITY GATING**: In `sipEngine.js` and all recurring investment engines, no transaction execution may occur unless the fetched quote's date (`quote.date`) strictly and exactly matches the scheduled transaction date (`quoteDateISO === scheduledDate`). If the NAV for `scheduledDate` has not yet been declared by AMFI or the AMC, the engine MUST halt execution, defer the schedule, and retry in subsequent polling sweeps. Under no circumstances may the engine fall back to `record.date <= scheduledDate` or prior-day quotes when processing trade date $T$.
   - **AMFI BATCH PRIORITY FOR HISTORICAL TARGET DATES**: In `priceEngine.js`, `fetchMutualFundNav(schemeCode, targetDate)` MUST prioritize AMFI's official daily batch feed (`fetchAmfiNavBatch()`) even when `targetDate` is specified. If the AMFI batch date matches `targetDate`, that official NAV must be used immediately rather than falling back to secondary aggregators (`mfapi.in`) which frequently suffer from 6-to-18-hour publication lags.
   - **CONTINUOUS BACKGROUND SELF-HEALING**: `selfHealingService.js` MUST include `healRecentSipTransactions()`, which runs on server startup and every recurring self-healing cycle (every 6 hours). It scans all mutual fund SIP transactions from the past 14 days, verifies their price and unit allotment against official AMFI/mfapi closing NAVs for their exact trade date, and automatically corrects any price/quantity discrepancies, recalculates holding states (`recalculateHoldingState`), updates local memory cache, and synchronizes EOD logs.
   - **MANDATORY PRE-HANDOFF INTEGRITY ASSERTION (TEST 4)**: `scripts/verify_financial_integrity.mjs` MUST permanently include an assertion (Test 4) that audits all mutual fund SIP transactions over the past 30 days against official published NAVs for their exact trade dates, enforcing 100% parity before any handoff or deployment.

38. **MANDATORY TRANSACTION-LEDGER ROOT SOURCE OF TRUTH & FRACTIONAL DUST ZERO-TOLERANCE PROTOCOL**:
   - **ZERO SURFACE-LEVEL HOLDING-ONLY PATCHING**: In financial accounting, `holdings` is strictly a derived read model re-simulated from the raw ledger (`transactions` table). Never patch `holdings.quantity = 0` in isolation without aligning the underlying buy and sell quantities in the `transactions` table. Any surface-level holding edit will be invalidated and overwritten on the next transaction write, ledger replay, or database restore by Postgres triggers (`trg_update_holding_on_tx`).
   - **EXACT EXIT TRANSACTION QUANTITY ALIGNMENT**: When a holding is liquidated or fully sold, the total liquidated quantity in `transactions` must strictly equal total bought quantity ($\\sum \\text{Buys} - \\sum \\text{Sells} \\equiv 0.0000$).
   - **AUTOMATED EPSILON CLAMP & SELL QUANTITY ALIGNMENT**: In `server/services/recalculator.js`, if remaining quantity is below fractional dust threshold ($|\\text{runningQty}| < 0.005$), the engine MUST clamp `runningQty = 0`, set `status = 'REDEEMED'`, and strictly align `totalSellQty = totalBuyQty`, guaranteeing that `buy_qty === sell_qty` across all database records and cache views.
   - **CONTINUOUS DUST SELF-HEALING**: `server/services/selfHealingService.js` MUST include `healDustFractionalHoldings()`, running on startup and every 6-hour cycle. It automatically scans all active holdings for fractional rounding dust ($0 < \\text{quantity} < 0.005$), reconciles the final exit transaction to eliminate remaining dust, recalculates holding state to 0 and `REDEEMED`, and dual-writes to Supabase and cache.
   - **POST-RESTORE DUST SANITIZATION**: `scripts/restore_backup.mjs` MUST execute an automated post-restore sanitization pass on `holdings` to clamp any lingering fractional dust ($< 0.005$) to 0 and `REDEEMED`, preventing legacy or trigger-derived partial quantities from corrupting restored state.
   - **MANDATORY PRE-HANDOFF INTEGRITY ASSERTION (TEST 6)**: `scripts/verify_financial_integrity.mjs` MUST permanently include an assertion (Test 6) verifying that zero active holdings have un-liquidated fractional dust quantities $< 0.005$.

39. **MANDATORY ACTIVE-CYCLE FIFO LOT ENTRY ANCHORING & ZERO-GHOST-PEAK PROTOCOL**:
   - **ZERO GHOST PEAK INHERITANCE ACROSS RE-ENTERED HOLDINGS**: When a user re-enters a stock that was previously owned and fully liquidated ($Q = 0$) in prior years/cycles, technical trailing stop indicators (Chandelier exit, Trailing Safety Floor, peak price tracking) MUST strictly anchor to the **earliest active unliquidated FIFO open lot** (`calculateOpenLots(holding, transactions)[0]?.date`).
   - **PROHIBITION ON UNBOUNDED `buyTxs[0]` LOOKUPS**: The system MUST NEVER use naive `buyTxs[0]?.date` for entry anchoring. Using the first historical buy from a closed cycle erroneously looks back into pre-entry historical price ranges, captures artificial peaks from years prior to position inception, and triggers premature false-alarm stops.
   - **TENURE INVARIANCE GUARANTEE**: For all active positions, trailing stop calculations must evaluate only price action occurring on or after the entry date of the current active holding tenure ($\max(\text{entryPrice}, \text{highest close since active entry})$), guaranteeing that Stage 2 compounders with healthy consolidations are never prematurely flagged for exit.

40. **MANDATORY TARGETED SCOPE ISOLATION, NON-REGRESSION MANDATE & CACHE-ENTITY DECOUPLING PROTOCOL**:
   - **ZERO COLLATERAL FUNCTIONALITY CORRUPTION (PRESERVE WHAT WORKS)**: Before implementing any bug fix, edge-case handling, or feature enhancement, the agent MUST comprehensively inspect and understand the existing operational flow and business logic of the target subsystem. Fixes MUST strictly target the exact isolated root cause without altering, diluting, or corrupting functionality that was already operating correctly. Sweeping global modifications, lazy catch-all branches, or indiscriminate heuristics that inadvertently destabilize healthy records (such as erroneously flagging veteran compounder holdings as IPOs) are strictly prohibited.
   - **DECOUPLING LOCAL CACHE TRUNCATION FROM DOMAIN CLASSIFICATIONS**: Technical indicator engines and domain classifiers MUST NEVER conflate a truncated or incomplete local cache (e.g., fewer weekly price bars in a JSON store) with intrinsic real-world asset attributes (e.g., classifying a 15-year-old listed company like TDPOWERSYS or REDINGTON as an IPO simply because local cache was truncated). If local history is shorter than required, the system MUST backfill multi-year history upstream or flag the record as INSUFFICIENT_HISTORY with isIpo: false. A stock may strictly and exclusively be classified as an IPO / new listing if its verified listing date or first exchange trading date is within 40 weeks (< 280 calendar days) of the current date.
   - **MANDATORY PRE-HANDOFF CROSS-ENTITY REGRESSION AUDIT**: Before delivering any change affecting equity analysis, sell logic, or indicator calculations, the agent MUST execute regression verifications against pre-existing veteran baseline holdings (such as TDPOWERSYS, REDINGTON, FLUOROCHEM, SANSERA, MODINATUR, MMP) to verify that their authentic stage labels, 30-week SMAs, 4-week slope percentages, and action directives have suffered zero degradation or unintended side-effects.

41. **MANDATORY ZERO-ELLIPSIS & UNTRUNCATED FINANCIAL VISIBILITY PROTOCOL (ZERO "...")**:
   - **STRICT PROHIBITION ON FINANCIAL NUMBER & LABEL TRUNCATION (`...` / `…`)**: Financial numbers, currency values (₹, $), percentages, profit/loss metrics, win/loss tallies, card titles, and ledger labels MUST NEVER be clipped or truncated with an ellipsis (`...`, `…`, or CSS `text-overflow: ellipsis` / `truncate`). If a user cannot read the complete number (e.g. seeing `+₹9,4...` or `NET REALIZED ...`), the interface fails its core fintech purpose.
   - **MAXIMUM 4-COLUMN RESPONSIVE DESKTOP KPI CARDS**: Squeezing metric cards into 6, 7, or 8 tiny columns on desktop viewports is strictly forbidden. Executive KPI strips and hero metric sections MUST utilize a maximum of 4 columns on desktop (`grid-cols-1 sm:grid-cols-2 md:grid-cols-4` or `lg:grid-cols-4`), guaranteeing that every individual card has at least 260px–320px of breathing room to display full figures (e.g. `+₹9,46,270.82`, `₹39,641.50`, `615W / 830L`) and complete card titles with zero horizontal or vertical clipping.
   - **UNRESTRICTED NUMBER VISIBILITY IN DATA TABLES & MODALS**: Data tables, transaction ledgers, performance matrices, and detail popups MUST provide ample column widths, non-wrapping numeric cells (`whitespace-nowrap`), and readable font scales. Never apply lazy `truncate` classes on financial amounts, trade counts, or critical analytical labels.


42. **MANDATORY NATIVE BACKEND WATCH-RELOAD & ZERO-STALE IN-MEMORY SERVER PROTOCOL**:
    - **NATIVE SCOPED SERVER WATCH MODE (`--watch --watch-path=server`)**: The development server script in `package.json` MUST strictly run with scoped native watch mode: `"server": "node --watch --watch-path=server server/index.js"`. This guarantees that whenever any code change is made inside `server/**`, Node.js immediately and automatically hot-restarts the backend process in $< 500$ms, loading fresh ES modules and serving up-to-date API endpoints without requiring manual process termination.
    - **STRICT SCOPE ISOLATION (ZERO RESTART ON CACHE/DATA WRITES)**: The watch path MUST strictly be scoped to `server/` via `--watch-path=server`. It must NEVER watch root (`.`) or `data/` or `logs/`, ensuring background persistence routines (snapshots, price cache writes, log flushes) never trigger spurious server restarts.
    - **MANDATORY AGENT HOT-RELOAD AUDIT**: Whenever an agent modifies backend services or routes, the agent MUST explicitly verify that the backend process running on port 5000 has reloaded the modified code before testing API endpoints or concluding the turn. Never leave a stale in-memory process serving outdated logic.
    - **COLD-BOOT & REBOOT RESILIENCE**: Whether the application is started via `npm run dev`, `npm run dev:all`, after computer reboot, or user session logout, the server command MUST always run under watch mode to ensure permanent zero-stale execution.

43. **MANDATORY NIFTY 500 BROADER MARKET REGIME GATE & BREADTH INVARIANCE PROTOCOL**:
    - **NIFTY 500 AS EXCLUSIVE BROADER MARKET PROXY (`^CRSLDX`)**: All market regime gating, equity deployment filters, and macro market health evaluations MUST strictly utilize **Nifty 500 (`^CRSLDX`)**, representing ~96% of India's total market capitalization across Large, Mid, and Small Caps. Using narrow, concentrated 50-stock oligopolies (such as Nifty 50) as a proxy for a high-growth multi-bagger equity portfolio is strictly prohibited.
    - **50-DAY EMA DYNAMIC REGIME GATING**:
      - `BULL_EXPANSION` ($\text{Nifty 500} \ge \text{EMA}_{50}$): Full standard buy capacity, breakout executions, and pyramid additions are active.
      - `CORRECTION_DEFENSIVE` ($\text{Nifty 500} < \text{EMA}_{50}$): Standard buy entries are paused to preserve cash; 25% pilot test tranches strictly reserved for elite leaders ($MPS \ge 90$).
    - **UP-TO-DATE INDEX CANDLE RESILIENCE**: The regime engine must automatically evaluate up-to-date daily closes from `data/index_history.json` and sync live quotes to ensure zero stale evaluations.

44. **MANDATORY CATEGORICAL MARKET-HOURS GATING, ZERO-PHANTOM DRIFT & CANONICAL LIABILITY RECONCILIATION PROTOCOL**:
    - **INDEPENDENT CATEGORICAL MARKET-HOURS GATING**: In `server/routes/calendar.js` and `server/routes/summary.js`, every asset category MUST be independently gated against its own active market trading schedule and transactions.
      - **Indian Stocks**: If Indian market is closed/inactive (`!isInTrading`, where `isInTrading = (status === 'MARKET_OPEN' || status === 'POST_MARKET' || isIndianMarketOpen()) && isTradingDay`) and no Indian stock transactions occurred today (`!hasInTxToday`), valuation MUST strictly carry forward yesterday's finalized close (`lastTradingLog.indian_stocks`). Using whole-day global flags (`anyMarketTrading = inStocksTradingDay || usStocksTradingDay`) that allow Indian stocks to drift during closed Indian market hours or exchange holidays (e.g. Guru Nanak Jayanti) simply because the US market is open is strictly prohibited.
      - **US Stocks**: If US market is closed/inactive (`!isUsTrading`) and no US stock transactions occurred today (`!hasUsTxToday`), valuation MUST strictly carry forward yesterday's finalized close (`lastTradingLog.us_stocks`).
      - **Mutual Funds & NPS**: Strictly carry forward yesterday's finalized close unless a trade occurred today.
      - **Bank Savings & EPF**: Strictly carry forward yesterday's finalized close unless a ledger transaction occurred today.
    - **LIABILITIES ZERO-TRANSACTION CARRY-FORWARD**: Liabilities (Loans and Credit Cards) are non-exchange traded, ledger-based instruments. If no transaction occurred today for a loan (`!hasLoanTxToday`), `resolvedLoan` MUST strictly equal `lastTradingLog.loan`. If no transaction occurred today for credit cards (`!hasCreditTxToday`), `resolvedCredits` MUST strictly equal `lastTradingLog.credits`. `resolvedDebt` MUST strictly equal `resolvedLoan + resolvedCredits`. Under no circumstances may a liability balance fluctuate or produce a daily delta without a corresponding recorded transaction on that date.
    - **AUTOMATED CONTINUOUS LIABILITY SELF-HEALING**: `server/services/selfHealingService.js` MUST include `healLiabilityBalances()`, running on startup and every background self-healing cycle. It audits every liability record against its child transactions in `transactions`, guarantees that `outstanding_balance` strictly equals the net ledger sum ($\sum \text{Charges/Borrowings} - \sum \text{Payments/Prepayments}$), and auto-corrects any discrepancy.
    - **FLOATING-POINT DELTA GUARD IN CALENDAR VIEW**: In `src/views/CalendarView.jsx`, `changedCategoryKeys` MUST use 2-decimal rounding guard (`Math.abs(Number(val.toFixed(2)) - Number(prevVal.toFixed(2))) > 0.01`) instead of raw float inequality (`(val - prevVal) !== 0`), preventing sub-cent floating-point noise from triggering false category change badges.
    - **NON-NEGATIVE QUANTITY CLAMPING IN EOD REPLAY**: In `scripts/rebuild_portfolio_eod.mjs`, historical holding quantity during chronological replay MUST be strictly clamped to non-negative values (`Math.max(0, holdingQty[h.id] || 0)`), guaranteeing that oversold positions can never generate negative valuations or distort EOD historical totals.

45. **MANDATORY OWNED-VS-UNOWNED EXTENSION PARITY, BLENDED-COST PYRAMID SAFETY & PORTFOLIO SECTOR CAP PROTOCOL**:
    - **UNIFIED EXTENSION & +15% CUSHION GATE (`evaluateExtensionState`)**: Extension classification (`> +35%` above 30w-SMA, `> +16%` above 50-EMA, or `P/E > 80` with `> +25%` above 30w-SMA) MUST evaluate identically across BOTH unowned entries and owned pyramid additions (`actionPlanService.js`). Owned holdings MUST NEVER bypass extension checks via loose single-metric `> 18%` 50-EMA thresholds.
    - **NO PYRAMIDING INTO UNPROVEN EXTENDED RUNNERS**: Owned holdings classified as `EXTENDED_RUNNER` with `< +15%` current profit cushion MUST strictly `STAND ASIDE (AWAIT PULLBACK)` (`alloc = 0`), preventing lump-sum additions from resetting blended cost near CMP into an unproven `-10%` stop trap. Owned `EXTENDED_RUNNER` winners with `>= +15%` cushion (and `<= +18%` above 50-EMA) MUST stage additions at `50%` (`Tranche 1`), matching unowned `EXTENDED_RUNNER` rules.
    - **BLENDED-COST STOP-LOSS SAFETY**: Every owned pyramid addition MUST recompute the projected post-add blended cost `(heldQty * avgPrice + addShares * cmp) / (heldQty + addShares)`. Whenever projected blended gain drops `< +15%`, the Action Plan stop-loss MUST be raised to at least `blendedCost * 0.90` (never leaving a stale `-20%` risk gap anchored to the small initial lot).
    - **PORTFOLIO-WIDE 25% SECTOR CONCENTRATION CEILING**: Action Plan capital deployment MUST track existing Indian equity sector exposure (`existingSectorValueMap`) alongside same-day spend and block/queue new allocations that push any single sector above `25%` of total Indian equity valuation.
    - **ACTION PLAN SNAPSHOT `ruleVersion` ENFORCEMENT**: Every persisted `stock_intelligence_action_plan.json(.gz)` snapshot MUST carry `ACTION_PLAN_RULE_VERSION` and MUST be rejected on boot/request whenever `diskPlan.ruleVersion !== ACTION_PLAN_RULE_VERSION`.
    - **ADAPTIVE DRY-POWDER RESERVE (`85%` PRIME STRIKE / `50%` EXTENDED STAGGERED)**: `marketOpportunityEngine.js` and `actionPlanService.js` MUST NEVER lock into `100%` deployment across the whole purchasing power pool. `OPPORTUNITY_STRIKE` (`85%` deployed / `15%` tactical reserve) triggers strictly when `>= 2` actionable non-extended `PRIME_SETUP` leaders (`MPS >= 85`, excluding sector-capped/`EXTENDED_RUNNER`/`STAND ASIDE` stocks) exist OR `MOI >= 65` with `>= 40%` `50-EMA` pullback support; otherwise `STAGGERED_ACCUMULATION` (`50%` deployed / `50%` dry-powder reserve) applies to both `dailyDeploymentCap` and the first buy (`Math.min(remainingCapital, remainingDailyCap)`).
    - **MULTI-BUY 55% DAILY ORDER CAP & ZERO `45%` STARVATION CLIFF (`C_FullSize_Share55`)**: Whenever `>= 2` sector-eligible actionable buy candidates qualify and `effectiveDeploymentCap >= ₹2,00,000`, `actionPlanService.js` MUST cap any single buy order to `<= 55%` of `effectiveDeploymentCap` and evaluate partial fills against a clean `₹50,000` institutional minimum floor (NEVER a `45%` target cliff that skips higher-ranked #2 leaders and allows lower-ranked `EXTENDED_RUNNER`s into Slot #2).

46. **MANDATORY SCREENER `'Sales growth %'` DISAMBIGUATION, EXHAUSTED LOW-EARNINGS GUARD, FRESH STAGE-2 RUNWAY PRIORITY & UNIVERSE PRICE FRESHNESS PROTOCOL**:
    - **EXACT SCREENER ROW KEY PARSING (`resolveScreenerRowKey`) & LEGACY SERIES RECONSTRUCTION (`resolveNormalizedAnnualSales`)**: Screener table parsers (`screenerFundamentalsProvider.js`) MUST match `/^(Sales|Revenue)(\s*\+)?$/i` rather than prefix matching, preventing `'Sales growth %'` from overwriting multi-year rupee `Sales` figures. `fundamentalScorer.js` MUST reconstruct corrupted legacy YoY % arrays (detected via negative values or `|lastAnnualSales| < TTM Quarterly Sales * 0.25`) into an indexed baseline sequence before evaluating sales CAGR or 3Y doubling.
    - **EXHAUSTED LOW-EARNINGS SPIKE GUARD (`evaluateFreshStage2SweetSpot`)**: Extended or already-surged unowned candidates (`evaluateExtensionState().isExtended === true || rsScore >= 60%`) lacking fundamental backing (`fundamentalScore < 65` AND YoY PAT growth `< 15%` or missing) MUST be downgraded out of `STRONG_BUY`/`BUY` to `WATCH` (`FILATEX` class), and `STRONG_BUY` requires non-contracting YoY PAT (`>= 12%` when reported, unless `fundScore >= 75` or `BLOWOUT_BEAT`), enforced consistently across both `buyAnalysisService.js` and `actionPlanService.js`.
    - **FRESH STAGE-2 SWEET SPOT PRIORITY (`FRESH_IGNITION` / `opportunityScore`)**: Pure sub-30w-SMA bottom-fishing remains `AVOID`; early non-extended Stage-2 compounders (`!isExtended`, `ext50e <= 14%`, `15 <= rsScore <= 85`, `yoyPatGrowthPct >= 20%` or `fundScore >= 70`) receive priority boosting (`opportunityScore +8` in Buy Analysis, `priorityRank +180` in Action Plan) above parabolic `> 45%` 30w-SMA runs (`-5` / `-120`), matching our 4-regime empirical backtest (`98.1%` vs `74.4%` mean ROI).
    - **BUY UNIVERSE CANDIDATE PRICE FRESHNESS (`--universe` / `--universe-only`)**: `scripts/sync_daily_prices.mjs` MUST support syncing all stale `>= ₹1,000 Cr` Buy Universe equity candidates to `getLastTradingDay(getTodayIST(), 'NSE')` (excluding Sat/Sun dates) in parallel batches so candidate rankings never rely on multi-week stale closes.

47. **MANDATORY HALF-ADJUSTED CORPORATE-ACTION GUARD, NSE/BSE MAX CROSS-ENGINE PARITY, SYNCHRONOUS 8-CATEGORY EOD CASCADE, HONEST FX FRESHNESS & BACKEND-SYNCED HOLIDAY BADGES (`v8.5.14`)**:
    - **UPSTREAM HALF-ADJUSTED CORPORATE-ACTION GUARD & BACKWARD CHART ANCHORING**: Every historical candle ingestion path (`historicalPriceStore.js`, `selfHealingService.js`, `eodSync.js`) MUST request `events=splits` and filter incoming series through `detectHalfAdjustedDates()` so premature or partial upstream back-adjustments (e.g., Yahoo dividing Dec 15–23 closes of `SBCL` by 3 ahead of a 2:1 bonus ex-date `2026-12-24` while leaving Dec 14 and earlier unadjusted) NEVER overwrite clean pre-ex-date closes. In `holdings.js`, `tradeScaleCheckpoints` must anchor backward up to 21 days when a prior bar matches the trade scale and the ratio matches `1 / bestRatio`.
    - **UNIFIED `NSE/BSE MAX` CLOSING-PRICE PARITY ACROSS ALL 3 ENGINES**: `priceEngine.js` (`refreshHoldingsPrices`), `selfHealingService.js` (`healRecentHistoricalPrices`), and `eodSync.js` (`rebuildRecentEodFromDate`) MUST all apply the exact same `NSE/BSE MAX` rule (with 15% divergence guard) when resolving Indian equity daily closes so Summary, Holdings, and Calendar never diverge on weekends or holidays.
    - **SYNCHRONOUS 8-CATEGORY PAST-DATE EOD CASCADE & STALE-EOD HOLIDAY GUARD**: Mutations for past dates (`<= 45` days) in `holdings.js` and `transactions.js` MUST `await syncEodAfterPastDateTx(txDate)` (delegating to `rebuildRecentEodFromDate()` covering all 8 categories with `id`-deduplicated transactions and Supabase `pnl_history` upsert). On non-trading days, `summary.js` and `calendar.js` MUST compare `yesterdayLog` against live canonical holdings/ledger balances whenever backdated transactions were entered today so a stale pre-mutation EOD snapshot NEVER masks live post-trade balances.
    - **HONEST FX TIMESTAMPS, 4-DECIMAL PRECISION & AUTOMATIC FX HEALING**: `fetchFxRate()` MUST NEVER stamp `new Date().toISOString()` onto a stale persisted disk rate and must fetch live FX whenever `lastFxTradingDay` is missing from `historical_fx_rates.json`. `fxRateStore.js` persists atomic 4-decimal FX closes with `mtimeMs` auto-reload. `LOGIN` sync, manual Sync (`POST /api/refresh-prices`), and `GET /api/fx-history` MUST automatically backfill missing FX closes via `healMissingHistoricalFxRates()`.
    - **OLDEST-ACTIVE-HOLDING CLOUD DELTA WATERMARK & BACKEND-SYNCED QUOTE BADGES**: `reconcileRecentCloudDelta()` MUST query Supabase `holdings` starting from the **oldest active holding** `updated_at` whenever any active holding lags `lastCompletedDay` (never allowing one freshly edited holding to mask stale quotes across the rest), and trigger `rebuildRecentEodFromDate()` whenever backdated cloud transactions are pulled. Frontend quote-freshness badges (`dateFormatter.js`, `IndianStocksView`, `UsStocksView`, `MutualFundsView`, `NpsView`, `HoldingDetailHeader`) MUST evaluate against backend-provided `summary.marketStatus.<cat>.lastTradingDay` / `detail.quote.lastTradingDay`.

48. **MANDATORY OPTION A (`OptA2`) CATASTROPHE-GTT VS WEEKLY-CLOSE SEPARATION, ZERO-OSCILLATION WINNER FLOOR & ALIAS-NORMALIZED GTT PRUNING (`v8.5.15`)**:
    - **SEPARATE BROKER INTRADAY CATASTROPHE GTT FROM FRIDAY-CLOSE EXIT ALERTS**: Never place tight intraday broker GTTs directly on close-based rules (`30w-SMA` or `-10%` weekly stop). Unproven holdings (`< +15%`) use `-15%` intraday catastrophe GTT (`INITIAL_15PCT`) with `-10%` Friday close exit alert; proven winners (`>= +15%`) exit on 2 consecutive Friday closes below `30w-SMA` with a broker catastrophe GTT at `max(avg * 0.85, 30w-SMA * 0.93)` (`SMA30_TREND_EXIT`). Mid-week dips below the weekly alert while above catastrophe GTT MUST surface `WATCH_WEEKLY_CLOSE`, never `STOP_BREACHED_SELL_NOW`.
    - **ZERO `cmp * 0.85` OSCILLATION & ZERO `30%` P&L CLIFF**: `resolveWinnerStopTarget()` MUST remain strictly independent of daily `cmp` fluctuations and abrupt PnL-tier cliffs so target GTTs never whip up/down by double-digit percentages on minor pullbacks.
    - **NEVER RATCHET LEGACY NON-CANONICAL GTT TIERS UPWARD**: `resolveCanonicalGttOrder()` may ratchet upward ONLY when `activeGtt.tier` matches the current canonical tier (`CANONICAL_GTT_TIERS = {'INITIAL_15PCT', 'SMA30_TREND_EXIT'}`). Legacy tiers (`INITIAL_8PCT`, `INITIAL_10PCT`, `BREAKEVEN_LOCK`, `TRANCHE2_CORE_RUNNER`, `TRAILING_EMA`, `MULTIBAGGER_RIDER`) MUST be flagged `ACTION_REQUIRED_AMEND` (`RESET LEGACY`) up or down whenever difference exceeds `max(₹0.50, 0.5%)`.
    - **ALIAS-NORMALIZED ACTIVE GTT KEYS & SAFE CLONED CONFIG ACCESS**: All `activeStopLosses` reads, writes, deletes, and prunes MUST normalize tickers via `resolveCanonicalBaseSymbol()` (e.g. `SHUKRAPHAR -> SHUKRAMED`). `getIntelligenceConfig()` MUST return a cloned `activeStopLosses` object so callers cannot mutate `inMemoryConfigDoc` before `pruneActiveStopLosses()` runs.
