import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GitCompareArrows,
  Search,
  Loader2,
  AlertCircle,
  RefreshCw,
  X,
  User,
  Clock,
  Tag,
  History,
  FileCode2,
  ArrowRightLeft,
  Square,
  Globe,
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  List,
  FolderTree
} from 'lucide-react';
import {
  fetchVobTree,
  fetchVobList,
  fetchVobHistory,
  collectVobUncachedCRs,
  startVobCompare,
  fetchVobCompareProgress,
  fetchVobCompareFile,
  fetchVobServerStatus,
  VobListItem,
  VobTreeFlatNode,
  VobCompareFile
} from '../services/api';
import { SideBySideDiffViewer } from './SideBySideDiffViewer';
import { VobCompareFullPanel } from './VobCompareFullPanel';
import { FileVersionChainPanel } from './VobHistoryView';
import { formatDuration, formatElapsedClock } from '../utils/formatDuration';
import { VobServerStatusWarning } from './VobServerStatusWarning';
import { CompareTreeNode, buildCompareTree, sortedChildKeys, countTreeFiles } from '../utils/compareTree';
import { SSHConfig } from '../types/cr';
import { decodeBase64WithEncoding, detectEncoding } from '../utils/encoding';
import { isBinaryFile } from '../utils/fileUtils';

interface VobCompareViewProps {
  sshConfig?: SSHConfig;
}

