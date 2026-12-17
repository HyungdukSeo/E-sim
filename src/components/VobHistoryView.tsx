import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { diffLines } from 'diff';
import {
  GitBranch,
  Search,
  Loader2,
  FileCode,
  FileCode2,
  FileText,
  Terminal,
  Settings,
  Database,
  Clock,
  User,
  Tag,
  AlertCircle,
  RefreshCw,
  Download,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Layers,
  History,
  GitCommit,
  Folder,
  Copy,
  Check,
  Maximize2,
  Minimize2,
  WrapText,
  X,
  Globe,
  Binary,
  Split,
  Columns
} from 'lucide-react';
import { SideBySideDiffViewer } from './SideBySideDiffViewer';
import { MultiVersionDiffViewer } from './MultiVersionDiffViewer';
import { copyToClipboard } from '../utils/clipboard';
import { isDirectoryElement, isBinaryFile, isForcedTextFile } from '../utils/fileUtils';
import { decodeBase64WithEncoding, detectEncoding } from '../utils/encoding';


function getFileIcon(fileName: string) {
  if (isBinaryFile(fileName)) {
    return <Binary className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  }
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.c') || lower.endsWith('.cc') || lower.endsWith('.cpp')) {
    return <FileCode className="w-3.5 h-3.5 text-blue-400 shrink-0" />;
  }
  if (lower.endsWith('.h') || lower.endsWith('.hh') || lower.endsWith('.hpp')) {
    return <FileCode className="w-3.5 h-3.5 text-purple-400 shrink-0" />;
  }
  if (lower.endsWith('.sh') || lower.endsWith('.csh') || lower.endsWith('.bash')) {
    return <Terminal className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
  }
  if (lower.endsWith('.sql') || lower.includes('.tbl') || lower.includes('.db') || lower.endsWith('.dat') || lower.endsWith('.fmt')) {
    return <Database className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
  }
  if (lower.startsWith('makefile') || lower === 'makeall' || lower.endsWith('.mk')) {
    return <Settings className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
  }
  return <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
}

function formatVobSubPath(filePath: string, vobName: string) {
  if (!filePath) return { dir: '', file: '' };
  const vobIdx = vobName ? filePath.indexOf(vobName) : -1;
  let sub = vobIdx !== -1 ? filePath.slice(vobIdx + vobName.length).replace(/^\/+/, '') : filePath;
  const lastSlash = sub.lastIndexOf('/');
  if (lastSlash === -1) {
    return { dir: '', file: sub };
  }
  return {
    dir: sub.slice(0, lastSlash + 1),
    file: sub.slice(lastSlash + 1)
  };
}
import JSZip from 'jszip';
import {
  fetchVobList,
  fetchVobHistory,
  collectVobUncachedCRs,
  fetchFileVersionChain,
  fetchFileVersionsSSH,
  fetchForcedTextFiles,
  addForcedTextFile,
  removeForcedTextFile,
  fetchVobServerStatus,
  VobListItem,
  VobHistoryEntry,
  VobRelatedCR,
  FileVersionChainItem
} from '../services/api';
import { VobRelatedCrsModal } from './VobRelatedCrsModal';
import { VobServerStatusWarning } from './VobServerStatusWarning';
import { SSHConfig } from '../types/cr';

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function downloadAllVersionsZip(fileName: string, chain: FileVersionChainItem[], getDecodedContent: (v: number) => string) {
  const zip = new JSZip();
  const folder = zip.folder(`${fileName}_versions`) || zip;
  
  let infoText = `=== ClearCase File Version History ===\n`;
  infoText += `File: ${fileName}\n`;
  infoText += `Exported: ${new Date().toLocaleString()}\n`;
  infoText += `Total Versions: ${chain.length}\n\n`;

  for (const item of chain) {
    const content = getDecodedContent(item.version);
    const verName = `${fileName}.v${item.version}`;
    folder.file(verName, content);
    infoText += `Version: @@/main/${item.version}\n`;
    infoText += `File: ${verName}\n`;
    infoText += `CR: ${item.crid ? '#' + item.crid : '(No CR)'}\n`;
    infoText += `----------------------------------------\n`;
  }
  folder.file('version_summary.txt', infoText);

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileName}_all_versions.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}



