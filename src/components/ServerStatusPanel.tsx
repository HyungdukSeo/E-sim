import React from 'react';
import { Activity, GitCompareArrows, Loader2, Server, X } from 'lucide-react';
import { ServerStatus } from '../services/api';

function formatRelativeTime(ts: number | null): string {
  if (!ts) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return `${seconds}초 전`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  return `${hours}시간 전`;
}

interface ServerStatusPanelProps {
  status: ServerStatus;
  onClose: () => void;
}

// Shown as a dropdown off the header's "N명 접속 중 · 여유/보통/혼잡" badge —
// lets a user on a shared server see FOR THEMSELVES why things might feel
// slow right now (SSH connections maxed out, requests queued, someone
// else's VOB compare running) instead of just wondering.
export const ServerStatusPanel: React.FC<ServerStatusPanelProps> = ({ status, onClose }) => {
  const poolPercent = status.pool.totalCapacity > 0
    ? Math.round((status.pool.totalInUse / status.pool.totalCapacity) * 100)
    : 0;

  return (
    <div
      className="absolute left-0 top-full mt-2 z-50 w-80 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-3.5 space-y-3 text-xs"
      onMouseLeave={onClose}
    >
      <div className="flex items-center justify-between">
        <span className="font-bold text-slate-200 flex items-center gap-1.5">
          <Server className="w-3.5 h-3.5 text-sky-400" />
          서버 상태
        </span>
        <button onClick={onClose} className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Per-VOB-server (ARENA/ATLAS/MARINE-style) connectivity — distinct
          from the pool-usage bar below it: that shows LOAD on servers that
          are reachable, this shows whether each configured server can be
          reached AT ALL right now. Polled in the background every 30s (see
          SSHServerHealthMonitor in server/ssh-pool.js) independent of
          whether anyone is actively using that server. */}
      {status.serverHealth && status.serverHealth.length > 0 && (
        <div>
          <div className="text-slate-400 mb-1">VOB 서버 접속 상태</div>
          <div className="space-y-1">
            {status.serverHealth.map(server => (
              <div key={`${server.host}:${server.port}`} className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      server.status === 'up' ? 'bg-emerald-400' : 'bg-rose-500'
                    }`}
                  />
                  {server.name}
                </span>
                <span className={`font-mono text-[11px] ${server.status === 'up' ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {server.status === 'up' ? '연결됨' : `끊김${server.lastCheckedAt ? ` · ${formatRelativeTime(server.lastCheckedAt)}` : ''}`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ClearCase SSH connection pool usage — the most direct signal of
          contention: an actual request waiting on a connection slot. */}
      <div>
        <div className="flex items-center justify-between text-slate-400 mb-1">
          <span>ClearCase 연결 사용량</span>
          <span className="font-mono text-slate-300">
            {status.pool.totalInUse} / {status.pool.totalCapacity}
          </span>
        </div>
        <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              poolPercent >= 90 ? 'bg-rose-500' : poolPercent >= 50 ? 'bg-amber-500' : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, poolPercent)}%` }}
          />
        </div>
        {status.pool.totalQueued > 0 && (
          <div className="text-rose-300 mt-1">{status.pool.totalQueued}건 대기 중 (연결 포화 상태)</div>
        )}
      </div>

      {/* Background CR diff indexer — reduced concurrency here (vs. its
          configured max) is itself a signal of busy shared-server traffic,
          see indexerConcurrencyBudget's comment in ssh-pool.js. */}
      <div className="flex items-center justify-between text-slate-400">
        <span className="flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5" />
          백그라운드 수집
        </span>
        <span className="font-mono text-slate-300">
          {status.indexer.activeWorkers} / {status.indexer.concurrency} 워커 · {status.indexer.percentage.toFixed(1)}%
        </span>
      </div>

      {/* Other users' in-flight VOB compares — these are what actually
          explains "it feels slow right now" beyond raw connection counts,
          since one compare can tie up several connections for minutes. */}
      <div>
        <div className="text-slate-400 mb-1 flex items-center gap-1.5">
          <GitCompareArrows className="w-3.5 h-3.5" />
          진행 중인 VOB 비교 ({status.activeVobCompareJobs.length}건)
        </div>
        {status.activeVobCompareJobs.length === 0 ? (
          <div className="text-slate-600">현재 진행 중인 비교가 없습니다.</div>
        ) : (
          <div className="space-y-1 max-h-32 overflow-y-auto">
            {status.activeVobCompareJobs.map(job => (
              <div key={job.requestId} className="flex items-center justify-between text-slate-300">
                <span className="flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin text-mantis-400" />
                  {job.kind === 'full' ? '코드 비교' : '빠른 비교'}
                  {job.phase === 'listing' && ' (목록 조회)'}
                </span>
                <span className="font-mono text-slate-500">
                  {job.total > 0 ? `${job.done.toLocaleString()} / ${job.total.toLocaleString()}` : '준비 중'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