// Dropdown button + checklist for one side's CR filter — unchecking a CR
// here removes (from the already-fetched result, no server round-trip)
// every file whose difference on THIS side is solely attributed to that CR.
const CrFilterDropdown: React.FC<{
  label: string;
  side: 'a' | 'b';
  colorClass: string;
  cridCounts: Array<[string, number]>;
  uncheckedCrids: Set<string>;
  isOpen: boolean;
  onToggleOpen: () => void;
  onToggleCrid: (crid: string) => void;
}> = ({ label, colorClass, cridCounts, uncheckedCrids, isOpen, onToggleOpen, onToggleCrid }) => {
  if (cridCounts.length === 0) return null;
  return (
    <div className="relative">
      <button
        onClick={onToggleOpen}
        className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-mono cursor-pointer ${colorClass}`}
      >
        {label} 목록
        {uncheckedCrids.size > 0 && (
          <span className="px-1 rounded bg-slate-950/50 text-[10px]">{uncheckedCrids.size}개 제외됨</span>
        )}
        <ChevronDown className="w-3 h-3" />
      </button>
      {isOpen && (
        <div
          className="absolute left-0 top-full mt-1 z-50 w-64 max-h-80 overflow-y-auto bg-slate-900 border border-slate-700 rounded-lg shadow-xl p-1.5 space-y-0.5"
          onMouseLeave={onToggleOpen}
        >
          {cridCounts.map(([crid, count]) => (
            <label
              key={crid}
              className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-800 cursor-pointer select-none text-[11px] text-slate-200"
            >
              <input
                type="checkbox"
                checked={!uncheckedCrids.has(crid)}
                onChange={() => onToggleCrid(crid)}
                className="accent-mantis-500 cursor-pointer"
              />
              <span className="font-mono flex-1 truncate">CR #{crid}</span>
              <span className="font-mono text-slate-500">{count}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
};

const CompareTreeBadges: React.FC<{ file: VobCompareFile }> = ({ file: f }) => (
  <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono">
    <span
      className={`px-1.5 py-0.2 rounded border ${
        f.a.hasHistory ? 'bg-rose-900/30 border-rose-700/50 text-rose-300' : 'bg-slate-800 border-slate-700 text-slate-500'
      }`}
    >
      A{f.a.hasHistory ? ` CR#${f.a.crid}` : ' (변경없음)'}
    </span>
    <span
      className={`px-1.5 py-0.2 rounded border ${
        f.b.hasHistory ? 'bg-emerald-900/30 border-emerald-700/50 text-emerald-300' : 'bg-slate-800 border-slate-700 text-slate-500'
      }`}
    >
      B{f.b.hasHistory ? ` CR#${f.b.crid}` : ' (변경없음)'}
    </span>
  </div>
);

const CompareTreeNodeItem: React.FC<{
  node: CompareTreeNode<VobCompareFile>;
  level: number;
  openFolders: Set<string>;
  toggleFolder: (path: string) => void;
  onSelectFile: (f: VobCompareFile) => void;
}> = ({ node, level, openFolders, toggleFolder, onSelectFile }) => {
  if (node.isFolder) {
    const isOpen = openFolders.has(node.fullPath);
    const keys = sortedChildKeys(node);
    // Folder-level file count (recursive) — lets the user judge "is this the
    // big openssl subtree I wanted to skip" without opening it first.
    const fileCount = countTreeFiles(node);

    return (
      <div className="select-none">
        <div
          onClick={() => toggleFolder(node.fullPath)}
          style={{ paddingLeft: `${level * 16 + 6}px` }}
          className="py-1.5 px-2 rounded-lg hover:bg-slate-800/60 cursor-pointer flex items-center gap-2 transition-colors text-xs"
        >
          <span className="text-slate-400">
            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
          {isOpen ? (
            <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
          )}
          <span className="font-mono font-semibold text-slate-200 text-[12px] truncate">{node.name}</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-slate-400 font-mono">{fileCount}</span>
        </div>
        {isOpen && (
          <div>
            {keys.map(key => (
              <CompareTreeNodeItem
                key={node.children[key].fullPath}
                node={node.children[key]}
                level={level + 1}
                openFolders={openFolders}
                toggleFolder={toggleFolder}
                onSelectFile={onSelectFile}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const f = node.file!;
  return (
    <button
      onClick={() => onSelectFile(f)}
      style={{ paddingLeft: `${level * 16 + 24}px` }}
      className="w-full flex items-center justify-between gap-3 py-1.5 pr-2 rounded-lg hover:bg-slate-800/60 transition-colors text-left cursor-pointer"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="text-xs font-mono font-semibold text-slate-200 truncate">{node.name}</span>
      </div>
      <CompareTreeBadges file={f} />
    </button>
  );
};

// VOB-picker combobox: free-text search over every known VOB, with VOBs that
// share `relatedToVob`'s baseVob (i.e. true siblings branched from the same
// BASE) surfaced first and badged — the scenario this whole tab exists for —
// while still letting the user pick any arbitrary VOB if they want to.
const VobPicker: React.FC<{
  label: string;
  vobs: VobListItem[];
  siblingVobs: Set<string>;
  value: string;
  onChange: (vob: string) => void;
}> = ({ label, vobs, siblingVobs, value, onChange }) => {
  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q ? vobs.filter(v => v.vob.toLowerCase().includes(q)) : vobs;
    // Siblings-of-the-other-side first, then alphabetical within each group.
    return [...base].sort((a, b) => {
      const aSib = siblingVobs.has(a.vob) ? 0 : 1;
      const bSib = siblingVobs.has(b.vob) ? 0 : 1;
      if (aSib !== bSib) return aSib - bSib;
      return a.vob.localeCompare(b.vob);
    }).slice(0, 30);
  }, [vobs, query, siblingVobs]);

  return (
    <div className="relative">
      <label className="text-[11px] font-semibold text-slate-400 mb-1 block">{label}</label>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={isFocused ? query : value}
          onChange={e => setQuery(e.target.value)}
          onFocus={() => {
            setIsFocused(true);
            setQuery('');
          }}
          onBlur={() => setTimeout(() => setIsFocused(false), 150)}
          placeholder="VOB 이름 검색..."
          className="w-full pl-8 pr-3 py-2 bg-slate-950 text-slate-200 rounded-xl border border-slate-800 text-xs font-mono outline-none focus:border-mantis-500/50"
        />
      </div>
      {isFocused && (
        <div className="absolute left-0 right-0 top-full mt-1 bg-slate-900 border-2 border-mantis-500/40 rounded-xl shadow-2xl max-h-72 overflow-y-auto z-[60] divide-y divide-slate-800/80">
          {results.length === 0 ? (
            <div className="p-3 text-xs text-slate-500 text-center">일치하는 VOB가 없습니다.</div>
          ) : (
            results.map(v => (
              <button
                key={v.vob}
                onMouseDown={() => {
                  onChange(v.vob);
                  setQuery(v.vob);
                  setIsFocused(false);
                }}
                className="w-full text-left px-3 py-2 hover:bg-slate-800/70 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="text-xs font-mono text-slate-200 truncate">{v.vob}</span>
                {siblingVobs.has(v.vob) && (
                  <span className="text-[9px] px-1.5 py-0.2 rounded bg-mantis-500/20 text-mantis-300 border border-mantis-500/30 font-mono shrink-0">
                    계통 관련
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export const VobCompareView: React.FC<VobCompareViewProps> = ({ sshConfig }) => {
  const [vobs, setVobs] = useState<VobListItem[]>([]);
  const [treeNodes, setTreeNodes] = useState<VobTreeFlatNode[]>([]);
  const [loadingVobs, setLoadingVobs] = useState(true);

  const [vobA, setVobA] = useState('');
  const [vobB, setVobB] = useState('');

  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareProgress, setCompareProgress] = useState<{ done: number; total: number } | null>(null);
  const [compareElapsedMs, setCompareElapsedMs] = useState<number | null>(null);
  const compareStartRef = useRef<number | null>(null);
  // Live 00:00:00 counter while comparing=true — ticks once a second purely
  // to re-render; the actual elapsed value is always recomputed from
  // compareStartRef so it stays correct even if a tick is delayed/dropped.
  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    if (!comparing) return;
    const id = setInterval(() => setLiveTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [comparing]);
  const [result, setResult] = useState<{
    totalCompared: number;
    differentCount: number;
    files: VobCompareFile[];
    filesSkipped: Array<{ filePath: string; error: string }>;
  } | null>(null);

  const [refreshingVob, setRefreshingVob] = useState<string | null>(null);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);

  const [fileQuery, setFileQuery] = useState('');
  // "Hide files only A changed" / "...only B changed" — a file with
  // hasHistory=true on just one side was never touched on the other, so
  // hiding both at once narrows the list down to files BOTH sides changed
  // (and still differ on) — i.e. merge-conflict candidates, not "difference
  // at the VOB's creation point" (at branch time the two sides were
  // identical by definition; files only one side touched are exactly the
  // "that side moved on, the other didn't" case, not a creation-time gap).
  const [hideOnlyAChanged, setHideOnlyAChanged] = useState(false);
  const [hideOnlyBChanged, setHideOnlyBChanged] = useState(false);
  // CR filter: a CR unchecked here means "pretend this CR never happened" —
  // a file whose ONLY reason for appearing different on this side was that
  // CR (per the user's request: simple one-to-one matching, not full
  // re-diffing against a reconstructed older version) is dropped from the
  // result list entirely, no server round-trip needed since crid is already
  // in every file's a/b side from the existing compare response.
  const [uncheckedCridsA, setUncheckedCridsA] = useState<Set<string>>(new Set());
  const [uncheckedCridsB, setUncheckedCridsB] = useState<Set<string>>(new Set());
  const [crDropdownOpen, setCrDropdownOpen] = useState<'a' | 'b' | null>(null);
  // '빠른 비교' (CR-attributed files only, existing behavior) vs '코드 비교'
  // (every file in both VOBs — see compareVobsFull's comment in
  // diff-cache.js for why that one can take much longer).
  const [compareMode, setCompareMode] = useState<'quick' | 'full'>('quick');
  // Tree view defaults to every folder collapsed (not auto-expanded) — the
  // whole point is letting a user skip a huge one-sided subtree (e.g.
  // "openssl" vs "OPENSSL") without it dumping dozens of entries on screen
  // the moment results arrive.
  const [resultViewMode, setResultViewMode] = useState<'list' | 'tree'>('tree');
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set());
  const toggleFolder = (path: string) => {
    setOpenFolders(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const [selectedFile, setSelectedFile] = useState<VobCompareFile | null>(null);
  const [leftEncoding, setLeftEncoding] = useState<'euc-kr' | 'utf-8'>('euc-kr');
  const [rightEncoding, setRightEncoding] = useState<'euc-kr' | 'utf-8'>('euc-kr');
  const [historySide, setHistorySide] = useState<{ side: 'a' | 'b'; filePath: string; checkinLog?: string } | null>(null);
  const [loadingFileContent, setLoadingFileContent] = useState(false);
  const [fileContentError, setFileContentError] = useState<string | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);

  // files from fetchVobCompareProgress never carry content/base64 (see
  // server/index.js's toLiteCompareFile) — fetch the full content for
  // exactly this one file, on demand, instead of every found file on every
  // poll tick.
  const handleSelectFile = async (f: VobCompareFile) => {
    setSelectedFile(f);
    setLeftEncoding(detectEncoding(f.a.base64));
    setRightEncoding(detectEncoding(f.b.base64));
    setFileContentError(null);
    const requestId = activeRequestIdRef.current;
    if (!requestId) return;
    setLoadingFileContent(true);
    try {
      const res = await fetchVobCompareFile(requestId, f.filePath);
      if (res.ok && res.file) {
        setSelectedFile(res.file);
        setLeftEncoding(detectEncoding(res.file.a.base64));
        setRightEncoding(detectEncoding(res.file.b.base64));
      } else {
        // Most common cause: the compare finished and its grace window (10
        // min, see server/index.js) expired before this file was clicked —
        // silently keeping the content-less "lite" selection used to just
        // render an empty diff with no indication why.
        setFileContentError(res.error || '파일 내용을 가져오지 못했습니다. 비교 결과가 만료되었을 수 있습니다 — 다시 비교해주세요.');
      }
    } catch (err: any) {
      setFileContentError(err.response?.data?.error || err.message || '파일 내용을 가져오는 중 오류가 발생했습니다.');
    } finally {
      setLoadingFileContent(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchVobList(), fetchVobTree()])
      .then(([listRes, treeRes]) => {
        if (cancelled) return;
        if (listRes.ok) setVobs(listRes.vobs);
        if (treeRes.ok) setTreeNodes(treeRes.nodes || []);
      })
      .finally(() => {
        if (!cancelled) setLoadingVobs(false);
      });
    return () => { cancelled = true; };
  }, []);

  // baseVob lookup so siblings can be found in either direction: if the user
  // picks A first, B's picker should surface A's OTHER children; if A itself
  // has no children but shares a baseVob with something else, that baseVob's
  // other children count too.
  const baseVobOf = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const n of treeNodes) m.set(n.vob, n.baseVob);
    return m;
  }, [treeNodes]);

  const childrenOf = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of treeNodes) {
      if (!n.baseVob) continue;
      if (!m.has(n.baseVob)) m.set(n.baseVob, []);
      m.get(n.baseVob)!.push(n.vob);
    }
    return m;
  }, [treeNodes]);

  // "직계 관계 전부": siblings (same base), the chain of ancestors up to the
  // root BASE, and every descendant down from this VOB — covers both the
  // "B and C both split off A" scenario this tab started for, and "C split
  // off B" (parent/child), since either one is a valid pair to diff: a
  // parent-child compare shows "everything C added/changed since it branched
  // off B", which is just as real a comparison as two siblings' divergence.
  const relatedVobsOf = (vob: string): Set<string> => {
    if (!vob) return new Set();
    const related = new Set<string>();

    // Ancestors (parent, grandparent, ... up to the root) + each ancestor's
    // other children (siblings at every level, not just the immediate one).
    let current: string | null = vob;
    const guard = new Set<string>(); // cycle guard, tree shouldn't have one but data is heuristic
    while (current && !guard.has(current)) {
      guard.add(current);
      const base = baseVobOf.get(current);
      if (!base) break;
      related.add(base);
      for (const child of childrenOf.get(base) || []) {
        if (child !== vob) related.add(child);
      }
      current = base;
    }

    // Descendants (children, grandchildren, ...) — BFS down the tree.
    const queue = [vob];
    const visited = new Set<string>([vob]);
    while (queue.length) {
      const node = queue.shift()!;
      for (const child of childrenOf.get(node) || []) {
        if (visited.has(child)) continue;
        visited.add(child);
        related.add(child);
        queue.push(child);
      }
    }

    return related;
  };

  const siblingsForA = useMemo(() => relatedVobsOf(vobB), [vobB, treeNodes]);
  const siblingsForB = useMemo(() => relatedVobsOf(vobA), [vobA, treeNodes]);

  // Compare can run long (one SSH round-trip per file on each side), so the
  // server runs it as a background job (startVobCompare) that this polls
  // for progress — stopping just means the client walks away from that
  // polling loop; the server's own in-flight SSH fetches finish on their own
  // (there's no server-side cancellation protocol for this job), but
  // leaving them running costs nothing once nobody's polling for the result.
  const pollStopRef = useRef(false);

  // Without this, navigating away mid-comparison (switching tabs) leaves the
  // while-loop in handleCompare running forever in the background — nothing
  // else ever flips pollStopRef to true for it, since handleStopCompare is
  // only reachable through this component's own still-mounted UI. The loop
  // itself doesn't crash (React silently drops the resulting setState calls
  // on an unmounted component), but it keeps firing an HTTP poll every
  // second against a job nobody is watching anymore.
  useEffect(() => {
    return () => {
      pollStopRef.current = true;
    };
  }, []);

  const handleCompare = async () => {
    if (!vobA || !vobB || vobA === vobB) return;
    // A VOB whose server is down won't error out loudly — ClearCase calls
    // for it just hang until each one's own timeout, so without this the
    // "비교 중..." counter would sit frozen with no indication why. Warn and
    // let the user decide whether to proceed (the other VOB's side may
    // still complete, or the whole thing may time out slowly either way).
    const [statusA, statusB] = await Promise.all([
      fetchVobServerStatus(vobA).catch(() => null),
      fetchVobServerStatus(vobB).catch(() => null)
    ]);
    const downServerNames = [
      ...(statusA?.ok ? statusA.servers.filter(s => s.status === 'down').map(s => `${vobA}(${s.name})`) : []),
      ...(statusB?.ok ? statusB.servers.filter(s => s.status === 'down').map(s => `${vobB}(${s.name})`) : [])
    ];
    if (downServerNames.length > 0) {
      const proceed = window.confirm(
        `${downServerNames.join(', ')} 서버의 연결이 끊어져 있습니다. 이 VOB에 대한 조회가 멈추거나 매우 오래 걸릴 수 있습니다.\n그래도 비교를 진행하시겠습니까?`
      );
      if (!proceed) return;
    }
    pollStopRef.current = false;
    setComparing(true);
    setCompareError(null);
    setCompareProgress(null);
    setResult(null);
    setCompareElapsedMs(null);
    compareStartRef.current = Date.now();
    // A CR id unchecked for the PREVIOUS vobA/vobB pair must not silently
    // carry over — CR ids are global, so the same id could coincidentally
    // reappear here and get filtered out with no indication why.
    setUncheckedCridsA(new Set());
    setUncheckedCridsB(new Set());
    try {
      const start = await startVobCompare(vobA, vobB, sshConfig);
      if (!start.ok) {
        setCompareError('비교 요청이 실패했습니다.');
        return;
      }
      const { requestId } = start;
      activeRequestIdRef.current = requestId;
      // Poll until finished or the user stops it. 1s is frequent enough to
      // feel live without hammering the server for a job that can easily
      // take tens of seconds to minutes (one SSH round-trip per file).
      while (!pollStopRef.current) {
        const progress = await fetchVobCompareProgress(requestId);
        if (!progress.ok) {
          setCompareError('진행 상태를 가져오지 못했습니다.');
          break;
        }
        setCompareProgress({ done: progress.done, total: progress.total });
        setResult({
          totalCompared: progress.total,
          differentCount: progress.files.length,
          files: progress.files,
          filesSkipped: progress.filesSkipped
        });
        if (progress.finished) {
          if (progress.error) setCompareError(progress.error);
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    } catch (err: any) {
      setCompareError(err.response?.data?.error || err.message || '서버 오류');
    } finally {
      if (compareStartRef.current != null) {
        setCompareElapsedMs(Date.now() - compareStartRef.current);
      }
      setComparing(false);
    }
  };

  const handleStopCompare = () => {
    pollStopRef.current = true;
  };

  const handleRefreshVob = async (vob: string) => {
    if (!vob || refreshingVob) return;
    setRefreshingVob(vob);
    setRefreshMessage(null);
    try {
      const history = await fetchVobHistory(vob);
      const targets = Array.from(new Set([...(history.uncachedCrids || []), ...(history.partiallyCachedCrids || [])]));
      if (targets.length === 0) {
        setRefreshMessage(`${vob}: 이미 모든 CR이 수집되어 있습니다.`);
        return;
      }
      await collectVobUncachedCRs(vob, targets);
      setRefreshMessage(`${vob}: ${targets.length}건 CR 우선 수집을 요청했습니다. 잠시 후 "비교 실행"을 다시 눌러주세요.`);
    } catch (err: any) {
      setRefreshMessage(`${vob} 갱신 요청 실패: ${err.message || '알 수 없는 오류'}`);
    } finally {
      setRefreshingVob(null);
    }
  };

  // CR lists for the A/B dropdowns: every distinct crid appearing on that
  // side across all differing files, with how many files each CR accounts
  // for (shown in the dropdown so e.g. "CR 0016126 (42)" tells the user
  // roughly how much unchecking it will remove).
  const cridCountsA = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of result?.files || []) {
      if (f.a.crid) counts.set(f.a.crid, (counts.get(f.a.crid) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [result]);
  const cridCountsB = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of result?.files || []) {
      if (f.b.crid) counts.set(f.b.crid, (counts.get(f.b.crid) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [result]);

  const filteredFiles = useMemo(() => {
    if (!result) return [];
    let files = result.files;
    // "Only A changed" = A has history, B doesn't (and vice versa) — a file
    // both sides touched (hasHistory true on both) is never "only" either
    // side's change, so it survives both checkboxes regardless of which are
    // checked; checking both narrows the list to exactly that subset.
    if (hideOnlyAChanged) files = files.filter(f => !(f.a.hasHistory && !f.b.hasHistory));
    if (hideOnlyBChanged) files = files.filter(f => !(f.b.hasHistory && !f.a.hasHistory));
    // CR filter: drop a file only when the unchecked CR is THIS side's sole
    // reason for appearing (simple 1:1 match per the user's request) — a
    // file where the OTHER side also differs for its own reason, or where
    // this side has no crid at all, is unaffected by unchecking a CR here.
    if (uncheckedCridsA.size > 0) files = files.filter(f => !(f.a.crid && uncheckedCridsA.has(f.a.crid)));
    if (uncheckedCridsB.size > 0) files = files.filter(f => !(f.b.crid && uncheckedCridsB.has(f.b.crid)));
    const q = fileQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(f => f.fileName.toLowerCase().includes(q) || f.filePath.toLowerCase().includes(q));
  }, [result, fileQuery, hideOnlyAChanged, hideOnlyBChanged, uncheckedCridsA, uncheckedCridsB]);

  const toggleCrid = (side: 'a' | 'b', crid: string) => {
    const setFn = side === 'a' ? setUncheckedCridsA : setUncheckedCridsB;
    setFn(prev => {
      const next = new Set(prev);
      if (next.has(crid)) next.delete(crid);
      else next.add(crid);
      return next;
    });
  };

  const compareTree = useMemo(() => buildCompareTree(filteredFiles), [filteredFiles]);
  const compareTreeRootKeys = useMemo(() => sortedChildKeys(compareTree), [compareTree]);

  const formatSubtitle = (side: { viewTag?: string | null; dateSubmitted?: string; hasHistory: boolean }) => {
    if (!side.hasHistory) return '변경 이력 없음 (BASE 상태 그대로)';
    const parts = [side.viewTag, side.dateSubmitted].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
  };

  return (
    <div className="flex flex-col gap-4 h-[calc(100vh-180px)]">
      {/* Picker + action bar */}
      <div className="relative z-50 glass-panel rounded-2xl border border-slate-800 p-4 shrink-0 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
          <GitCompareArrows className="w-4 h-4 text-mantis-400" />
          <span>VOB 비교</span>
          <span className="text-[11px] font-normal text-slate-500">
            {compareMode === 'quick'
              ? '같은 BASE에서 분기된 두 VOB의 최종 파일 상태를 비교해 머지 누락을 찾습니다'
              : 'VOB 안의 모든 파일을 대상으로 통째로 비교합니다 (CR 이력과 무관) — 파일이 많으면 수 분 이상 걸릴 수 있습니다'}
          </span>
          <div className="flex items-center p-0.5 bg-slate-950 rounded-lg border border-slate-800 ml-auto">
            <button
              onClick={() => setCompareMode('quick')}
              className={`px-3 py-1 rounded text-[11px] font-semibold transition-all cursor-pointer ${
                compareMode === 'quick' ? 'bg-mantis-500 text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              빠른 비교
            </button>
            <button
              onClick={() => setCompareMode('full')}
              className={`px-3 py-1 rounded text-[11px] font-semibold transition-all cursor-pointer ${
                compareMode === 'full' ? 'bg-mantis-500 text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              코드 비교
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-end">
          <div className="space-y-1.5">
            <VobPicker label="VOB A" vobs={vobs} siblingVobs={siblingsForA} value={vobA} onChange={setVobA} />
            <button
              onClick={() => handleRefreshVob(vobA)}
              disabled={!vobA || refreshingVob === vobA}
              className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingVob === vobA ? 'animate-spin text-mantis-400' : ''}`} />
              최신으로 갱신
            </button>
          </div>

          <div className="hidden md:flex items-center justify-center pb-6">
            <ArrowRightLeft className="w-4 h-4 text-slate-600" />
          </div>

          <div className="space-y-1.5">
            <VobPicker label="VOB B" vobs={vobs} siblingVobs={siblingsForB} value={vobB} onChange={setVobB} />
            <button
              onClick={() => handleRefreshVob(vobB)}
              disabled={!vobB || refreshingVob === vobB}
              className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingVob === vobB ? 'animate-spin text-mantis-400' : ''}`} />
              최신으로 갱신
            </button>
          </div>
        </div>

        {refreshMessage && (
          <div className="text-[11px] text-amber-300 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-1.5">
            {refreshMessage}
          </div>
        )}

        {/* Each side can resolve to a different ClearCase server, so warn
            per-VOB rather than once for the whole comparison. */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <VobServerStatusWarning vob={vobA} />
          <VobServerStatusWarning vob={vobB} />
        </div>

        {compareMode === 'quick' && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleCompare}
              disabled={!vobA || !vobB || vobA === vobB || comparing || loadingVobs}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-mantis-500 hover:bg-mantis-400 text-slate-950 font-bold text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {comparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitCompareArrows className="w-4 h-4" />}
              {comparing
                ? `${
                    compareProgress && compareProgress.total > 0
                      ? `비교 중... (${compareProgress.done.toLocaleString()} / ${compareProgress.total.toLocaleString()})`
                      : '비교 중... (대상 파일 목록 준비 중)'
                  } · ${formatElapsedClock(compareStartRef.current != null ? Date.now() - compareStartRef.current : 0)}`
                : '비교 실행'}
            </button>
            <button
              onClick={handleStopCompare}
              disabled={!comparing}
              title="비교 중지 (서버에 이미 전달된 일부 조회는 계속 진행될 수 있습니다)"
              className="shrink-0 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-sm transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              중지
            </button>
          </div>
        )}
        {vobA && vobA === vobB && <p className="text-[11px] text-rose-400">서로 다른 VOB를 선택하세요.</p>}
      </div>

      {compareMode === 'full' ? (
        <VobCompareFullPanel vobA={vobA} vobB={vobB} vobsReady={!!vobA && !!vobB && vobA !== vobB} sshConfig={sshConfig} />
      ) : (
      <>
      {/* Results */}
      <div className="relative z-0 glass-panel rounded-2xl border border-slate-800 flex-1 min-h-0 flex flex-col overflow-hidden">
        {!result && !comparing && !compareError ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-500 p-8 text-center">
            <GitCompareArrows className="w-10 h-10 text-slate-700" />
            <p className="text-sm">VOB A/B를 선택하고 "비교 실행"을 눌러주세요.</p>
            <p className="text-xs max-w-md">
              각 VOB의 CR 이력에 등장한 모든 파일을 대상으로, 두 VOB에서 내용이 다른 파일만 보여줍니다.
              BASE 이후로 한쪽에서만 변경된 파일, 양쪽 모두 변경됐지만 내용이 다른 파일이 여기 나타납니다.
            </p>
          </div>
        ) : !result && comparing ? (
          // No files found as "different" yet — still show the live
          // done/total count rather than a bare spinner, so a long-running
          // comparison never looks frozen even before the first result lands.
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400">
            <Loader2 className="w-8 h-8 animate-spin text-mantis-400" />
            <span className="text-sm">
              {compareProgress && compareProgress.total > 0
                ? `ClearCase에서 조회하는 중... (${compareProgress.done.toLocaleString()} / ${compareProgress.total.toLocaleString()})`
                : '비교 대상 파일 목록을 준비하는 중입니다...'}
            </span>
          </div>
        ) : !result && compareError ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-rose-300 p-8 text-center">
            <AlertCircle className="w-8 h-8" />
            <span className="text-sm">{compareError}</span>
          </div>
        ) : (
          <>
            <div className="p-3.5 border-b border-slate-800 flex items-center gap-3 shrink-0">
              <span className="text-xs font-bold text-slate-100">
                {vobA} <ArrowRightLeft className="w-3 h-3 inline mx-1 text-slate-500" /> {vobB}
              </span>
              {comparing && (
                <span className="flex items-center gap-1 text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-mono">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  진행 중 {result!.totalCompared > 0 ? `${result!.totalCompared.toLocaleString()}건 중` : ''}
                </span>
              )}
              <span className="text-[11px] font-mono text-slate-500">
                비교 대상 {result!.totalCompared.toLocaleString()}개 중 상이 {result!.differentCount.toLocaleString()}개
              </span>
              {!comparing && compareElapsedMs != null && (
                <span className="flex items-center gap-1 text-[10px] px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400 font-mono">
                  <Clock className="w-3 h-3" />
                  {formatDuration(compareElapsedMs)} 소요
                </span>
              )}
              {result!.filesSkipped.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono">
                  {result!.filesSkipped.length}개 조회 실패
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
            <div className="px-3.5 py-2 border-b border-slate-800 shrink-0 flex items-center gap-4 text-[11px]">
              <label className="flex items-center gap-1.5 text-rose-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideOnlyAChanged}
                  onChange={e => setHideOnlyAChanged(e.target.checked)}
                  className="accent-rose-500 cursor-pointer"
                />
                A에서만 수정된 내역 숨기기
              </label>
              <label className="flex items-center gap-1.5 text-emerald-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideOnlyBChanged}
                  onChange={e => setHideOnlyBChanged(e.target.checked)}
                  className="accent-emerald-500 cursor-pointer"
                />
                B에서만 수정된 내역 숨기기
              </label>
              {hideOnlyAChanged && hideOnlyBChanged && (
                <span className="text-slate-500 font-mono">→ 양쪽 모두 수정된 파일(충돌 후보)만 표시 중</span>
              )}
              <CrFilterDropdown
                label={`${vobA} CR`}
                side="a"
                colorClass="text-rose-300 border-rose-700/50 bg-rose-900/20"
                cridCounts={cridCountsA}
                uncheckedCrids={uncheckedCridsA}
                isOpen={crDropdownOpen === 'a'}
                onToggleOpen={() => setCrDropdownOpen(crDropdownOpen === 'a' ? null : 'a')}
                onToggleCrid={crid => toggleCrid('a', crid)}
              />
              <CrFilterDropdown
                label={`${vobB} CR`}
                side="b"
                colorClass="text-emerald-300 border-emerald-700/50 bg-emerald-900/20"
                cridCounts={cridCountsB}
                uncheckedCrids={uncheckedCridsB}
                isOpen={crDropdownOpen === 'b'}
                onToggleOpen={() => setCrDropdownOpen(crDropdownOpen === 'b' ? null : 'b')}
                onToggleCrid={crid => toggleCrid('b', crid)}
              />
              <div className="flex items-center p-0.5 bg-slate-950 rounded-lg border border-slate-800 ml-auto">
                <button
                  onClick={() => setResultViewMode('tree')}
                  className={`p-1 px-2 rounded flex items-center gap-1 text-[10px] font-semibold transition-all ${
                    resultViewMode === 'tree' ? 'bg-mantis-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                  title="디렉토리 트리 뷰 — 기본 접힘, 폴더를 클릭해 펼쳐보세요"
                >
                  <FolderTree className="w-3.5 h-3.5" />
                  트리
                </button>
                <button
                  onClick={() => setResultViewMode('list')}
                  className={`p-1 px-2 rounded flex items-center gap-1 text-[10px] font-semibold transition-all ${
                    resultViewMode === 'list' ? 'bg-mantis-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                  title="전체 파일 단순 목록 뷰"
                >
                  <List className="w-3.5 h-3.5" />
                  목록
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredFiles.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs">
                  {result!.differentCount === 0
                    ? comparing
                      ? '아직까지는 다른 파일이 발견되지 않았습니다. 계속 조회 중입니다...'
                      : '두 VOB 사이에 내용이 다른 파일이 없습니다. 머지가 정상적으로 반영된 것으로 보입니다.'
                    : hideOnlyAChanged || hideOnlyBChanged
                    ? '선택한 조건에 맞는 파일이 없습니다.'
                    : '검색 결과가 없습니다.'}
                </div>
              ) : resultViewMode === 'tree' ? (
                compareTreeRootKeys.map(key => (
                  <CompareTreeNodeItem
                    key={compareTree.children[key].fullPath}
                    node={compareTree.children[key]}
                    level={0}
                    openFolders={openFolders}
                    toggleFolder={toggleFolder}
                    onSelectFile={handleSelectFile}
                  />
                ))
              ) : (
                filteredFiles.map((f, idx) => (
                  <button
                    key={`${f.filePath}-${idx}`}
                    onClick={() => handleSelectFile(f)}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-slate-800 hover:bg-slate-800/60 hover:border-slate-700 transition-all text-left cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="text-xs font-mono font-semibold text-slate-200 truncate">{f.fileName}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono truncate">{f.filePath}</div>
                    </div>
                    <CompareTreeBadges file={f} />
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </div>

      {/* Diff modal for the selected file */}
      {selectedFile &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
            onClick={() => setSelectedFile(null)}
          >
            <div
              className="w-full max-w-7xl h-[90vh] rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="p-3 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Tag className="w-4 h-4 text-mantis-400 shrink-0" />
                  <span className="text-xs font-mono text-slate-200 truncate">{selectedFile.filePath}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-1 bg-rose-950/30 border border-rose-800/40 rounded-lg px-1.5 py-1">
                    <Globe className="w-3 h-3 text-rose-400 shrink-0" />
                    <select
                      value={leftEncoding}
                      onChange={e => setLeftEncoding(e.target.value as 'euc-kr' | 'utf-8')}
                      className="bg-transparent text-rose-200 outline-none cursor-pointer text-[10px] font-mono"
                      title="A(좌측) 인코딩 — 자동 판별됨, 깨져 보이면 직접 변경하세요"
                    >
                      <option value="euc-kr" className="bg-slate-900 text-slate-200">EUC-KR</option>
                      <option value="utf-8" className="bg-slate-900 text-slate-200">UTF-8</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-950/30 border border-emerald-800/40 rounded-lg px-1.5 py-1">
                    <Globe className="w-3 h-3 text-emerald-400 shrink-0" />
                    <select
                      value={rightEncoding}
                      onChange={e => setRightEncoding(e.target.value as 'euc-kr' | 'utf-8')}
                      className="bg-transparent text-emerald-200 outline-none cursor-pointer text-[10px] font-mono"
                      title="B(우측) 인코딩 — 자동 판별됨, 깨져 보이면 직접 변경하세요"
                    >
                      <option value="euc-kr" className="bg-slate-900 text-slate-200">EUC-KR</option>
                      <option value="utf-8" className="bg-slate-900 text-slate-200">UTF-8</option>
                    </select>
                  </div>
                  {/* Binary files never got here via a content read in the first
                      place (see handleSelectFile) but the history button still
                      opens a SEPARATE fetch for the file's full version chain —
                      hiding it for binaries stops that fetch from ever being
                      triggered, which is what the SSH-side OOM crash traced
                      back to (large same-size .exe pairs fully cat'd with no
                      binary check at that layer). */}
                  {selectedFile.a.absolutePath && !isBinaryFile(undefined, selectedFile.a.absolutePath) && (
                    <button
                      onClick={() => setHistorySide({ side: 'a', filePath: selectedFile.a.absolutePath!, checkinLog: selectedFile.a.checkinLog })}
                      className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 border border-rose-700/50 cursor-pointer"
                    >
                      <History className="w-3 h-3" />A 버전 이력
                    </button>
                  )}
                  {selectedFile.b.absolutePath && !isBinaryFile(undefined, selectedFile.b.absolutePath) && (
                    <button
                      onClick={() => setHistorySide({ side: 'b', filePath: selectedFile.b.absolutePath!, checkinLog: selectedFile.b.checkinLog })}
                      className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg bg-emerald-900/30 hover:bg-emerald-900/50 text-emerald-300 border border-emerald-700/50 cursor-pointer"
                    >
                      <History className="w-3 h-3" />B 버전 이력
                    </button>
                  )}
                  <button
                    onClick={() => setSelectedFile(null)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0 p-2">
                {loadingFileContent ? (
                  <div className="flex items-center justify-center h-full text-slate-400 text-sm gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    파일 내용을 불러오는 중...
                  </div>
                ) : fileContentError ? (
                  <div className="flex flex-col items-center justify-center h-full text-rose-300 text-sm text-center p-8 gap-2">
                    <AlertCircle className="w-6 h-6" />
                    {fileContentError}
                  </div>
                ) : (
                <SideBySideDiffViewer
                  leftContent={decodeBase64WithEncoding(selectedFile.a.base64, selectedFile.a.content, leftEncoding)}
                  rightContent={decodeBase64WithEncoding(selectedFile.b.base64, selectedFile.b.content, rightEncoding)}
                  leftTitle={vobA}
                  rightTitle={vobB}
                  leftSubtitle={formatSubtitle(selectedFile.a)}
                  rightSubtitle={formatSubtitle(selectedFile.b)}
                  leftCrid={selectedFile.a.crid}
                  rightCrid={selectedFile.b.crid}
                  ignoreWhitespace
                />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Per-side version history sub-modal */}
      {historySide &&
        createPortal(
          <div
            className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
            onClick={() => setHistorySide(null)}
          >
            <div
              className="w-full max-w-6xl h-[85vh] rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="p-3 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <span className="text-xs font-mono text-slate-200 truncate">
                  {historySide.side === 'a' ? vobA : vobB} — {historySide.filePath}
                </span>
                <button
                  onClick={() => setHistorySide(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 p-2">
                <FileVersionChainPanel filePath={historySide.filePath} checkinLog={historySide.checkinLog} sshConfig={sshConfig} />
              </div>
            </div>
          </div>,
          document.body
        )}
      </>
      )}
    </div>
  );
};