// Shows the FULL version chain (0..latest) for one file
export const FileVersionChainPanel: React.FC<{
  filePath: string;
  checkinLog?: string;
  sshConfig?: SSHConfig;
  onVersionLoaded?: () => void;
}> = ({ filePath, checkinLog, sshConfig, onVersionLoaded }) => {
  const [chain, setChain] = useState<FileVersionChainItem[] | null>(null);
  const [loadingChain, setLoadingChain] = useState(true);
  const [loadingContent, setLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [contents, setContents] = useState<Record<number, { content: string; base64?: string; error?: string }>>({});
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [globalEncoding, setGlobalEncoding] = useState<string>('euc-kr');
  const [columnEncodings, setColumnEncodings] = useState<Record<number, string>>({});
  const [isZipping, setIsZipping] = useState(false);

  // View mode: 'side-by-side' (Beyond Compare style, default) vs 'strip' (All versions columns)
  const [viewMode, setViewMode] = useState<'side-by-side' | 'strip'>('side-by-side');
  const [leftVersion, setLeftVersion] = useState<number | null>(null);
  const [rightVersion, setRightVersion] = useState<number | null>(null);

  const inlineScrollRef = useRef<HTMLDivElement>(null);
  const modalScrollRef = useRef<HTMLDivElement>(null);

  const handleScroll = (ref: React.RefObject<HTMLDivElement | null>, direction: 'left' | 'right') => {
    if (!ref.current) return;
    const amount = direction === 'left' ? -420 : 420;
    ref.current.scrollBy({ left: amount, behavior: 'smooth' });
  };

  const getDecodedContent = (version: number) => {
    const raw = contents[version];
    if (!raw) return '';
    const enc = columnEncodings[version] || globalEncoding;
    return raw.base64 ? decodeBase64WithEncoding(raw.base64, raw.content, enc) : raw.content;
  };

  const fileName = filePath.split('/').pop() || filePath;

  const formatVersionSubtitle = (item: FileVersionChainItem | undefined) => {
    if (!item) return undefined;
    const date = item.dateSubmitted || item.lastUpdated;
    // viewTag (the ClearCase workspace actually stamped on this checkin
    // line, e.g. "hyungduk_view") rather than reporter — reporter is who
    // filed the Mantis CR, not necessarily who ran this exact checkin.
    const parts = [item.viewTag, date].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
  };

  const handleDownloadZip = async () => {
    if (!chain || chain.length === 0 || isZipping) return;
    try {
      setIsZipping(true);
      await downloadAllVersionsZip(fileName, chain, getDecodedContent);
    } catch (err) {
      console.error('Failed to create zip', err);
      alert('ZIP 파일 생성 중 오류가 발생했습니다.');
    } finally {
      setIsZipping(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingChain(true);
    fetchFileVersionChain(filePath, checkinLog, sshConfig)
      .then(res => {
        if (!cancelled && res.ok && res.chain) {
          setChain(res.chain);
          if (res.chain.length > 1) {
            setLeftVersion(res.chain[res.chain.length - 2].version);
            setRightVersion(res.chain[res.chain.length - 1].version);
          } else if (res.chain.length === 1) {
            setLeftVersion(res.chain[0].version);
            setRightVersion(res.chain[0].version);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChain(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  useEffect(() => {
    if (!chain || chain.length === 0) return;
    let cancelled = false;
    setLoadingContent(true);
    setContentError(null);
    const versions = chain.map(c => c.version);
    fetchFileVersionsSSH(sshConfig, undefined, filePath, checkinLog, versions)
      .then(res => {
        if (cancelled) return;
        if (res.ok) {
          const next: Record<number, { content: string; base64?: string }> = {};
          let hasAny = false;
          for (const r of res.results || []) {
            next[r.version] = { content: r.content, base64: r.base64 };
            if (r.content || r.base64) hasAny = true;
          }
          setContents(next);
          // Auto-pick each version's encoding from its own bytes rather than
          // leaving every column on the single global default — a file that
          // moved from EUC-KR to UTF-8 partway through its history (or vice
          // versa) needs a per-version answer, not one encoding for the
          // whole chain. Only fills in versions the user hasn't already
          // overridden via the per-column dropdown, so a manual choice made
          // before this chain reloads (e.g. re-opening the same file) survives.
          setColumnEncodings(prev => {
            const merged = { ...prev };
            for (const r of res.results || []) {
              if (merged[r.version] === undefined) {
                merged[r.version] = detectEncoding(r.base64);
              }
            }
            return merged;
          });
          if (hasAny && onVersionLoaded) {
            onVersionLoaded();
          }
        } else {
          setContentError('버전 내용을 불러오지 못했습니다.');
        }
      })
      .catch(err => {
        if (!cancelled) setContentError(err.response?.data?.error || err.message || '버전 조회 실패');
      })
      .finally(() => {
        if (!cancelled) setLoadingContent(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, filePath]);

  // Handle ESC to close modal
  useEffect(() => {
    if (!isModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen]);

  if (loadingChain) {
    return (
      <div className="p-4 flex items-center gap-2 text-slate-500 text-xs">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        버전 이력 확인 중...
      </div>
    );
  }
  if (!chain || chain.length === 0) {
    return <div className="p-4 text-xs text-slate-500">이 파일의 버전 이력을 찾을 수 없습니다.</div>;
  }

  const currentLeft = leftVersion !== null ? leftVersion : (chain.length > 1 ? chain[chain.length - 2].version : 0);
  const currentRight = rightVersion !== null ? rightVersion : (chain.length > 0 ? chain[chain.length - 1].version : 0);
  const leftItem = chain.find(c => c.version === currentLeft);
  const rightItem = chain.find(c => c.version === currentRight);
  const leftDecoded = getDecodedContent(currentLeft);
  const rightDecoded = getDecodedContent(currentRight);

  const handleSwap = () => {
    setLeftVersion(currentRight);
    setRightVersion(currentLeft);
  };

  // Per-pane encoding badge for the 2-Way view: shows the auto-detected (or
  // manually overridden) encoding for THIS SPECIFIC version, since the two
  // panes can legitimately be on different encodings (a file that switched
  // from EUC-KR to UTF-8 partway through its history). Doubles as a
  // dropdown so a wrong auto-detection — rare, but possible for short or
  // ambiguous byte sequences — can be corrected per-pane without touching
  // the other side.
  const renderEncodingBadge = (version: number, colorClass: string) => {
    const enc = columnEncodings[version] || globalEncoding;
    return (
      <select
        value={enc}
        onChange={e => setColumnEncodings(prev => ({ ...prev, [version]: e.target.value }))}
        className={`text-[9px] font-mono px-1 py-0.2 rounded border bg-transparent outline-none cursor-pointer shrink-0 ${colorClass}`}
        title={`v${version} 인코딩 (자동 판별됨 — 깨져 보이면 직접 변경하세요)`}
      >
        <option value="euc-kr" className="bg-slate-900 text-slate-200">EUC-KR</option>
        <option value="utf-8" className="bg-slate-900 text-slate-200">UTF-8</option>
        <option value="windows-949" className="bg-slate-900 text-slate-200">CP949</option>
        <option value="iso-8859-1" className="bg-slate-900 text-slate-200">Latin-1</option>
      </select>
    );
  };

  // Render navigation toolbar (Step timeline & Dropdown)
  const renderStepNavigation = () => {
    if (chain.length <= 1) return null;

    return (
      <div className="px-3 py-1.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2 text-xs shrink-0 overflow-x-auto select-none">
        {/* Step chips */}
        <div className="flex items-center gap-1 shrink-0 overflow-x-auto">
          <span className="text-[10px] text-slate-400 font-sans mr-1">단계별 비교:</span>
          {chain.slice(1).map((item, idx) => {
            const prevV = chain[idx].version;
            const curV = item.version;
            const isSelected = currentLeft === prevV && currentRight === curV;
            return (
              <button
                key={curV}
                onClick={() => {
                  setLeftVersion(prevV);
                  setRightVersion(curV);
                }}
                className={`px-2 py-0.5 rounded text-[10px] font-mono transition-all cursor-pointer border ${
                  isSelected
                    ? 'bg-mantis-500/25 text-mantis-300 border-mantis-500/50 shadow-sm font-bold'
                    : 'bg-slate-950/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border-slate-800'
                }`}
                title={`@@/main/${prevV} 와 @@/main/${curV} 비교`}
              >
                v{prevV} → v{curV}
              </button>
            );
          })}
        </div>

        {/* Dropdown pickers */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto font-mono text-[10px]">
          <span className="text-slate-500">좌:</span>
          <select
            value={currentLeft}
            onChange={e => setLeftVersion(Number(e.target.value))}
            className="bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-slate-200 outline-none cursor-pointer"
          >
            {chain.map(c => (
              <option key={c.version} value={c.version} className="bg-slate-900 text-slate-200">
                v{c.version} {c.crid ? `(#${c.crid})` : ''}
              </option>
            ))}
          </select>

          <span className="text-slate-500">우:</span>
          <select
            value={currentRight}
            onChange={e => setRightVersion(Number(e.target.value))}
            className="bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-slate-200 outline-none cursor-pointer"
          >
            {chain.map(c => (
              <option key={c.version} value={c.version} className="bg-slate-900 text-slate-200">
                v{c.version} {c.crid ? `(#${c.crid})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="space-y-1.5 bg-slate-950/40 rounded-xl border border-slate-800/80 overflow-hidden flex flex-col">
        {/* Header toolbar */}
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-300 px-3 pt-2.5 pb-1">
          <div className="flex items-center gap-2 truncate min-w-0">
            <History className="w-3.5 h-3.5 text-mantis-400 shrink-0" />
            <span className="truncate">전체 버전 이력 ({chain[0].version} ~ {chain[chain.length - 1].version})</span>

            {/* View Mode Switcher */}
            <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] ml-2 shrink-0">
              <button
                onClick={() => setViewMode('side-by-side')}
                className={`flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer transition-colors ${
                  viewMode === 'side-by-side'
                    ? 'bg-mantis-500/20 text-mantis-300 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Beyond Compare 스타일 전문 2-Way 분할 비교"
              >
                <Split className="w-3 h-3" />
                <span>2-Way 비교</span>
              </button>
              <button
                onClick={() => setViewMode('strip')}
                className={`flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer transition-colors ${
                  viewMode === 'strip'
                    ? 'bg-mantis-500/20 text-mantis-300 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="모든 버전을 가로 컬럼으로 모아보기"
              >
                <Columns className="w-3 h-3" />
                <span>전체 나열</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Global Encoding Selector */}
            <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 text-[10px]">
              <Globe className="w-3 h-3 text-mantis-400 shrink-0" />
              <select
                value={globalEncoding}
                onChange={e => {
                  const enc = e.target.value;
                  setGlobalEncoding(enc);
                  setColumnEncodings({});
                }}
                className="bg-transparent text-slate-200 outline-none cursor-pointer text-[10px] font-mono"
                title="전체 버전 인코딩 일괄 변경"
              >
                <option value="euc-kr" className="bg-slate-900 text-slate-200">EUC-KR</option>
                <option value="utf-8" className="bg-slate-900 text-slate-200">UTF-8</option>
                <option value="windows-949" className="bg-slate-900 text-slate-200">CP949</option>
                <option value="iso-8859-1" className="bg-slate-900 text-slate-200">Latin-1</option>
              </select>
            </div>

            {/* Wrap toggle */}
            <button
              onClick={() => setWrapLines(prev => !prev)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-sans transition-colors cursor-pointer border ${
                wrapLines
                  ? 'bg-mantis-500/20 text-mantis-300 border-mantis-500/40'
                  : 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-800'
              }`}
              title="줄바꿈 토글 (ON: 긴 줄 가로 스크롤 방지)"
            >
              <WrapText className="w-3 h-3" />
              <span>{wrapLines ? '줄바꿈 켜짐' : '줄바꿈'}</span>
            </button>

            {/* Download All Versions ZIP */}
            <button
              onClick={handleDownloadZip}
              disabled={isZipping || loadingContent}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-mantis-300 border border-slate-800 text-[10px] font-sans transition-colors cursor-pointer disabled:opacity-50"
              title="모든 버전을 ZIP 파일로 한 번에 다운로드"
            >
              {isZipping ? <Loader2 className="w-3 h-3 animate-spin text-mantis-400" /> : <Download className="w-3 h-3 text-mantis-400" />}
              <span>ZIP 다운로드</span>
            </button>

            {/* Scroll navigation buttons (Strip mode only) */}
            {viewMode === 'strip' && (
              <div className="flex items-center rounded-lg bg-slate-900 border border-slate-800 overflow-hidden">
                <button
                  onClick={() => handleScroll(inlineScrollRef, 'left')}
                  className="p-1 hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                  title="이전 버전으로 가로 스크롤"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <div className="w-[1px] h-3 bg-slate-800" />
                <button
                  onClick={() => handleScroll(inlineScrollRef, 'right')}
                  className="p-1 hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                  title="다음 버전으로 가로 스크롤"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Fullscreen Modal button */}
            <button
              onClick={() => setIsModalOpen(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-mantis-400 hover:text-mantis-300 border border-slate-700 text-[10px] font-sans transition-all cursor-pointer shadow-sm"
              title="화면 가득 채워 크게 보기"
            >
              <Maximize2 className="w-3 h-3" />
              <span>크게 보기</span>
            </button>
          </div>
        </div>

        {/* Step Navigation in 2-Way mode */}
        {viewMode === 'side-by-side' && renderStepNavigation()}

        {loadingContent ? (
          <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-mantis-400" />
            <span className="text-xs">ClearCase에서 {chain.length}개 버전을 병렬로 읽어오는 중...</span>
          </div>
        ) : contentError ? (
          <div className="p-3 mx-3 mb-3 rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[11px] flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {contentError}
          </div>
        ) : viewMode === 'side-by-side' ? (
          <div className="p-2 h-[500px]">
            <SideBySideDiffViewer
              leftContent={leftDecoded}
              rightContent={rightDecoded}
              leftTitle={`@@/main/${currentLeft}`}
              rightTitle={`@@/main/${currentRight}`}
              leftSubtitle={formatVersionSubtitle(leftItem)}
              rightSubtitle={formatVersionSubtitle(rightItem)}
              leftCrid={leftItem?.crid}
              rightCrid={rightItem?.crid}
              leftEncodingBadge={renderEncodingBadge(currentLeft, 'border-rose-700/50 text-rose-300')}
              rightEncodingBadge={renderEncodingBadge(currentRight, 'border-emerald-700/50 text-emerald-300')}
              wrapLines={wrapLines}
              onDownloadLeft={() => downloadTextFile(`${fileName}.v${currentLeft}`, leftDecoded)}
              onDownloadRight={() => downloadTextFile(`${fileName}.v${currentRight}`, rightDecoded)}
              onSwap={handleSwap}
            />
          </div>
        ) : (
          <div className="p-2 h-[500px]">
            <MultiVersionDiffViewer
              versions={chain}
              fileName={fileName}
              getDecodedContent={getDecodedContent}
              wrapLines={wrapLines}
              columnEncodings={columnEncodings}
              onColumnEncodingChange={(v, enc) => {
                setColumnEncodings(prev => ({ ...prev, [v]: enc }));
              }}
              onDownloadVersion={v => {
                downloadTextFile(`${fileName}.v${v}`, getDecodedContent(v));
              }}
              scrollRef={inlineScrollRef}
            />
          </div>
        )}
      </div>

      {/* Full-Screen Modal for Version Compare */}
      {isModalOpen &&
        createPortal(
          // z-[70]: this component can be rendered from INSIDE another
          // already-open modal (e.g. VobCompareView's "버전 이력" popup at
          // z-[60]) — since this uses its own createPortal to document.body,
          // it lands as a DOM sibling of that outer modal, not a child, so a
          // lower z-index here would render BEHIND it and silently eat every
          // click on this "크게 보기" fullscreen view.
          <div className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-md flex items-center justify-center p-1 sm:p-2 animate-in fade-in duration-200">
            <div className="w-[99.5vw] h-[98vh] max-w-none rounded-xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden">
              {/* Modal Header */}
              <div className="p-3 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-1.5 rounded-lg bg-mantis-500/15 border border-mantis-500/30 text-mantis-400 shrink-0">
                    <History className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold font-mono text-slate-100 truncate">{fileName}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 font-mono">
                        전체 버전 {chain[0].version} ~ {chain[chain.length - 1].version} ({chain.length}개)
                      </span>

                      {/* Modal Mode Switcher */}
                      <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs ml-2">
                        <button
                          onClick={() => setViewMode('side-by-side')}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded cursor-pointer transition-colors ${
                            viewMode === 'side-by-side'
                              ? 'bg-mantis-500/20 text-mantis-300 font-bold'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <Split className="w-3.5 h-3.5" />
                          <span>2-Way 분할 비교</span>
                        </button>
                        <button
                          onClick={() => setViewMode('strip')}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded cursor-pointer transition-colors ${
                            viewMode === 'strip'
                              ? 'bg-mantis-500/20 text-mantis-300 font-bold'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <Columns className="w-3.5 h-3.5" />
                          <span>전체 나열</span>
                        </button>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate" title={filePath}>
                      {filePath}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {/* Download All Versions ZIP in Modal */}
                  <button
                    onClick={handleDownloadZip}
                    disabled={isZipping || loadingContent}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-mantis-600/20 hover:bg-mantis-600/30 text-mantis-300 border border-mantis-500/40 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 shadow-sm"
                    title="모든 버전을 ZIP 파일로 한 번에 다운로드"
                  >
                    {isZipping ? <Loader2 className="w-3.5 h-3.5 animate-spin text-mantis-400" /> : <Download className="w-3.5 h-3.5" />}
                    <span>전체 버전 다운로드 (ZIP)</span>
                  </button>

                  {/* Global Encoding in Modal */}
                  <div className="flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1 text-xs">
                    <Globe className="w-3.5 h-3.5 text-mantis-400 shrink-0" />
                    <span className="text-slate-400 font-sans text-xs">인코딩:</span>
                    <select
                      value={globalEncoding}
                      onChange={e => {
                        const enc = e.target.value;
                        setGlobalEncoding(enc);
                        setColumnEncodings({});
                      }}
                      className="bg-transparent text-slate-200 outline-none cursor-pointer text-xs font-mono font-semibold"
                      title="모든 버전 인코딩 일괄 변경"
                    >
                      <option value="euc-kr" className="bg-slate-900 text-slate-200">EUC-KR (기본)</option>
                      <option value="utf-8" className="bg-slate-900 text-slate-200">UTF-8</option>
                      <option value="windows-949" className="bg-slate-900 text-slate-200">CP949</option>
                      <option value="iso-8859-1" className="bg-slate-900 text-slate-200">Latin-1</option>
                    </select>
                  </div>

                  {/* Wrap Lines Toggle */}
                  <button
                    onClick={() => setWrapLines(prev => !prev)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer border ${
                      wrapLines
                        ? 'bg-mantis-500/20 text-mantis-300 border-mantis-500/40'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                    }`}
                  >
                    <WrapText className="w-3.5 h-3.5" />
                    <span>{wrapLines ? '줄바꿈 해제' : '코드 줄바꿈'}</span>
                  </button>

                  {/* Horizontal navigation buttons (Strip mode only) */}
                  {viewMode === 'strip' && (
                    <div className="flex items-center rounded-lg bg-slate-800 border border-slate-700 overflow-hidden">
                      <button
                        onClick={() => handleScroll(modalScrollRef, 'left')}
                        className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer text-xs font-mono"
                        title="이전 버전 컬럼으로 스크롤"
                      >
                        <ChevronLeft className="w-4 h-4" />
                        <span>이전</span>
                      </button>
                      <div className="w-[1px] h-4 bg-slate-700" />
                      <button
                        onClick={() => handleScroll(modalScrollRef, 'right')}
                        className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer text-xs font-mono"
                        title="다음 버전 컬럼으로 스크롤"
                      >
                        <span>다음</span>
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {/* Close button */}
                  <button
                    onClick={() => setIsModalOpen(false)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 transition-colors cursor-pointer ml-1"
                    title="닫기 (ESC)"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Step Navigation in Modal (2-Way mode) */}
              {viewMode === 'side-by-side' && renderStepNavigation()}

              {/* Modal Body */}
              <div className="flex-1 overflow-hidden relative flex flex-col bg-slate-950">
                {loadingContent ? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400">
                    <Loader2 className="w-8 h-8 animate-spin text-mantis-400" />
                    <span className="text-sm">버전 소스코드를 불러오는 중입니다...</span>
                  </div>
                ) : contentError ? (
                  <div className="p-6 m-4 rounded-xl bg-rose-950/40 border border-rose-800 text-rose-300 text-sm flex items-center gap-2">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span>{contentError}</span>
                  </div>
                ) : viewMode === 'side-by-side' ? (
                  <div className="flex-1 p-2 min-h-0">
                    <SideBySideDiffViewer
                      leftContent={leftDecoded}
                      rightContent={rightDecoded}
                      leftTitle={`@@/main/${currentLeft}`}
                      rightTitle={`@@/main/${currentRight}`}
                      leftSubtitle={formatVersionSubtitle(leftItem)}
                      rightSubtitle={formatVersionSubtitle(rightItem)}
                      leftCrid={leftItem?.crid}
                      rightCrid={rightItem?.crid}
                      leftEncodingBadge={renderEncodingBadge(currentLeft, 'border-rose-700/50 text-rose-300')}
                      rightEncodingBadge={renderEncodingBadge(currentRight, 'border-emerald-700/50 text-emerald-300')}
                      wrapLines={wrapLines}
                      onDownloadLeft={() => downloadTextFile(`${fileName}.v${currentLeft}`, leftDecoded)}
                      onDownloadRight={() => downloadTextFile(`${fileName}.v${currentRight}`, rightDecoded)}
                      onSwap={handleSwap}
                    />
                  </div>
                ) : (
                  <div className="flex-1 p-2 min-h-0">
                    <MultiVersionDiffViewer
                      versions={chain}
                      fileName={fileName}
                      getDecodedContent={getDecodedContent}
                      wrapLines={wrapLines}
                      columnEncodings={columnEncodings}
                      onColumnEncodingChange={(v, enc) => {
                        setColumnEncodings(prev => ({ ...prev, [v]: enc }));
                      }}
                      onDownloadVersion={v => {
                        downloadTextFile(`${fileName}.v${v}`, getDecodedContent(v));
                      }}
                      scrollRef={modalScrollRef}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

const VobListPanel: React.FC<{
  vobs: VobListItem[];
  loading: boolean;
  onSelect: (vob: string) => void;
}> = ({ vobs, loading, onSelect }) => {
  const title = 'VOB 목록';
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return vobs;
    return vobs.filter(v => v.vob.toLowerCase().includes(q));
  }, [vobs, query]);

  return (
    <div className="glass-panel rounded-2xl border border-slate-800 flex flex-col h-full overflow-hidden">
      <div className="p-4 border-b border-slate-800 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
          <GitBranch className="w-4 h-4 text-mantis-400" />
          <span>{title}</span>
          <span className="text-[11px] font-mono text-slate-500">({vobs.length.toLocaleString()}개)</span>
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="VOB 이름 검색... (예: POTS_KT)"
            className="w-full pl-8 pr-3 py-2 bg-slate-950 text-slate-200 rounded-xl border border-slate-800 text-xs font-mono outline-none focus:border-mantis-500/50"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading ? (
          <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">VOB 목록 불러오는 중...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-xs">일치하는 VOB가 없습니다.</div>
        ) : (
          filtered.map(v => (
            <button
              key={v.vob}
              onClick={() => onSelect(v.vob)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl hover:bg-slate-800/60 border border-transparent hover:border-slate-700 transition-all text-left cursor-pointer"
            >
              <span className="text-xs font-mono text-slate-200 truncate">{v.vob}</span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-mantis-500/15 text-mantis-400 border border-mantis-500/25 font-mono">
                  {v.crCount.toLocaleString()} CR
                </span>
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 font-mono">
                  {v.fileCount.toLocaleString()} 파일
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
};

interface VobHistoryViewProps {
  onSelectCR?: (crid: string) => void;
  sshConfig?: SSHConfig;
  initialVob?: string | null;
}

export const VobHistoryView: React.FC<VobHistoryViewProps> = ({ onSelectCR, sshConfig, initialVob }) => {
  const [vobs, setVobs] = useState<VobListItem[]>([]);
  const [loadingVobs, setLoadingVobs] = useState(true);
  const [selectedVob, setSelectedVob] = useState<string | null>(initialVob || null);

  const [history, setHistory] = useState<{
    totalCrs: number;
    cachedCrs: number;
    uncachedCrids: string[];
    partiallyCachedCrids: string[];
    relatedCrs?: VobRelatedCR[];
    entries: VobHistoryEntry[];
  } | null>(null);
  const [isRelatedCrsOpen, setIsRelatedCrsOpen] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [fileQuery, setFileQuery] = useState('');
  // CR checklist filter — unlike the "관련 CR N건" card-popup button above
  // (kept as-is, just a browsing/reference view), unchecking a CR here
  // immediately narrows the timeline list below to exclude its entries,
  // client-side against the already-fetched history (no server round-trip).
  const [uncheckedCrids, setUncheckedCrids] = useState<Set<string>>(new Set());
  const [crFilterOpen, setCrFilterOpen] = useState(false);
  const [crFilterQuery, setCrFilterQuery] = useState('');
  // Date-range filter — opt-in via its own checkbox (unchecked = inactive,
  // every entry passes regardless of date) rather than always-on, since a
  // VOB's full history is exactly what this view normally shows; defaults
  // to today..today per the user's own request, not an all-time range,
  // so turning it on narrows down to "today's changes" immediately rather
  // than showing everything until the user picks dates.
  const [dateFilterEnabled, setDateFilterEnabled] = useState(false);
  const todayStr = useMemo(() => {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }, []);
  const [dateFrom, setDateFrom] = useState(todayStr);
  const [dateTo, setDateTo] = useState(todayStr);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [isCollecting, setIsCollecting] = useState(false);
  const [collectMessage, setCollectMessage] = useState<string | null>(null);
  const [retryingCrid, setRetryingCrid] = useState<string | null>(null);
  const [copiedFilePath, setCopiedFilePath] = useState<string | null>(null);
  const [resolvedFiles, setResolvedFiles] = useState<Set<string>>(new Set());
  const [forcedTextFiles, setForcedTextFiles] = useState<Set<string>>(new Set());
  const [forcingFilePath, setForcingFilePath] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchForcedTextFiles()
      .then(files => {
        if (!cancelled && Array.isArray(files)) {
          setForcedTextFiles(new Set(files.map(s => s.toLowerCase())));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const handleToggleForceText = async (entry: VobHistoryEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    const isCurrentlyForced = isForcedTextFile(entry.fileName, entry.filePath, forcedTextFiles);
    setForcingFilePath(entry.filePath);
    try {
      if (isCurrentlyForced) {
        const updated = await removeForcedTextFile(entry.filePath, entry.fileName);
        setForcedTextFiles(new Set(updated.map(s => s.toLowerCase())));
        setCollectMessage(`'${entry.fileName}' 파일의 강제 수집 설정을 해제했습니다.`);
      } else {
        const updated = await addForcedTextFile(entry.filePath, entry.fileName, entry.crid);
        setForcedTextFiles(new Set(updated.map(s => s.toLowerCase())));

        // Priority queue collection for this CR/file
        if (selectedVob && entry.crid) {
          collectVobUncachedCRs(selectedVob, [entry.crid], entry.filePath).catch(() => {});
          setCollectMessage(`'${entry.fileName}'을(를) 강제 수집 대상에 포함했습니다. 앞으로 모든 수집 시 해당 파일이 정상 수집됩니다.`);
        } else {
          setCollectMessage(`'${entry.fileName}'을(를) 강제 수집 대상에 포함했습니다.`);
        }
      }
    } catch (err: any) {
      alert(`강제 수집 설정 변경 실패: ${err.message || '오류 발생'}`);
    } finally {
      setForcingFilePath(null);
    }
  };

  useEffect(() => {
    if (initialVob) {
      // Routed in from elsewhere (e.g. VOB 계통도's handoff) — goes through
      // the same down-server confirm as a direct pick from the list below,
      // so arriving here via a different screen doesn't skip the warning.
      handleSelectVob(initialVob);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVob]);

  useEffect(() => {
    let cancelled = false;
    setLoadingVobs(true);
    fetchVobList()
      .then(res => {
        if (!cancelled && res.ok) setVobs(res.vobs);
      })
      .finally(() => {
        if (!cancelled) setLoadingVobs(false);
      });
    return () => { cancelled = true; };
  }, []);

  const loadHistory = (vob: string) => {
    setLoadingHistory(true);
    setExpandedIdx(null);
    setCollectMessage(null);
    fetchVobHistory(vob)
      .then(res => {
        if (res.ok) {
          setHistory({
            totalCrs: res.totalCrs,
            cachedCrs: res.cachedCrs,
            uncachedCrids: res.uncachedCrids,
            partiallyCachedCrids: res.partiallyCachedCrids || [],
            relatedCrs: res.relatedCrs || [],
            entries: res.entries
          });
        } else {
          setHistory(null);
          setCollectMessage(`이력 로딩 실패: ${(res as any).error || '서버 응답 오류'}`);
        }
      })
      .catch(err => {
        console.error('Failed to load VOB history:', err);
        setHistory(null);
        setCollectMessage(`이력 로딩 실패: ${err.response?.data?.error || err.message || '서버 오류'}`);
      })
      .finally(() => setLoadingHistory(false));
  };

  const handleSelectVob = async (vob: string) => {
    // The server this VOB resolves to may be unreachable — ClearCase calls
    // for it would then hang until each one's own timeout instead of
    // erroring out loudly, so warn BEFORE kicking off the fetch rather than
    // leaving the user staring at a stuck "불러오는 중..." spinner with no
    // indication why. Still a non-blocking confirm, not a hard block, since
    // cached/already-collected data may still display fine.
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
    setHistory(null);
    // A CR unchecked for the PREVIOUS VOB must not silently carry over —
    // crids are global, so the same id could coincidentally reappear here.
    setUncheckedCrids(new Set());
    loadHistory(vob);
  };

  const handleCollectUncached = async () => {
    if (!selectedVob || !history) return;
    const targets = Array.from(new Set([...history.uncachedCrids, ...history.partiallyCachedCrids]));
    setIsCollecting(true);
    setCollectMessage(null);
    try {
      // The server now responds immediately ({ accepted: true }) and runs the
      // actual audit (live Mantis scrape of up to 15 CRs, DB save, cache
      // reconciliation) in the background — it used to await all of that
      // before replying, which could leave this button spinning for a long
      // time (or indefinitely) whenever the Mantis server/network was slow.
      const res = await collectVobUncachedCRs(selectedVob, targets);
      if (res.ok) {
        setCollectMessage(
          `점검 및 우선 수집 요청을 등록했습니다. 누락된 체크인 파일을 확인하고 백그라운드에서 수집합니다 — 잠시 후 타임라인이 자동으로 갱신됩니다.`
        );
        // Give the background audit a moment to finish (checkinLog re-parse +
        // live Mantis scrape + DB save) before reloading, then reload again
        // shortly after in case collection is still catching up.
        setTimeout(() => loadHistory(selectedVob), 4000);
      }
    } catch (err: any) {
      setCollectMessage(`요청 실패: ${err.message}`);
    } finally {
      setIsCollecting(false);
    }
  };

  // Distinct CRs appearing in this VOB's timeline, with how many entries
  // (files) each accounts for — backs the CR checklist filter's dropdown so
  // unchecking one reads as "exclude every change this CR made" rather than
  // the user having to know crids up front.
  const cridCounts = useMemo(() => {
    if (!history) return [];
    const counts = new Map<string, number>();
    for (const e of history.entries || []) {
      if (e.isDirectory || isDirectoryElement(e.fileName, e.filePath, e.unifiedDiff)) continue;
      counts.set(e.crid, (counts.get(e.crid) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [history]);

  const toggleCrid = (crid: string) => {
    setUncheckedCrids(prev => {
      const next = new Set(prev);
      if (next.has(crid)) next.delete(crid);
      else next.add(crid);
      return next;
    });
  };

  const filteredCridCounts = useMemo(() => {
    const q = crFilterQuery.trim().toLowerCase();
    if (!q) return cridCounts;
    return cridCounts.filter(([crid]) => crid.toLowerCase().includes(q));
  }, [cridCounts, crFilterQuery]);

  // Uncheck/check only the CRs currently visible under the search above, so
  // "전체 해제" on a filtered list doesn't silently also hide CRs the user
  // can't even see right now.
  const uncheckAllFilteredCrids = () => {
    setUncheckedCrids(prev => {
      const next = new Set(prev);
      for (const [crid] of filteredCridCounts) next.add(crid);
      return next;
    });
  };
  const checkAllFilteredCrids = () => {
    setUncheckedCrids(prev => {
      const next = new Set(prev);
      for (const [crid] of filteredCridCounts) next.delete(crid);
      return next;
    });
  };

  const filteredEntries = useMemo(() => {
    if (!history) return [];
    // Completely exclude ClearCase directory elements and branch pseudo-elements from timeline list
    let entries = (history.entries || []).filter(
      e => !e.isDirectory && !isDirectoryElement(e.fileName, e.filePath, e.unifiedDiff)
    );
    if (uncheckedCrids.size > 0) {
      entries = entries.filter(e => !uncheckedCrids.has(e.crid));
    }
    if (dateFilterEnabled) {
      // dateSubmitted/lastUpdated are plain "YYYY-MM-DD" (or that prefix
      // followed by a time) strings, so a lexicographic compare against
      // the "YYYY-MM-DD" range bounds is equivalent to a real date compare
      // without needing to parse either side into a Date.
      entries = entries.filter(e => {
        const d = (e.dateSubmitted || e.lastUpdated || '').slice(0, 10);
        if (!d) return false;
        return d >= dateFrom && d <= dateTo;
      });
    }
    const q = fileQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      e =>
        e.fileName.toLowerCase().includes(q) ||
        e.crid.toLowerCase().includes(q) ||
        e.summary.toLowerCase().includes(q)
    );
  }, [history, fileQuery, uncheckedCrids, dateFilterEnabled, dateFrom, dateTo]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 h-[calc(100vh-180px)]">
      {/* Left: VOB list (hidden on mobile once a VOB is selected) */}
      <div className={selectedVob ? 'hidden lg:block' : ''}>
        <VobListPanel vobs={vobs} loading={loadingVobs} onSelect={handleSelectVob} />
      </div>

      {/* Right: History timeline for the selected VOB */}
      <div className="glass-panel rounded-2xl border border-slate-800 flex flex-col overflow-hidden">
        {!selectedVob ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-500 p-8">
            <Layers className="w-10 h-10 text-slate-700" />
            <p className="text-sm font-medium">왼쪽에서 VOB를 선택하면</p>
            <p className="text-xs">CR 번호와 무관하게 해당 VOB의 코드 변경 흐름을 시간순으로 확인할 수 있습니다.</p>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="p-4 border-b border-slate-800 space-y-3 shrink-0">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSelectedVob(null)}
                  className="lg:hidden p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <GitBranch className="w-4 h-4 text-mantis-400 shrink-0" />
                <h2 className="text-sm font-bold text-slate-100 font-mono truncate">{selectedVob}</h2>
                <button
                  onClick={() => loadHistory(selectedVob)}
                  disabled={loadingHistory}
                  className="ml-auto p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
                  title="새로고침"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin text-mantis-400' : ''}`} />
                </button>
              </div>

              <VobServerStatusWarning vob={selectedVob} />

              {history && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <button
                    onClick={() => setIsRelatedCrsOpen(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mantis-500/15 hover:bg-mantis-500/25 border border-mantis-500/30 hover:border-mantis-500/50 text-mantis-400 font-mono font-semibold transition-all cursor-pointer group shadow-sm hover:scale-[1.02]"
                    title="이 VOB와 관련된 전체 CR 카드 목록 팝업 열기"
                  >
                    <FileText className="w-3.5 h-3.5 text-mantis-400 group-hover:scale-110 transition-transform" />
                    <span>관련 CR {history.totalCrs.toLocaleString()}건</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-mantis-500/25 text-mantis-300 font-sans font-medium flex items-center gap-0.5">
                      목록 보기 ↗
                    </span>
                  </button>
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-mono">
                    수집됨 {history.cachedCrs.toLocaleString()}건
                  </span>
                  {history.uncachedCrids.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400 font-mono">
                      아직 수집 안됨 {history.uncachedCrids.length.toLocaleString()}건
                    </span>
                  )}
                  {history.partiallyCachedCrids.length > 0 && (
                    <span
                      className="px-2 py-0.5 rounded-md bg-orange-500/15 border border-orange-500/30 text-orange-400 font-mono"
                      title="이 CR이 실제로 가진 파일 수보다 캐시된 파일 수가 적어, 화면에 안 보이는 파일이 있을 수 있습니다."
                    >
                      일부만 수집됨 {history.partiallyCachedCrids.length.toLocaleString()}건
                    </span>
                  )}
                  {forcedTextFiles.size > 0 && (
                    <span
                      className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono flex items-center gap-1"
                      title="바이너리 확장자이지만 스크립트로 강제 수집 등록된 파일 수"
                    >
                      <FileCode2 className="w-3 h-3 text-cyan-400" />
                      강제 수집 파일 {forcedTextFiles.size}개
                    </span>
                  )}
                  <button
                    onClick={handleCollectUncached}
                    disabled={isCollecting}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 font-medium transition-colors cursor-pointer"
                    title="Mantis 실시간 체크인 및 누락/미수집 파일을 점검하고 최우선순위로 수집합니다"
                  >
                    <Download className={`w-3 h-3 ${isCollecting ? 'animate-spin' : ''}`} />
                    {history.uncachedCrids.length > 0 || history.partiallyCachedCrids.length > 0
                      ? '미수집·부분수집분 우선 수집 요청'
                      : '누락 파일 점검 및 수집'}
                  </button>
                </div>
              )}

              {collectMessage && (
                <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <AlertCircle className="w-3 h-3 text-amber-400 shrink-0" />
                  {collectMessage}
                </p>
              )}

              {history && history.entries.length > 0 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={fileQuery}
                    onChange={e => setFileQuery(e.target.value)}
                    placeholder="파일명, CR 번호, 제목으로 필터..."
                    className="w-full pl-8 pr-3 py-1.5 bg-slate-950 text-slate-200 rounded-xl border border-slate-800 text-xs font-mono outline-none focus:border-mantis-500/50"
                  />
                </div>
              )}

              {history && history.entries.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {cridCounts.length > 0 && (
                    <div className="relative">
                      <button
                        onClick={() => setCrFilterOpen(o => !o)}
                        className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 font-mono cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5 text-mantis-400" />
                        CR 필터
                        {uncheckedCrids.size > 0 && (
                          <span className="px-1 rounded bg-slate-950/60 text-[10px]">{uncheckedCrids.size}개 제외됨</span>
                        )}
                        <ChevronDown className="w-3 h-3" />
                      </button>
                      {crFilterOpen && (
                        <div
                          className="absolute left-0 top-full mt-1 z-50 w-64 bg-slate-900 border border-slate-700 rounded-lg shadow-xl p-1.5 flex flex-col"
                          onMouseLeave={() => setCrFilterOpen(false)}
                        >
                          <input
                            type="text"
                            value={crFilterQuery}
                            onChange={e => setCrFilterQuery(e.target.value)}
                            placeholder="CR 번호 검색..."
                            autoFocus
                            className="w-full px-2 py-1 mb-1 bg-slate-950 text-slate-200 rounded border border-slate-800 text-[11px] font-mono outline-none focus:border-mantis-500/50"
                          />
                          <div className="flex items-center gap-1 mb-1">
                            <button
                              onClick={checkAllFilteredCrids}
                              className="flex-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-mono"
                            >
                              전체 선택
                            </button>
                            <button
                              onClick={uncheckAllFilteredCrids}
                              className="flex-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-mono"
                            >
                              전체 해제
                            </button>
                          </div>
                          <div className="max-h-72 overflow-y-auto space-y-0.5">
                            {filteredCridCounts.length === 0 && (
                              <div className="px-2 py-2 text-center text-slate-500 text-[11px]">일치하는 CR 없음</div>
                            )}
                            {filteredCridCounts.map(([crid, count]) => (
                              <label
                                key={crid}
                                className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-800 cursor-pointer select-none text-[11px] text-slate-200"
                              >
                                <input
                                  type="checkbox"
                                  checked={!uncheckedCrids.has(crid)}
                                  onChange={() => toggleCrid(crid)}
                                  className="accent-mantis-500 cursor-pointer"
                                />
                                <span className="font-mono flex-1 truncate">CR #{crid}</span>
                                <span className="font-mono text-slate-500">{count}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <label className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={dateFilterEnabled}
                      onChange={e => setDateFilterEnabled(e.target.checked)}
                      className="accent-mantis-500 cursor-pointer"
                    />
                    날짜 필터
                  </label>
                  {dateFilterEnabled && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        value={dateFrom}
                        onChange={e => setDateFrom(e.target.value)}
                        className="px-2 py-1 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-[11px] font-mono outline-none focus:border-mantis-500/50"
                      />
                      <span className="text-slate-500">~</span>
                      <input
                        type="date"
                        value={dateTo}
                        onChange={e => setDateTo(e.target.value)}
                        className="px-2 py-1 bg-slate-950 text-slate-200 rounded-lg border border-slate-800 text-[11px] font-mono outline-none focus:border-mantis-500/50"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Timeline */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {loadingHistory ? (
                <div className="p-8 flex flex-col items-center gap-2 text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs">변경 이력 불러오는 중...</span>
                </div>
              ) : filteredEntries.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs space-y-2">
                  <FileCode2 className="w-8 h-8 mx-auto text-slate-700" />
                  <p>
                    {history && history.entries.length === 0 && history.uncachedCrids.length > 0
                      ? '이 VOB의 파일들이 아직 로컬 Diff 데이터셋에 수집되지 않았습니다. 위의 "미수집분 우선 수집 요청" 버튼을 눌러주세요.'
                      : '표시할 변경 이력이 없습니다.'}
                  </p>
                </div>
              ) : (
                filteredEntries.map((entry, idx) => {
                  const isExpanded = expandedIdx === idx;
                  const { dir, file } = formatVobSubPath(entry.filePath, selectedVob || '');
                  const isForced = isForcedTextFile(entry.fileName, entry.filePath, forcedTextFiles);
                  const isBinary = !isForced && isBinaryFile(entry.fileName, entry.filePath, forcedTextFiles);
                  const isResolved = resolvedFiles.has(entry.filePath);
                  const effectiveStatus = isBinary ? 'binary' : (isResolved ? 'success' : entry.status);
                  const effectiveHasChanges = isBinary ? false : (isResolved ? true : entry.hasChanges);
                  return (
                    <div
                      key={`${entry.crid}-${entry.filePath}-${idx}`}
                      className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden hover:border-slate-700/80 transition-all"
                    >
                      <button
                        onClick={() => setExpandedIdx(isExpanded ? null : idx)}
                        className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-slate-800/40 transition-colors text-left cursor-pointer group"
                      >
                        <div className="shrink-0 flex items-center">
                          {getFileIcon(entry.fileName)}
                        </div>

                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          {dir && (
                            <span className="text-slate-500 font-mono text-[11px] truncate hidden sm:inline" title={entry.filePath}>
                              {dir}
                            </span>
                          )}
                          <span className="text-xs font-mono font-semibold text-slate-200 group-hover:text-mantis-300 transition-colors truncate">
                            {file || entry.fileName}
                          </span>
                          {entry.summary && (
                            <span className="text-[11px] text-slate-400 truncate max-w-[240px] lg:max-w-[340px] hidden md:inline ml-2 pl-2 border-l border-slate-800 font-sans">
                              {entry.summary}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isForced ? (
                            <span
                              className="text-[10px] px-2 py-0.5 rounded-md bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 font-mono font-semibold flex items-center gap-1 shadow-sm"
                              title="바이너리 확장자이지만 스크립트/텍스트로 강제 수집 대상에 포함된 파일입니다"
                            >
                              <FileCode2 className="w-3 h-3 text-cyan-400" />
                              강제 수집
                            </span>
                          ) : effectiveStatus === 'binary' ? (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400 font-mono">
                              바이너리
                            </span>
                          ) : effectiveStatus === 'error' ? (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 font-mono">
                              조회 실패
                            </span>
                          ) : effectiveStatus === 'not_collected' ? (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono">
                              미수집
                            </span>
                          ) : effectiveStatus !== 'success' ? (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono">
                              미수집
                            </span>
                          ) : !effectiveHasChanges && !entry.oldVersion && !entry.newVersion ? (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-orange-500/15 border border-orange-500/30 text-orange-300 font-mono" title="수집은 완료로 기록됐지만 이전/이후 버전을 확인하지 못해 실제 비교가 이루어지지 않았습니다. 펼쳐서 버전 이력을 확인하세요">
                              버전 미확인
                            </span>
                          ) : (
                            <span
                              className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-mono"
                              title={effectiveHasChanges ? '수집 완료 (이전 버전과 내용 차이 있음)' : '수집 완료 (이전 버전과 내용 차이 없음)'}
                            >
                              수집됨
                            </span>
                          )}

                          <span className="text-[10px] text-slate-500 font-mono flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {entry.dateSubmitted || entry.lastUpdated || '-'}
                          </span>

                          {onSelectCR && (
                            <span
                              onClick={e => {
                                e.stopPropagation();
                                onSelectCR(entry.crid);
                              }}
                              className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 hover:bg-slate-700 text-mantis-400 font-mono shrink-0 cursor-pointer border border-slate-700/60"
                              title="이 CR 상세 보기"
                            >
                              #{entry.crid}
                            </span>
                          )}

                          <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${isExpanded ? 'rotate-90 text-mantis-400' : ''}`} />
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="px-3 pb-3 space-y-2 border-t border-slate-800/80 pt-2">
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                            <span className="flex items-center gap-1">
                              <Tag className="w-3 h-3" /> {entry.summary || '(제목 없음)'}
                            </span>
                            {entry.reporter && (
                              <span className="flex items-center gap-1">
                                <User className="w-3 h-3" /> {entry.reporter}
                              </span>
                            )}
                            <div className="flex items-center gap-1.5 font-mono text-slate-500 text-[10px] bg-slate-950/70 px-2 py-1 rounded-md border border-slate-800 max-w-full">
                              <span className="truncate">{entry.filePath}</span>
                              <button
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const ok = await copyToClipboard(entry.filePath);
                                  if (ok) {
                                    setCopiedFilePath(entry.filePath);
                                    setTimeout(() => setCopiedFilePath(null), 1500);
                                  }
                                }}
                                className={`p-1 rounded transition-colors shrink-0 ${
                                  copiedFilePath === entry.filePath
                                    ? 'text-emerald-400 bg-emerald-500/10'
                                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                                }`}
                                title={copiedFilePath === entry.filePath ? '경로 복사 완료!' : '파일 전체 경로 복사'}
                              >
                                {copiedFilePath === entry.filePath ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          </div>
                          {(entry.status === 'error' || entry.status === 'not_collected') && !isResolved && !isBinary && (
                            <div className={`p-3 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                              entry.status === 'not_collected'
                                ? 'bg-amber-950/30 border-amber-800/40 text-amber-300'
                                : 'bg-rose-950/30 border-rose-800/40 text-rose-300'
                            }`}>
                              <div className="flex items-center gap-1.5">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  {entry.status === 'not_collected'
                                    ? `아직 수집되지 않음: ${entry.error || '수집이 중간에 중단되었을 수 있습니다'}`
                                    : `소스 조회 실패: ${entry.error || '알 수 없는 오류'}`}
                                </span>
                              </div>
                              <button
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  setRetryingCrid(entry.crid);
                                  try {
                                    // Queue onto the background indexer instead of waiting on it
                                    // synchronously — a CR can have hundreds/thousands of files
                                    // (SSH fetched one at a time), which easily exceeds any
                                    // reasonable frontend request timeout. The indexer picks this
                                    // CR up immediately (priority queue) and only fetches what's
                                    // actually missing, not a full re-fetch.
                                    if (selectedVob) {
                                      await collectVobUncachedCRs(selectedVob, [entry.crid], entry.filePath);
                                      const baseName = entry.filePath.split('/').pop() || entry.fileName;
                                      setCollectMessage(`CR #${entry.crid} (${baseName}) 수집을 최우선 순위로 대기열에 등록했습니다. 잠시 후 새로고침하면 반영됩니다.`);
                                    }
                                  } catch (err: any) {
                                    alert('재수집 요청 실패: ' + (err.message || '서버 응답 없음'));
                                  } finally {
                                    setRetryingCrid(null);
                                  }
                                }}
                                disabled={retryingCrid === entry.crid}
                                className={`px-2 py-1 rounded text-[10px] shrink-0 font-sans flex items-center gap-1 cursor-pointer transition-colors ${
                                  entry.status === 'not_collected'
                                    ? 'bg-amber-900/60 hover:bg-amber-800 text-amber-100'
                                    : 'bg-rose-900/60 hover:bg-rose-800 text-rose-100'
                                }`}
                              >
                                <RefreshCw className={`w-3 h-3 ${retryingCrid === entry.crid ? 'animate-spin' : ''}`} />
                                {entry.status === 'not_collected' ? '지금 수집 요청' : '재수집 요청'}
                              </button>
                            </div>
                          )}

                          {isBinary ? (
                            <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 text-slate-400 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-inner">
                              <div className="flex items-start sm:items-center gap-3">
                                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 shrink-0 mt-0.5 sm:mt-0">
                                  <Binary className="w-4 h-4 text-slate-400" />
                                </div>
                                <div>
                                  <div className="font-semibold text-slate-200 flex items-center gap-2">
                                    <span>바이너리 파일 (.so / .a / .exe 등)</span>
                                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 border border-slate-700">기본 제외</span>
                                  </div>
                                  <div className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                                    기본적으로 바이너리 형식 파일은 Diff 수집 및 조회를 건너뜁니다.
                                    <br />
                                    <span className="text-emerald-400/90 font-medium">※ 확장자는 exe/so이지만 실제 쉘/파이썬 등 단순 텍스트 스크립트인 경우</span> 아래 버튼을 눌러 강제 수집 대상에 포함할 수 있습니다.
                                  </div>
                                </div>
                              </div>

                              <button
                                onClick={(e) => handleToggleForceText(entry, e)}
                                disabled={forcingFilePath === entry.filePath}
                                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 hover:border-emerald-500/60 transition-all flex items-center justify-center gap-2 shrink-0 shadow-lg shadow-emerald-500/10 cursor-pointer disabled:opacity-50"
                                title="이 파일을 텍스트 스크립트로 취급하여 앞으로 모든 수집 시 Diff를 정상 수집하도록 설정합니다"
                              >
                                {forcingFilePath === entry.filePath ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                                ) : (
                                  <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
                                )}
                                <span>강제로 수집리스트에 포함</span>
                              </button>
                            </div>
                          ) : (
                            <>
                              {isForced && (
                                <div className="p-3 mb-2.5 rounded-xl bg-cyan-950/40 border border-cyan-800/40 text-xs flex items-center justify-between gap-3 text-cyan-200">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
                                    <div className="truncate">
                                      <span className="font-semibold text-cyan-300">[강제 수집 대상]</span>
                                      <span className="text-[11px] text-slate-300 ml-1.5">바이너리 확장자이지만 스크립트로 지정되어 코드 변경 사항이 정상 수집됩니다.</span>
                                    </div>
                                  </div>
                                  <button
                                    onClick={(e) => handleToggleForceText(entry, e)}
                                    disabled={forcingFilePath === entry.filePath}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors shrink-0 flex items-center gap-1 cursor-pointer"
                                    title="강제 수집 목록에서 제외하고 원래 바이너리 기본값으로 되돌립니다"
                                  >
                                    <X className="w-3 h-3 text-slate-400" />
                                    <span>강제 수집 해제</span>
                                  </button>
                                </div>
                              )}
                              <FileVersionChainPanel
                                filePath={entry.filePath}
                                checkinLog={entry.checkinLog}
                                sshConfig={sshConfig}
                                onVersionLoaded={() => {
                                  setResolvedFiles(prev => new Set(prev).add(entry.filePath));
                                }}
                              />
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* VOB Related CRs Modal Popup */}
      {selectedVob && history && (
        <VobRelatedCrsModal
          isOpen={isRelatedCrsOpen}
          onClose={() => setIsRelatedCrsOpen(false)}
          vobName={selectedVob}
          relatedCrs={history.relatedCrs || []}
          onSelectCR={onSelectCR}
        />
      )}
    </div>
  );
};
