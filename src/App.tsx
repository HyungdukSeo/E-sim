import React, { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import { 
  CRItem, 
  FilterState, 
  SyncMeta, 
  AppSettings, 
  ViewMode, 
  ActiveTab 
} from './types/cr';
import { 
  fetchAllCRs, 
  triggerSync, 
  loadSettings, 
  saveSettings, 
  fetchSettingsFromDisk,
  loadBookmarks, 
  saveBookmarks,
  DEFAULT_SETTINGS,
  DiffWorkerStatus,
  fetchDiffWorkerStatus,
  controlDiffWorker
} from './services/api';
import { filterAndSearchCRs } from './services/searchEngine';
import { usePresence } from './hooks/usePresence';
import { Header } from './components/Header';
import { DatasetSyncBanner } from './components/DatasetSyncBanner';
import { SearchBar } from './components/SearchBar';
import { FilterSidebar } from './components/FilterSidebar';
import { CRListTable } from './components/CRListTable';
import { CRCardGrid } from './components/CRCardGrid';
import { CRDetailModal } from './components/CRDetailModal';
import { CRComparisonModal } from './components/CRComparisonModal';
import { Dashboard } from './components/Dashboard';
import { VobHistoryView } from './components/VobHistoryView';
import { VobLineageTreeView } from './components/VobLineageTreeView';
import { ViewHistoryView } from './components/ViewHistoryView';
import { VobCompareView } from './components/VobCompareView';
import { AIAgentModal } from './components/AIAgentModal';
import { SettingsModal } from './components/SettingsModal';
import { Loader2, RefreshCw, AlertCircle, Bookmark } from 'lucide-react';

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [bookmarks, setBookmarks] = useState<Set<string>>(() => loadBookmarks());
  const [allCrs, setAllCrs] = useState<CRItem[]>([]);
  const [meta, setMeta] = useState<SyncMeta>({
    lastSyncTime: null,
    totalCount: 0,
    status: 'idle'
  });
  const [loading, setLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncToast, setSyncToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const serverStatus = usePresence();

  // View state
  const [activeTab, setActiveTab] = useState<ActiveTab>('search');
  // Tabs the user has opened at least once this session — a tab's panel
  // only ever mounts once it's in this set (and then stays mounted, just
  // hidden via CSS, so its state survives switching away). Tabs never
  // opened stay fully unmounted: no wasted initial API calls/memory for
  // tabs the user never visits, vs. eagerly mounting every tab up front.
  const [visitedTabs, setVisitedTabs] = useState<Set<ActiveTab>>(() => new Set(['search']));
  const switchTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    setVisitedTabs(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  };
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [selectedCR, setSelectedCR] = useState<CRItem | null>(null);
  const [compareTargetCRs, setCompareTargetCRs] = useState<CRItem[] | null>(null);
  const [selectedVobHistory, setSelectedVobHistory] = useState<string | null>(null);
  const [focusTreeVob, setFocusTreeVob] = useState<string | null>(null);

  // Navigation from a VOB 생성 / Package 제작 record into the VOB-centric tabs.
  const handleOpenVobHistory = (vob: string) => {
    setSelectedCR(null);
    setSelectedVobHistory(vob);
    switchTab('vobHistory');
  };
  const handleOpenVobTree = (vob: string) => {
    setSelectedCR(null);
    setFocusTreeVob(vob);
    switchTab('vobTree');
  };

  // Modals
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAIOpen, setIsAIOpen] = useState(false);

  // Search & Filter state
  const initialFilterState: FilterState = {
    searchQuery: '',
    projects: [],
    statuses: [],
    customers: [],
    reporters: [],
    assignees: [],
    hasCheckinOnly: false,
    vob: '',
    fileKeyword: '',
    startDate: '',
    endDate: '',
    bookmarkedOnly: false
  };

  const [filterState, setFilterState] = useState<FilterState>(initialFilterState);

  // Load initial data with auto-sync fallback
  const loadData = useCallback(async (isInitial = false) => {
    setLoading(true);
    try {
      const data = await fetchAllCRs();
      const loadedCrs = data.crs || [];
      setAllCrs(loadedCrs);
      setSelectedCR(prev => {
        if (!prev) return null;
        const exists = loadedCrs.some(c => c.crid === prev.crid || c.id === prev.id);
        return exists ? prev : null;
      });
      setMeta(data.meta || { status: 'idle', totalCount: loadedCrs.length, lastSyncTime: null });

      // If empty on initial load, auto-trigger Mantis sync
      if (isInitial && loadedCrs.length === 0) {
        console.log('[AutoSync] Empty database detected on start. Auto-syncing from Mantis...');
        handleSync();
      }
    } catch (err: any) {
      console.error('Failed to load CR data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(true);
    fetchSettingsFromDisk().then(diskSettings => {
      if (diskSettings) {
        setSettings(diskSettings);
      }
    });
  }, [loadData]);

  // Open a CR straight from a shared link (?crid=...), e.g. pasted from the
  // "공유" button in CRDetailModal into another chat/browser. Runs once
  // allCrs finishes loading since the crid needs to be looked up in it; the
  // query param is then stripped from the URL so closing/reopening the
  // modal, or a later reload, doesn't keep re-triggering the same deep link.
  useEffect(() => {
    if (allCrs.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const sharedCrid = params.get('crid');
    if (!sharedCrid) return;

    const target = allCrs.find(c => c.crid === sharedCrid);
    if (target) {
      switchTab('search');
      setSelectedCR(target);
    }

    params.delete('crid');
    const newSearch = params.toString();
    const newUrl = `${window.location.pathname}${newSearch ? `?${newSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', newUrl);
  }, [allCrs]);

  // Real-time diff worker polling for menu bar sub-header progress banner
  const [diffWorkerStatus, setDiffWorkerStatus] = useState<DiffWorkerStatus | null>(null);

  useEffect(() => {
    let isMounted = true;
    const pollStatus = async () => {
      try {
        const res = await fetchDiffWorkerStatus();
        if (isMounted && res.ok && res.status) {
          setDiffWorkerStatus(res.status);
        }
      } catch {}
    };

    pollStatus();
    const timer = setInterval(pollStatus, 2000);
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, []);

  const handleToggleDiffWorker = async () => {
    if (!diffWorkerStatus) return;
    try {
      const res = await controlDiffWorker(!diffWorkerStatus.enabled);
      if (res.ok && res.status) {
        setDiffWorkerStatus(res.status);
      }
    } catch (err) {
      console.error('Failed to toggle worker:', err);
    }
  };

  // Handle Sync
  const handleSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    setSyncToast({ message: 'Mantis 서버(192.168.16.200)에서 최신 CR 데이터를 수집하고 변경사항 및 삭제된 CR을 동기화하는 중입니다...', type: 'success' });

    try {
      const res = await triggerSync(settings.mantisUrl);
      if (res.meta) {
        setMeta(res.meta);
        await loadData(false);
        const delMsg = res.meta.deletedCount && res.meta.deletedCount > 0
          ? `, 삭제된 CR ${res.meta.deletedCount}건 정리 완료`
          : '';
        const addMsg = res.meta.addedCount && res.meta.addedCount > 0
          ? `, 신규 ${res.meta.addedCount}건 추가`
          : '';
        const updMsg = res.meta.updatedCount && res.meta.updatedCount > 0
          ? `, 갱신 ${res.meta.updatedCount}건`
          : '';
        setSyncToast({
          message: `동기화 완료! 총 ${res.count.toLocaleString()}건 최신화${addMsg}${updMsg}${delMsg}`,
          type: 'success'
        });
      }
    } catch (err: any) {
      setSyncToast({
        message: `동기화 실패: ${err.message || 'Mantis 서버에 연결할 수 없습니다.'}`,
        type: 'error'
      });
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncToast(null), 5000);
    }
  };

  // Toggle Bookmark
  const handleToggleBookmark = (crid: string) => {
    setBookmarks(prev => {
      const next = new Set(prev);
      if (next.has(crid)) next.delete(crid);
      else next.add(crid);
      saveBookmarks(next);
      return next;
    });
  };

  // Reset Filters
  const handleResetFilters = () => {
    setFilterState(initialFilterState);
  };

  // Save Settings
  const handleSaveSettings = (newSettings: AppSettings) => {
    setSettings(newSettings);
    saveSettings(newSettings);
  };

  const handleUpdateCR = (updated: CRItem) => {
    // Only swap the selection if that CR is still open — a late detail fetch
    // must not reopen a modal the user already closed or replace another CR.
    setSelectedCR(prev => (prev && prev.crid === updated.crid ? updated : prev));
    setAllCrs(prev => prev.map(c => c.crid === updated.crid ? updated : c));
  };

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const input = document.querySelector('input[type="text"]') as HTMLInputElement;
        input?.focus();
      } else if (e.key === 'Escape') {
        if (selectedCR) setSelectedCR(null);
        if (isSettingsOpen) setIsSettingsOpen(false);
        if (isAIOpen) setIsAIOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedCR, isSettingsOpen, isAIOpen]);

  // Deferred filter state to prevent UI freezing during 7,700+ item search
  const deferredFilterState = useDeferredValue(filterState);

  // Execute in-memory search and dynamic facet computation
  const startTime = performance.now();
  const searchResult = useMemo(() => {
    const effectiveFilter = {
      ...deferredFilterState,
      bookmarkedOnly: activeTab === 'bookmarks' || deferredFilterState.bookmarkedOnly
    };
    return filterAndSearchCRs(allCrs, effectiveFilter, bookmarks);
  }, [allCrs, deferredFilterState, bookmarks, activeTab]);
  const searchDurationMs = Math.max(1, Math.round(performance.now() - startTime));

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-mantis-500/30 selection:text-mantis-200">
      
      {/* Toast Notification */}
      {syncToast && (
        <div className="fixed top-16 right-6 z-50 animate-in fade-in slide-in-from-top-4 duration-200">
          <div className={`px-4 py-3 rounded-2xl shadow-2xl border flex items-center gap-2.5 text-xs font-semibold backdrop-blur-lg ${
            syncToast.type === 'success'
              ? 'bg-slate-900/90 text-mantis-300 border-mantis-500/40 shadow-mantis-500/10'
              : 'bg-slate-900/90 text-rose-300 border-rose-500/40 shadow-rose-500/10'
          }`}>
            {syncToast.type === 'success' ? (
              <RefreshCw className={`w-4 h-4 text-mantis-400 ${isSyncing ? 'animate-spin' : ''}`} />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400" />
            )}
            <span>{syncToast.message}</span>
          </div>
        </div>
      )}

      {/* 1. Header */}
      <Header
        meta={meta}
        totalCount={allCrs.length}
        filteredCount={searchResult.totalMatches}
        activeTab={activeTab}
        setActiveTab={switchTab}
        onSync={handleSync}
        isSyncing={isSyncing}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenAI={() => setIsAIOpen(true)}
        bookmarkedCount={bookmarks.size}
        mantisUrl={settings.mantisUrl}
        serverStatus={serverStatus}
      />

      {/* 1.5 Real-time Dataset Collection Progress Banner (Right below Menu bar) */}
      <DatasetSyncBanner
        workerStatus={diffWorkerStatus}
        onToggleWorker={handleToggleDiffWorker}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      {/* 2. Main Content Area */}
      <main className="flex-1 max-w-[1700px] w-full mx-auto p-3 sm:p-5 lg:p-6 flex flex-col space-y-4">
        
        {loading ? (
          <div className="flex-1 flex flex-col items-center justify-center py-32 space-y-4">
            <Loader2 className="w-10 h-10 text-mantis-400 animate-spin" />
            <p className="text-sm font-semibold text-slate-300">
              로컬 데이터베이스({meta.totalCount.toLocaleString()}건)를 메모리에 인덱싱하는 중...
            </p>
          </div>
        ) : (
          <>
            {/* Every tab panel below stays mounted at all times and is just
                hidden via CSS (rather than conditionally rendered) when not
                active — per the user's own request, switching tabs must not
                reset a tab's in-progress state (e.g. a VOB compare result,
                scroll position, open filters). Conditionally rendering a
                panel unmounts its whole component tree on every tab switch,
                which wipes all of that state the moment the user looks away. */}

            {/* SEARCH / BOOKMARKS TAB */}
            <div className={activeTab === 'search' || activeTab === 'bookmarks' ? '' : 'hidden'}>
              <div className="space-y-4">
                
                {/* Search Bar */}
                <SearchBar
                  filterState={filterState}
                  onFilterChange={setFilterState}
                  viewMode={viewMode}
                  setViewMode={setViewMode}
                  totalMatches={searchResult.totalMatches}
                  totalCount={allCrs.length}
                  searchDurationMs={searchDurationMs}
                  onOpenAI={() => setIsAIOpen(true)}
                />

                {/* Content Layout: Sidebar + List / Split Pane */}
                <div className="flex gap-5 items-start">
                  
                  {/* Left Facet Filters Sidebar */}
                  <FilterSidebar
                    filterState={filterState}
                    onFilterChange={setFilterState}
                    facets={searchResult.facets}
                    totalCount={allCrs.length}
                    onResetFilters={handleResetFilters}
                  />

                  {/* Right Results Pane */}
                  <div className="flex-1 min-w-0">
                    {viewMode === 'split' ? (
                      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 h-[calc(100vh-250px)]">
                        <div className="xl:col-span-6 h-full overflow-y-auto pr-1">
                          <CRListTable
                            items={searchResult.items}
                            selectedCR={selectedCR}
                            onSelectCR={setSelectedCR}
                            bookmarks={bookmarks}
                            onToggleBookmark={handleToggleBookmark}
                            mantisUrl={settings.mantisUrl}
                            searchQuery={filterState.searchQuery}
                            itemsPerPage={settings.itemsPerPage}
                          />
                        </div>
                        <div className="xl:col-span-6 h-full">
                          {selectedCR ? (
                            <CRDetailModal
                              cr={selectedCR}
                              onClose={() => setSelectedCR(null)}
                              allCrs={allCrs}
                              onSelectCR={setSelectedCR}
                              bookmarks={bookmarks}
                              onToggleBookmark={handleToggleBookmark}
                              mantisUrl={settings.mantisUrl}
                              sshConfig={settings.ssh}
                              sshServers={settings.sshServers}
                              aiSettings={settings.ai}
                              onOpenSettings={() => setIsSettingsOpen(true)}
                              onAskAI={cr => {
                                setSelectedCR(cr);
                                setIsAIOpen(true);
                              }}
                              isSplitView={true}
                              onUpdateCR={handleUpdateCR}
                              onOpenVobHistory={handleOpenVobHistory}
                              onOpenVobTree={handleOpenVobTree}
                            />
                          ) : (
                            <div className="h-full glass-panel rounded-2xl border border-slate-800 flex flex-col items-center justify-center text-slate-500 p-8 text-center space-y-2">
                              <p className="text-sm font-semibold text-slate-400">선택된 CR이 없습니다</p>
                              <p className="text-xs">왼쪽 목록에서 CR을 클릭하면 이곳에 상세 내역 및 Check-in 소스 파일이 표시됩니다.</p>
                            </div>
                          )}
                        </div>
                      </div>
                    ) : viewMode === 'grid' ? (
                      <CRCardGrid
                        items={searchResult.items}
                        selectedCR={selectedCR}
                        onSelectCR={setSelectedCR}
                        bookmarks={bookmarks}
                        onToggleBookmark={handleToggleBookmark}
                        mantisUrl={settings.mantisUrl}
                        searchQuery={filterState.searchQuery}
                      />
                    ) : (
                      <CRListTable
                        items={searchResult.items}
                        selectedCR={selectedCR}
                        onSelectCR={setSelectedCR}
                        bookmarks={bookmarks}
                        onToggleBookmark={handleToggleBookmark}
                        mantisUrl={settings.mantisUrl}
                        searchQuery={filterState.searchQuery}
                        itemsPerPage={settings.itemsPerPage}
                        onCompareCRs={crs => setCompareTargetCRs(crs)}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* ANALYTICS TAB */}
            {visitedTabs.has('analytics') && (
              <div className={activeTab === 'analytics' ? '' : 'hidden'}>
                <Dashboard
                  allCrs={allCrs}
                  onApplyFilter={setFilterState}
                  onSwitchToSearch={() => switchTab('search')}
                />
              </div>
            )}

            {/* VOB HISTORY TAB: CR-number-agnostic change history browsed by VOB */}
            {visitedTabs.has('vobHistory') && (
              <div className={activeTab === 'vobHistory' ? '' : 'hidden'}>
                <VobHistoryView
                  initialVob={selectedVobHistory}
                  onSelectCR={crid => {
                    const cr = allCrs.find(c => c.crid === crid);
                    if (cr) setSelectedCR(cr);
                  }}
                  sshConfig={settings.ssh}
                />
              </div>
            )}

            {/* VOB LINEAGE TREE TAB: Base -> Derived hierarchy visualization */}
            {visitedTabs.has('vobTree') && (
              <div className={activeTab === 'vobTree' ? '' : 'hidden'}>
                <VobLineageTreeView
                  allCrs={allCrs}
                  mantisUrl={settings.mantisUrl}
                  focusVob={focusTreeVob}
                  onSelectVob={(vob) => {
                    setSelectedVobHistory(vob);
                    switchTab('vobHistory');
                  }}
                />
              </div>
            )}

            {/* VIEW HISTORY TAB: browse by ClearCase setview name (e.g. hyungduk_view) -> VOB -> CR -> file diff */}
            {visitedTabs.has('viewHistory') && (
              <div className={activeTab === 'viewHistory' ? '' : 'hidden'}>
                <ViewHistoryView
                  onSelectCR={crid => {
                    const cr = allCrs.find(c => c.crid === crid);
                    if (cr) setSelectedCR(cr);
                  }}
                  sshConfig={settings.ssh}
                />
              </div>
            )}

            {/* VOB COMPARE TAB: diff two VOBs branched from the same BASE down to the files that actually differ */}
            {visitedTabs.has('vobCompare') && (
              <div className={activeTab === 'vobCompare' ? '' : 'hidden'}>
                <VobCompareView sshConfig={settings.ssh} />
              </div>
            )}
          </>
        )}

      </main>

      {/* 3. Detail Modal (When not in split view) */}
      {viewMode !== 'split' && selectedCR && (
        <CRDetailModal
          cr={selectedCR}
          onClose={() => setSelectedCR(null)}
          allCrs={allCrs}
          onSelectCR={setSelectedCR}
          bookmarks={bookmarks}
          onToggleBookmark={handleToggleBookmark}
          mantisUrl={settings.mantisUrl}
          sshConfig={settings.ssh}
          sshServers={settings.sshServers}
          aiSettings={settings.ai}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onAskAI={cr => {
            setSelectedCR(cr);
            setIsAIOpen(true);
          }}
          isSplitView={false}
          onUpdateCR={handleUpdateCR}
          onOpenVobHistory={handleOpenVobHistory}
          onOpenVobTree={handleOpenVobTree}
        />
      )}

      {/* 3.5 Comparison Modal */}
      {compareTargetCRs && (
        <CRComparisonModal
          isOpen={!!compareTargetCRs}
          onClose={() => setCompareTargetCRs(null)}
          crs={compareTargetCRs}
          aiSettings={settings.ai}
          sshConfig={settings.ssh}
          sshServers={settings.sshServers}
          mantisUrl={settings.mantisUrl}
        />
      )}

      {/* 4. AI Assistant Modal */}
      <AIAgentModal
        isOpen={isAIOpen}
        onClose={() => setIsAIOpen(false)}
        allCrs={allCrs}
        filteredCrs={searchResult.items}
        selectedCR={selectedCR}
        onSelectCR={cr => {
          setSelectedCR(cr);
        }}
        aiSettings={settings.ai}
        sshConfig={settings.ssh}
        sshServers={settings.sshServers}
        onOpenSettings={() => {
          setIsAIOpen(false);
          setIsSettingsOpen(true);
        }}
        mantisUrl={settings.mantisUrl}
        bookmarks={bookmarks}
        onToggleBookmark={handleToggleBookmark}
      />

      {/* 5. Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onSaveSettings={handleSaveSettings}
        meta={meta}
        onRefreshData={loadData}
      />

    </div>
  );
}

export default App;
