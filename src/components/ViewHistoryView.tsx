import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Eye,
  Search,
  Loader2,
  GitBranch,
  AlertCircle,
  RefreshCw,
  X,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  User,
  Clock,
  Tag,
  Layers
} from 'lucide-react';
import {
  fetchViewList,
  fetchViewVobList,
  fetchVobHistory,
  fetchVobServerStatus,
  ViewListItem,
  VobListItem,
  VobRelatedCR,
  VobHistoryEntry
} from '../services/api';
import { FileVersionChainPanel } from './VobHistoryView';
import { VobServerStatusWarning } from './VobServerStatusWarning';
import { isBinaryFile, isDirectoryElement } from '../utils/fileUtils';
import { SSHConfig } from '../types/cr';

interface ViewHistoryViewProps {
  onSelectCR?: (crid: string) => void;
  sshConfig?: SSHConfig;
}

export const ViewHistoryView: React.FC<ViewHistoryViewProps> = ({ onSelectCR, sshConfig }) => {
  const [views, setViews] = useState<ViewListItem[]>([]);
  const [loadingViews, setLoadingViews] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedView, setSelectedView] = useState<string | null>(null);

  // Search state — kept mounted (sticky) across both the view-list screen and
  // the drilled-down VOB/CR/file screen, so picking a result never collapses
  // the search box; it only clears the query and jumps selectedView.
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  const loadViews = () => {
    setLoadingViews(true);
    setError(null);
    fetchViewList()
      .then(res => {
        if (res.ok) setViews(res.views);
        else setError('View 목록을 불러올 수 없습니다.');
      })
      .catch(err => setError(err.message || '서버 연결에 실패했습니다.'))
      .finally(() => setLoadingViews(false));
  };

  useEffect(() => {
    loadViews();
  }, []);

  // Close search dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setIsSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Views are a lookup list the user searches by name (not a leaderboard),
  // so sort alphabetically — locale-aware so Korean/Latin/digits interleave
  // the way a person expects — rather than by CR count.
  const sortedViews = useMemo(() => {
    return [...views].sort((a, b) => a.view.localeCompare(b.view, undefined, { numeric: true, sensitivity: 'base' }));
  }, [views]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return sortedViews.filter(v => v.view.toLowerCase().includes(q)).slice(0, 15);
  }, [searchQuery, sortedViews]);

  const filteredViews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sortedViews;
    return sortedViews.filter(v => v.view.toLowerCase().includes(q));
  }, [searchQuery, sortedViews]);

  // Selecting a search result (or a card) jumps straight into that view's
  // drill-down screen. The search box itself is never unmounted — only its
  // query text is cleared — so the same pattern VOB 계통도 uses ("선택 시
  // 검색창은 남아있고 해당 위치로 이동") applies here across view -> VOB ->
  // CR -> file navigation too.
  const handleSelectView = (viewTag: string) => {
    setIsSearchFocused(false);
    setSearchQuery('');
    setSelectedView(viewTag);
  };

  return (
    <div className="flex flex-col gap-3 h-[calc(100vh-180px)]">
      {/* Sticky search dock — stays mounted whether we're on the view list or
          drilled into a specific view's VOB/CR/file history. */}
      <div
        ref={searchContainerRef}
        className="relative z-50 shrink-0 bg-slate-950/90 backdrop-blur-2xl p-3 rounded-2xl border border-indigo-500/40 shadow-xl shadow-slate-950/90 space-y-2"
      >
        <div className="flex items-center gap-2">
          {selectedView && (
            <button
              onClick={() => setSelectedView(null)}
              className="shrink-0 flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              title="View 목록으로 돌아가기"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              목록
            </button>
          )}
          <div className="relative flex-1 flex items-center">
            <Search className="w-4 h-4 text-indigo-400 absolute left-3.5 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={e => {
                setSearchQuery(e.target.value);
                setIsSearchFocused(true);
              }}
              onFocus={() => setIsSearchFocused(true)}
              placeholder="View 이름 검색... (예: hyungduk_view)"
              className="w-full pl-10 pr-9 py-2.5 bg-slate-900/90 text-sm rounded-xl text-slate-100 placeholder-slate-500 border border-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-400/20 transition-all font-mono"
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-3 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          {selectedView && (
            <span className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs font-mono font-bold">
              <Eye className="w-3.5 h-3.5" />
              {selectedView}
            </span>
          )}
        </div>

        {/* Search results dropdown — selecting one jumps to that view's
            drill-down screen regardless of whether we're currently on the
            list screen or already inside another view. */}
        {isSearchFocused && searchResults.length > 0 && (
          <div className="absolute left-3 right-3 top-full mt-2 bg-slate-900 border-2 border-indigo-500/60 rounded-xl shadow-2xl shadow-slate-950/50 max-h-96 overflow-y-auto z-[60] divide-y divide-slate-800/80">
            <div className="p-2.5 px-3.5 text-[11px] font-semibold text-slate-400 bg-slate-950/70 border-b border-slate-800 sticky top-0">
              검색 결과 {searchResults.length}건
            </div>
            {searchResults.map(item => (
              <button
                key={item.view}
                onClick={() => handleSelectView(item.view)}
                className="w-full text-left p-3 hover:bg-slate-800/70 transition-all flex items-center justify-between gap-2 cursor-pointer border-l-4 border-l-transparent hover:border-l-indigo-500"
              >
                <span className="text-xs font-mono font-bold text-slate-100 truncate">{item.view}</span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 font-mono">
                    {item.crCount.toLocaleString()} CR
                  </span>
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 font-mono">
                    {item.vobCount.toLocaleString()} VOB
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Body */}
      <div className="relative z-0 flex-1 min-h-0">
        {!selectedView ? (
          <div className="glass-panel rounded-2xl border border-slate-800 h-full flex flex-col overflow-hidden">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
                <Eye className="w-4 h-4 text-indigo-400" />
                <span>View 목록</span>
                <span className="text-[11px] font-mono text-slate-500">({filteredViews.length.toLocaleString()}개)</span>
              </div>
              <button
                onClick={loadViews}
                disabled={loadingViews}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer"
                title="새로고침"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingViews ? 'animate-spin text-indigo-400' : ''}`} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {loadingViews ? (
                <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs">View 목록 불러오는 중...</span>
                </div>
              ) : error ? (
                <div className="p-6 flex flex-col items-center gap-2 text-rose-300 text-center">
                  <AlertCircle className="w-6 h-6" />
                  <span className="text-xs">{error}</span>
                </div>
              ) : filteredViews.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs">
                  {searchQuery ? '일치하는 View가 없습니다.' : 'checkinLog에서 식별 가능한 View 정보가 없습니다.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {filteredViews.map(v => (
                    <button
                      key={v.view}
                      onClick={() => handleSelectView(v.view)}
                      className="flex flex-col gap-2 p-3.5 rounded-xl bg-slate-900/60 hover:bg-slate-800/80 border border-slate-800 hover:border-indigo-500/50 transition-all text-left cursor-pointer group"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="text-xs font-mono font-bold text-slate-100 truncate group-hover:text-indigo-300 transition-colors">
                          {v.view}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 font-mono">
                          {v.crCount.toLocaleString()} CR
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 font-mono flex items-center gap-1">
                          <GitBranch className="w-3 h-3" />
                          {v.vobCount.toLocaleString()} VOB
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          // key={selectedView} forces a full remount when the user picks a
          // different view from the search dropdown mid-drilldown — without
          // it, selectedVob/selectedCrid/relatedCrs/entries from the PREVIOUS
          // view would linger until their own effects happened to overwrite
          // them, so switching from hyungduk_view to ejkwon_view could show
          // a stale VOB/CR list for a moment (or indefinitely, if the two
          // views don't share that VOB at all).
          <ViewScopedDrilldown key={selectedView} viewTag={selectedView} onSelectCR={onSelectCR} sshConfig={sshConfig} />
        )}
      </div>
    </div>
  );
};

// VOB -> CR -> (이 view로 수정한) 파일 목록, 3-panel drill-down scoped to one
// ClearCase view tag. Deliberately NOT VobHistoryView's file-centric timeline
// (that mixes every CR's every file as one long scrollable list) — a view
// exists to answer "what did THIS PERSON touch", so once a CR is picked the
// right panel is just that CR's view-scoped file list, one row per file,
// click -> diff modal.
const ViewScopedDrilldown: React.FC<{
  viewTag: string;
  onSelectCR?: (crid: string) => void;
  sshConfig?: SSHConfig;
}> = ({ viewTag, onSelectCR, sshConfig }) => {
  const [vobs, setVobs] = useState<VobListItem[]>([]);
  const [loadingVobs, setLoadingVobs] = useState(true);
  const [selectedVob, setSelectedVob] = useState<string | null>(null);
  const [vobQuery, setVobQuery] = useState('');

  const [relatedCrs, setRelatedCrs] = useState<VobRelatedCR[] | null>(null);
  const [entries, setEntries] = useState<VobHistoryEntry[]>([]);
  const [loadingCrs, setLoadingCrs] = useState(false);
  const [crLoadError, setCrLoadError] = useState<string | null>(null);
  const [selectedCrid, setSelectedCrid] = useState<string | null>(null);
  const [crQuery, setCrQuery] = useState('');
  const [fileQuery, setFileQuery] = useState('');

  const [diffFile, setDiffFile] = useState<{ filePath: string; checkinLog?: string } | null>(null);

  const filteredVobs = useMemo(() => {
    const q = vobQuery.trim().toLowerCase();
    if (!q) return vobs;
    return vobs.filter(v => v.vob.toLowerCase().includes(q));
  }, [vobs, vobQuery]);

  const filteredCrs = useMemo(() => {
    if (!relatedCrs) return null;
    const q = crQuery.trim().toLowerCase();
    if (!q) return relatedCrs;
    return relatedCrs.filter(
      cr =>
        cr.crid.toLowerCase().includes(q) ||
        (cr.summary || '').toLowerCase().includes(q) ||
        (cr.reporter || '').toLowerCase().includes(q)
    );
  }, [relatedCrs, crQuery]);

  useEffect(() => {
    let cancelled = false;
    setLoadingVobs(true);
    fetchViewVobList(viewTag)
      .then(res => {
        if (!cancelled && res.ok) setVobs(res.vobs);
      })
      .finally(() => {
        if (!cancelled) setLoadingVobs(false);
      });
    return () => { cancelled = true; };
  }, [viewTag]);

  const loadCrs = (vob: string) => {
    setLoadingCrs(true);
    setCrLoadError(null);
    setSelectedCrid(null);
    fetchVobHistory(vob, viewTag)
      .then(res => {
        if (res.ok) {
          setRelatedCrs(res.relatedCrs || []);
          setEntries(res.entries || []);
        } else {
          setRelatedCrs(null);
          setCrLoadError((res as any).error || '서버 응답 오류');
        }
      })
      .catch(err => {
        setRelatedCrs(null);
        setCrLoadError(err.response?.data?.error || err.message || '서버 오류');
      })
      .finally(() => setLoadingCrs(false));
  };

  const handleSelectVob = async (vob: string) => {
    // Same stale-server guard as VobHistoryView's handleSelectVob — warn
    // before the fetch instead of leaving the CR list stuck on "불러오는
    // 중..." with no indication the VOB's server is actually unreachable.
    try {
      const status = await fetchVobServerStatus(vob);
      if (status.ok && status.anyDown) {
        const downNames = status.servers.filter(s => s.status === 'down').map(s => s.name).join(', ');
        const proceed = window.confirm(
          `${downNames} 서버의 연결이 끊어져 있습니다. 이 VOB에 대한 조회가 멈추거나 매우 오래 걸릴 수 있습니다.\n그래도 진행하시겠습니까?`
        );
        if (!proceed) return;
      }
    } catch {
      // Status check itself failing shouldn't block normal usage.
    }
    setSelectedVob(vob);
    setRelatedCrs(null);
    setEntries([]);
    setCrQuery('');
    setFileQuery('');
    loadCrs(vob);
  };

  const handleSelectCr = (crid: string) => {
    setSelectedCrid(crid);
    setFileQuery('');
  };

  const filesForSelectedCr = useMemo(() => {
    if (!selectedCrid) return [];
    const files = entries.filter(e => e.crid === selectedCrid && !e.isDirectory && !isDirectoryElement(e.fileName, e.filePath, e.unifiedDiff));
    const q = fileQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(e => e.fileName.toLowerCase().includes(q) || e.filePath.toLowerCase().includes(q));
  }, [entries, selectedCrid, fileQuery]);

  const selectedCr = useMemo(() => {
    if (!selectedCrid || !relatedCrs) return null;
    return relatedCrs.find(c => c.crid === selectedCrid) || null;
  }, [relatedCrs, selectedCrid]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[280px_320px_1fr] gap-3 h-full">
      {/* Column 1: VOBs this view touched */}
      <div className={`glass-panel rounded-2xl border border-slate-800 flex flex-col overflow-hidden ${selectedVob ? 'hidden lg:flex' : ''}`}>
        <div className="p-3.5 border-b border-slate-800 flex items-center gap-2 text-sm font-bold text-slate-100 shrink-0">
          <GitBranch className="w-4 h-4 text-mantis-400" />
          <span>VOB</span>
          <span className="text-[11px] font-mono text-slate-500">({filteredVobs.length.toLocaleString()}개)</span>
        </div>
        <div className="p-2 border-b border-slate-800 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={vobQuery}
              onChange={e => setVobQuery(e.target.value)}
              placeholder="VOB 검색..."
              className="w-full pl-8 pr-3 py-1.5 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-xs font-mono outline-none focus:border-indigo-500/50"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loadingVobs ? (
            <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-xs">불러오는 중...</span>
            </div>
          ) : filteredVobs.length === 0 ? (
            <div className="p-6 text-center text-slate-500 text-xs">
              {vobQuery ? '검색 결과가 없습니다.' : '이 View가 작업한 VOB가 없습니다.'}
            </div>
          ) : (
            filteredVobs.map(v => (
              <button
                key={v.vob}
                onClick={() => handleSelectVob(v.vob)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition-all text-left cursor-pointer ${
                  selectedVob === v.vob
                    ? 'bg-indigo-500/15 border-indigo-500/50'
                    : 'border-transparent hover:bg-slate-800/60 hover:border-slate-700'
                }`}
              >
                <span className="text-xs font-mono text-slate-200 truncate">{v.vob}</span>
                <span className="flex items-center gap-1 shrink-0">
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-mantis-500/15 text-mantis-400 border border-mantis-500/25 font-mono">
                    {v.crCount.toLocaleString()} CR
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Column 2: CRs this view touched within the selected VOB */}
      <div className={`glass-panel rounded-2xl border border-slate-800 flex flex-col overflow-hidden ${!selectedVob ? 'hidden lg:flex' : selectedCrid ? 'hidden lg:flex' : ''}`}>
        {!selectedVob ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-500 p-6 text-center">
            <Layers className="w-8 h-8 text-slate-700" />
            <p className="text-xs">왼쪽에서 VOB를 선택하세요.</p>
          </div>
        ) : (
          <>
            <div className="p-3.5 border-b border-slate-800 flex items-center gap-2 shrink-0">
              <button
                onClick={() => setSelectedVob(null)}
                className="lg:hidden p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-bold text-slate-100 font-mono truncate">{selectedVob}</span>
              <span className="text-[11px] font-mono text-slate-500 ml-auto">
                {filteredCrs ? `${filteredCrs.length.toLocaleString()}건 CR` : ''}
              </span>
            </div>
            <div className="px-3.5 pt-2.5 shrink-0">
              <VobServerStatusWarning vob={selectedVob} />
            </div>
            <div className="p-2 border-b border-slate-800 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={crQuery}
                  onChange={e => setCrQuery(e.target.value)}
                  placeholder="CR 번호, 제목, 작성자 검색..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-xs font-mono outline-none focus:border-indigo-500/50"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {loadingCrs ? (
                <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs">CR 불러오는 중...</span>
                </div>
              ) : crLoadError ? (
                <div className="p-6 flex flex-col items-center gap-2 text-rose-300 text-center text-xs">
                  <AlertCircle className="w-5 h-5" />
                  <span>{crLoadError}</span>
                </div>
              ) : !filteredCrs || filteredCrs.length === 0 ? (
                <div className="p-6 text-center text-slate-500 text-xs">
                  {crQuery ? '검색 결과가 없습니다.' : '이 View로 작업한 CR이 없습니다.'}
                </div>
              ) : (
                filteredCrs.map(cr => (
                  <button
                    key={cr.crid}
                    onClick={() => handleSelectCr(cr.crid)}
                    className={`w-full flex flex-col gap-1 px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      selectedCrid === cr.crid
                        ? 'bg-indigo-500/15 border-indigo-500/50'
                        : 'border-slate-800 hover:bg-slate-800/60 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-mantis-400 border border-slate-700 shrink-0">
                        #{cr.crid}
                      </span>
                      <span className="text-xs font-semibold text-slate-200 truncate">{cr.summary || '(제목 없음)'}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-500 font-mono">
                      {cr.reporter && (
                        <span className="flex items-center gap-0.5">
                          <User className="w-3 h-3" />
                          {cr.reporter}
                        </span>
                      )}
                      <span className="flex items-center gap-0.5">
                        <Clock className="w-3 h-3" />
                        {cr.dateSubmitted || cr.lastUpdated || '-'}
                      </span>
                      <span className="ml-auto px-1.5 py-0.2 rounded bg-slate-800 text-slate-400">
                        파일 {cr.fileCount.toLocaleString()}개
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </div>

      {/* Column 3: files THIS CR touched through viewTag — click -> diff modal */}
      <div className={`glass-panel rounded-2xl border border-slate-800 flex flex-col overflow-hidden ${!selectedCrid ? 'hidden lg:flex' : ''}`}>
        {!selectedCrid || !selectedCr ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-500 p-6 text-center">
            <FileCode2 className="w-8 h-8 text-slate-700" />
            <p className="text-xs">CR을 선택하면 "{viewTag}"로 수정한 파일 목록이 표시됩니다.</p>
          </div>
        ) : (
          <>
            <div className="p-3.5 border-b border-slate-800 flex items-center gap-2 shrink-0">
              <button
                onClick={() => setSelectedCrid(null)}
                className="lg:hidden p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <Tag className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="text-xs font-bold text-slate-100 truncate">#{selectedCr.crid} {selectedCr.summary}</span>
              {onSelectCR && (
                <button
                  onClick={() => onSelectCR(selectedCr.crid)}
                  className="ml-auto shrink-0 text-[10px] px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-mantis-400 font-mono border border-slate-700/60 cursor-pointer"
                  title="이 CR 상세 보기"
                >
                  CR 상세
                </button>
              )}
            </div>
            <div className="p-2 border-b border-slate-800 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={e => setFileQuery(e.target.value)}
                  placeholder="파일명 검색..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-xs font-mono outline-none focus:border-indigo-500/50"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filesForSelectedCr.length === 0 ? (
                <div className="p-6 text-center text-slate-500 text-xs">
                  {fileQuery
                    ? '검색 결과가 없습니다.'
                    : `이 CR에서 "${viewTag}"로 수정한 파일 정보가 없습니다. (아직 Diff 미수집일 수 있습니다)`}
                </div>
              ) : (
                filesForSelectedCr.map((entry, idx) => {
                  const isBinary = isBinaryFile(entry.fileName, entry.filePath);
                  return (
                    <button
                      key={`${entry.filePath}-${idx}`}
                      onClick={() => setDiffFile({ filePath: entry.filePath, checkinLog: entry.checkinLog })}
                      disabled={isBinary}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-800 hover:bg-slate-800/60 hover:border-slate-700 transition-all text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <span className="text-xs font-mono text-slate-200 truncate" title={entry.filePath}>
                        {entry.fileName}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {isBinary ? (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400 font-mono">
                            바이너리
                          </span>
                        ) : entry.hasChanges ? (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-mono">
                            변경됨
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400 font-mono">
                            변경없음
                          </span>
                        )}
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* File diff modal — reuses the same version-chain panel (author/date per
          version included) as VOB 변경이력, just presented modally here since a
          view's job is "show me this file's history", not stay inline forever. */}
      {diffFile &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
            onClick={() => setDiffFile(null)}
          >
            <div
              className="w-full max-w-6xl h-[88vh] rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="p-3 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <span className="text-xs font-mono text-slate-200 truncate">{diffFile.filePath}</span>
                <button
                  onClick={() => setDiffFile(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 p-2">
                <FileVersionChainPanel
                  filePath={diffFile.filePath}
                  checkinLog={diffFile.checkinLog}
                  sshConfig={sshConfig}
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
