import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitCompareArrows, Loader2, AlertCircle, X, Search, Square, Settings2, FileCode2 } from 'lucide-react';
import {
  startVobCompareFull,
  fetchVobCompareFullProgress,
  fetchVobCompareFullFile,
  VobCompareFullFile
} from '../services/api';
import { SideBySideDiffViewer } from './SideBySideDiffViewer';
import { SSHConfig } from '../types/cr';
import { WhitespaceMode } from '../utils/diffAligner';

interface VobCompareFullPanelProps {
  vobA: string;
  vobB: string;
  vobsReady: boolean;
  sshConfig?: SSHConfig;
}

// "코드 비교": full-VOB compare across every file (not just CR-attributed
// ones) — see compareVobsFull's own comment in server/diff-cache.js for the
// size/mtime pre-filter strategy that makes this feasible even on VOBs with
// tens of thousands of files, and why it can still take much longer than
// 빠른 비교 despite that.
export const VobCompareFullPanel: React.FC<VobCompareFullPanelProps> = ({ vobA, vobB, vobsReady, sshConfig }) => {
  const [comparing, setComparing] = useState(false);
  const [progress, setProgress] = useState<{ phase: string; done: number; total: number } | null>(null);
  const [files, setFiles] = useState<VobCompareFullFile[]>([]);
  const [filesSkipped, setFilesSkipped] = useState<Array<{ filePath: string; error: string }>>([]);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState('');
  const [hideOnlyA, setHideOnlyA] = useState(false);
  const [hideOnlyB, setHideOnlyB] = useState(false);

  // 비교 옵션 — mirrors a typical code-diff tool's whitespace/comment
  // options (see WhitespaceMode in diffAligner.ts for what each mode does).
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [whitespaceMode, setWhitespaceMode] = useState<WhitespaceMode>('all');
  const [ignoreComments, setIgnoreComments] = useState(false);

  const [selectedFile, setSelectedFile] = useState<VobCompareFullFile | null>(null);
  const [loadingFileContent, setLoadingFileContent] = useState(false);

  const pollStopRef = useRef(false);
  const activeRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    return () => { pollStopRef.current = true; };
  }, []);

  const handleCompare = async () => {
    if (!vobsReady) return;
    pollStopRef.current = false;
    setComparing(true);
    setCompareError(null);
    setProgress(null);
    setFiles([]);
    setFilesSkipped([]);
    try {
      const start = await startVobCompareFull(vobA, vobB, sshConfig);
      if (!start.ok) {
        setCompareError('비교 요청이 실패했습니다.');
        return;
      }
      const { requestId } = start;
      activeRequestIdRef.current = requestId;
      while (!pollStopRef.current) {
        const res = await fetchVobCompareFullProgress(requestId);
        if (!res.ok) {
          setCompareError('진행 상태를 가져오지 못했습니다.');
          break;
        }
        setProgress({ phase: res.phase, done: res.done, total: res.total });
        setFiles(res.files);
        setFilesSkipped(res.filesSkipped);
        if (res.finished) {
          if (res.error) setCompareError(res.error);
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    } catch (err: any) {
      setCompareError(err.response?.data?.error || err.message || '서버 오류');
    } finally {
      setComparing(false);
    }
  };

  const handleStop = () => { pollStopRef.current = true; };

  const filteredFiles = useMemo(() => {
    let list = files;
    if (hideOnlyA) list = list.filter(f => f.onlyIn !== 'a');
    if (hideOnlyB) list = list.filter(f => f.onlyIn !== 'b');
    const q = fileQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(f => f.fileName.toLowerCase().includes(q) || f.filePath.toLowerCase().includes(q));
  }, [files, fileQuery, hideOnlyA, hideOnlyB]);

  const handleSelectFile = async (f: VobCompareFullFile) => {
    setSelectedFile(f);
    const requestId = activeRequestIdRef.current;
    if (!requestId || f.onlyIn) return; // onlyIn files have no "other side" content to diff against
    setLoadingFileContent(true);
    try {
      const res = await fetchVobCompareFullFile(requestId, f.filePath);
      if (res.ok && res.file) setSelectedFile(res.file);
    } catch (_) {
      // keep the lite selection on failure
    } finally {
      setLoadingFileContent(false);
    }
  };

  const diffOptions = useMemo(() => ({ whitespaceMode, ignoreComments }), [whitespaceMode, ignoreComments]);

  return (
    <>
      <div className="glass-panel rounded-2xl border border-slate-800 p-4 shrink-0 space-y-3">
        <div className="flex items-center gap-2">
          <button
            onClick={handleCompare}
            disabled={!vobsReady || comparing}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-mantis-500 hover:bg-mantis-400 text-slate-950 font-bold text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {comparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitCompareArrows className="w-4 h-4" />}
            {comparing
              ? progress?.phase === 'listing'
                ? '비교 중... (전체 파일 목록 조회 중)'
                : progress && progress.total > 0
                  ? `비교 중... (${progress.done.toLocaleString()} / ${progress.total.toLocaleString()})`
                  : '비교 중...'
              : '코드 비교 실행'}
          </button>
          <button
            onClick={handleStop}
            disabled={!comparing}
            title="비교 중지 (서버에 이미 전달된 일부 조회는 계속 진행될 수 있습니다)"
            className="shrink-0 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-sm transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            중지
          </button>
        </div>
      </div>

      <div className="relative z-0 glass-panel rounded-2xl border border-slate-800 flex-1 min-h-0 flex flex-col overflow-hidden">
        {files.length === 0 && !comparing && !compareError ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-500 p-8 text-center">
            <GitCompareArrows className="w-10 h-10 text-slate-700" />
            <p className="text-sm">"코드 비교 실행"을 눌러주세요.</p>
            <p className="text-xs max-w-md">
              CR 이력과 무관하게 두 VOB의 모든 파일을 실제로 대조합니다. 파일 수가 많으면 시간이 오래 걸릴 수 있습니다.
            </p>
          </div>
        ) : files.length === 0 && comparing ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400">
            <Loader2 className="w-8 h-8 animate-spin text-mantis-400" />
            <span className="text-sm">
              {progress?.phase === 'listing'
                ? '두 VOB의 전체 파일 목록을 조회하는 중입니다...'
                : progress && progress.total > 0
                  ? `파일 내용을 비교하는 중... (${progress.done.toLocaleString()} / ${progress.total.toLocaleString()})`
                  : '비교를 준비하는 중입니다...'}
            </span>
          </div>
        ) : files.length === 0 && compareError ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-rose-300 p-8 text-center">
            <AlertCircle className="w-8 h-8" />
            <span className="text-sm">{compareError}</span>
          </div>
        ) : (
          <>
            <div className="p-3.5 border-b border-slate-800 flex items-center gap-3 shrink-0 flex-wrap">
              <span className="text-xs font-bold text-slate-100">
                {vobA} ↔ {vobB}
              </span>
              {comparing && (
                <span className="flex items-center gap-1 text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-mono">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  진행 중
                </span>
              )}
              <span className="text-[11px] font-mono text-slate-500">상이 {files.length.toLocaleString()}개</span>
              {filesSkipped.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono">
                  {filesSkipped.length}개 조회 실패
                </span>
              )}
              <div className="relative ml-auto w-56">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={e => setFileQuery(e.target.value)}
                  placeholder="파일명 검색..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-xs font-mono outline-none focus:border-mantis-500/50"
                />
              </div>
            </div>
            <div className="px-3.5 py-2 border-b border-slate-800 shrink-0 flex items-center gap-4 text-[11px] flex-wrap">
              <label className="flex items-center gap-1.5 text-rose-300 cursor-pointer select-none">
                <input type="checkbox" checked={hideOnlyA} onChange={e => setHideOnlyA(e.target.checked)} className="accent-rose-500 cursor-pointer" />
                {vobA}에만 있는 파일 숨기기
              </label>
              <label className="flex items-center gap-1.5 text-emerald-300 cursor-pointer select-none">
                <input type="checkbox" checked={hideOnlyB} onChange={e => setHideOnlyB(e.target.checked)} className="accent-emerald-500 cursor-pointer" />
                {vobB}에만 있는 파일 숨기기
              </label>
              <div className="relative ml-auto">
                <button
                  onClick={() => setOptionsOpen(o => !o)}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-700 bg-slate-800 text-slate-200 cursor-pointer"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  비교 옵션
                </button>
                {optionsOpen && (
                  <div
                    className="absolute right-0 top-full mt-1 z-50 w-64 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-3 space-y-3"
                    onMouseLeave={() => setOptionsOpen(false)}
                  >
                    <div>
                      <div className="text-[11px] font-bold text-slate-300 mb-1.5">공백 처리</div>
                      <div className="space-y-1">
                        {([
                          ['all', '모든 공백 비교'],
                          ['leading', '앞쪽 공백 무시'],
                          ['trailing', '뒤쪽 공백 무시'],
                          ['consecutive', '연속 공백 무시'],
                          ['ignore', '모든 공백 무시']
                        ] as Array<[WhitespaceMode, string]>).map(([mode, label]) => (
                          <label key={mode} className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer select-none">
                            <input
                              type="radio"
                              name="whitespaceMode"
                              checked={whitespaceMode === mode}
                              onChange={() => setWhitespaceMode(mode)}
                              className="accent-mantis-500 cursor-pointer"
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                    </div>
                    <div className="border-t border-slate-800 pt-2 space-y-1.5">
                      <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer select-none">
                        <input type="checkbox" checked={ignoreComments} onChange={e => setIgnoreComments(e.target.checked)} className="accent-mantis-500 cursor-pointer" />
                        주석 무시
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-800/60">
              {filteredFiles.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">조건에 맞는 파일이 없습니다.</div>
              ) : (
                filteredFiles.map(f => (
                  <button
                    key={f.filePath}
                    onClick={() => handleSelectFile(f)}
                    className="w-full text-left px-4 py-2 hover:bg-slate-800/50 flex items-center gap-3 cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="text-xs font-mono text-slate-200 truncate flex-1">{f.filePath}</span>
                    {f.onlyIn && (
                      <span
                        className={`text-[10px] px-1.5 py-0.2 rounded border font-mono shrink-0 ${
                          f.onlyIn === 'a' ? 'bg-rose-900/30 border-rose-700/50 text-rose-300' : 'bg-emerald-900/30 border-emerald-700/50 text-emerald-300'
                        }`}
                      >
                        {f.onlyIn === 'a' ? vobA : vobB}에만 존재
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </div>

      {selectedFile &&
        createPortal(
          <div
            className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
            onClick={() => setSelectedFile(null)}
          >
            <div
              className="bg-slate-950 rounded-xl border border-slate-700 w-full h-full max-w-[1600px] flex flex-col overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="p-3 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <span className="text-xs font-mono text-slate-200 truncate">{selectedFile.filePath}</span>
                <button
                  onClick={() => setSelectedFile(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 p-2">
                {selectedFile.onlyIn ? (
                  <div className="flex items-center justify-center h-full text-slate-400 text-sm text-center p-8">
                    이 파일은 {selectedFile.onlyIn === 'a' ? vobA : vobB}에만 존재합니다 (반대쪽에는 파일이 없어 내용을 비교할 수 없습니다).
                  </div>
                ) : loadingFileContent ? (
                  <div className="flex items-center justify-center h-full text-slate-400 text-sm gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    파일 내용을 불러오는 중...
                  </div>
                ) : (
                  <SideBySideDiffViewer
                    leftContent={selectedFile.a.content || ''}
                    rightContent={selectedFile.b.content || ''}
                    leftTitle={vobA}
                    rightTitle={vobB}
                    diffOptions={diffOptions}
                  />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
