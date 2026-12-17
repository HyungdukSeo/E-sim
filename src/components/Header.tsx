import React, { useState } from 'react';
import {
  Database,
  RefreshCw,
  Search,
  BarChart3,
  Bot,
  Bookmark,
  Settings,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  GitBranch,
  Network,
  Eye,
  GitCompareArrows,
  Users,
  MessageSquareText
} from 'lucide-react';
import { SyncMeta, ActiveTab } from '../types/cr';
import { ServerStatus } from '../services/api';
import { ThemeSwitcher } from './ThemeSwitcher';
import { ServerStatusPanel } from './ServerStatusPanel';
import { IssueBoardModal } from './IssueBoardModal';

interface HeaderProps {
  meta: SyncMeta;
  totalCount: number;
  filteredCount: number;
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  onSync: () => void;
  isSyncing: boolean;
  onOpenSettings: () => void;
  onOpenAI: () => void;
  bookmarkedCount: number;
  mantisUrl: string;
  // Combined presence + load snapshot for this shared server (see
  // usePresence.ts) — null until the first poll resolves, so the badge
  // doesn't flash "0 / idle" for a moment on load.
  serverStatus: ServerStatus | null;
}

export const Header: React.FC<HeaderProps> = ({
  meta,
  totalCount,
  filteredCount,
  activeTab,
  setActiveTab,
  onSync,
  isSyncing,
  onOpenSettings,
  onOpenAI,
  bookmarkedCount,
  mantisUrl,
  serverStatus
}) => {
  const [statusPanelOpen, setStatusPanelOpen] = useState(false);
  const [issueBoardOpen, setIssueBoardOpen] = useState(false);
  // Format last sync time nicely
  const formattedSyncTime = meta.lastSyncTime
    ? new Date(meta.lastSyncTime).toLocaleTimeString('ko-KR', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : '동기화 기록 없음';

  return (
    <header className="sticky top-0 z-[65] glass-header px-4 lg:px-6 py-3 transition-all">
      <div className="max-w-[1700px] mx-auto flex items-center justify-between gap-4">
        
        {/* Left: Branding & Total count */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-mantis-500 to-emerald-700 flex items-center justify-center shadow-lg shadow-mantis-500/20 text-slate-950 font-black text-xl tracking-wider shrink-0">
            M
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-main flex items-center gap-2 whitespace-nowrap">
                Mantis CR Hub
                <span className="text-xs px-2 py-0.5 rounded-full bg-mantis-500/20 text-mantis-400 border border-mantis-500/30 font-medium">
                  Ultra Fast
                </span>
              </h1>
              {serverStatus !== null && (
                <div className="relative">
                  <button
                    onClick={() => setStatusPanelOpen(o => !o)}
                    className="flex items-center gap-1.5 cursor-pointer hover:brightness-125 transition-all text-xs whitespace-nowrap"
                    title="서버 상태 자세히 보기"
                  >
                    <Users className="w-3.5 h-3.5 text-sky-400" />
                    <span className="font-semibold text-slate-200">{serverStatus.onlineCount.toLocaleString()}</span>
                    <span className="text-slate-400">명 접속 중</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        serverStatus.level === 'busy'
                          ? 'bg-rose-400'
                          : serverStatus.level === 'moderate'
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                    />
                    <span
                      className={
                        serverStatus.level === 'busy'
                          ? 'text-rose-300'
                          : serverStatus.level === 'moderate'
                            ? 'text-amber-300'
                            : 'text-emerald-300'
                      }
                    >
                      {serverStatus.level === 'busy' ? '혼잡' : serverStatus.level === 'moderate' ? '보통' : '여유'}
                    </span>
                  </button>
                  {statusPanelOpen && (
                    <ServerStatusPanel status={serverStatus} onClose={() => setStatusPanelOpen(false)} />
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-400 whitespace-nowrap">
              <span className="flex items-center gap-1">
                <Database className="w-3.5 h-3.5 text-mantis-400" />
                <span className="font-semibold text-slate-200">{totalCount.toLocaleString()}</span>건 캐시됨
              </span>
              <span className="text-slate-600">•</span>
              <span className="flex items-center gap-1 truncate max-w-[200px]" title={formattedSyncTime}>
                {meta.status === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                )}
                <span>동기화: {formattedSyncTime}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Center: Navigation Tabs */}
        <nav className="hidden md:flex items-center gap-0.5 p-1 bg-slate-900/80 rounded-xl border border-slate-800 shadow-inner overflow-x-auto no-scrollbar min-w-0">
          <button
            onClick={() => setActiveTab('search')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'search'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="CR 검색 & 탐색"
          >
            <Search className="w-3.5 h-3.5" />
            CR 검색
            {filteredCount !== totalCount && (
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                activeTab === 'search' ? 'bg-slate-950/20 text-slate-950 font-bold' : 'bg-slate-800 text-mantis-400'
              }`}>
                {filteredCount.toLocaleString()}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('analytics')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'analytics'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="통계 대시보드"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            통계
          </button>

          <button
            onClick={() => setActiveTab('vobHistory')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'vobHistory'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="VOB 변경 이력 — CR 번호와 무관하게 VOB(소스 저장소) 단위로 코드 변경 흐름을 시간순으로 조회합니다"
          >
            <GitBranch className="w-3.5 h-3.5" />
            VOB 이력
          </button>

          <button
            onClick={() => setActiveTab('vobTree')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'vobTree'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="VOB 계통도 — Base VOB를 기준으로 생성·파생된 전체 VOB의 계통도(Tree)를 한눈에 탐색하고 검색합니다"
          >
            <Network className="w-3.5 h-3.5" />
            VOB 계통도
          </button>

          <button
            onClick={() => setActiveTab('viewHistory')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'viewHistory'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="View 변경 이력 — ClearCase setview 이름(예: hyungduk_view) 기준으로 해당 View에서 작업한 VOB/CR/파일 변경 이력을 조회합니다"
          >
            <Eye className="w-3.5 h-3.5" />
            View 이력
          </button>

          <button
            onClick={() => setActiveTab('vobCompare')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'vobCompare'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
            title="VOB 비교 — 같은 BASE에서 분기된 두 VOB의 최종 파일 상태를 비교해, 머지가 누락된 파일을 찾습니다"
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            VOB 비교
          </button>

          <button
            onClick={() => setActiveTab('bookmarks')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'bookmarks'
                ? 'bg-mantis-500 text-slate-950 shadow-md shadow-mantis-500/30'
                : 'text-slate-300 hover:text-main hover:bg-slate-800/60'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            북마크
            {bookmarkedCount > 0 && (
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                activeTab === 'bookmarks' ? 'bg-slate-950/20 text-slate-950 font-bold' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
              }`}>
                {bookmarkedCount}
              </span>
            )}
          </button>
        </nav>

        {/* Right: Actions */}
        <div className="flex items-center gap-2.5 shrink-0">
          {/* Theme Switcher */}
          <ThemeSwitcher />

          {/* AI Assistant Button */}
          <button
            onClick={onOpenAI}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-500/20 to-purple-500/20 hover:from-indigo-500/30 hover:to-purple-500/30 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-xs font-semibold transition-all shadow-sm shadow-indigo-500/10 hover:shadow-indigo-500/20 hover:scale-[1.02] active:scale-[0.98]"
            title="AI 검색 및 버그 분석 에이전트"
          >
            <Bot className="w-4 h-4 text-indigo-600 dark:text-indigo-400 animate-pulse" />
            <span className="hidden 2xl:inline">AI 에이전트</span>
          </button>

          {/* Sync Button */}
          <button
            onClick={onSync}
            disabled={isSyncing}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              isSyncing
                ? 'bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700'
                : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/30 border border-emerald-500/40 hover:scale-[1.02] active:scale-[0.98]'
            }`}
            title="Mantis 서버(192.168.16.200)에서 최신 CR 전체 동기화"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${isSyncing ? 'animate-spin' : ''}`} />
            <span className="hidden 2xl:inline">{isSyncing ? '동기화 중...' : '전체 동기화'}</span>
          </button>

          {/* Mantis Original Web Link */}
          <a
            href={mantisUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 text-xs font-medium transition-all"
            title="Mantis 원본 웹사이트 열기"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>

          {/* Issue Board Button — GitHub Issues-backed "문제점 등록/반영여부
              확인" board, kept left of Settings per request. */}
          <button
            onClick={() => setIssueBoardOpen(true)}
            className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 text-xs font-medium transition-all"
            title="문제점 등록 / 반영여부 확인"
          >
            <MessageSquareText className="w-4 h-4" />
          </button>

          {/* Settings Button */}
          <button
            onClick={onOpenSettings}
            className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 text-xs font-medium transition-all hover:rotate-45"
            title="설정 및 캐시 관리"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>

      </div>
      <IssueBoardModal isOpen={issueBoardOpen} onClose={() => setIssueBoardOpen(false)} />
    </header>
  );
};
