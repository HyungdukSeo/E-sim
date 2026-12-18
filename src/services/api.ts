import axios from 'axios';
import { CRItem, SyncMeta, StatsData, AppSettings, SSHConfig, DiffResult } from '../types/cr';

const API_BASE = '/api';

export const DEFAULT_SETTINGS: AppSettings = {
  mantisUrl: 'http://192.168.16.200',
  autoSyncIntervalMin: 60,
  ai: {
    provider: 'local',
    apiKey: 'b644f37bc89d3472041218af3976fb9e',
    customUrl: 'http://10.100.8.39:8502/v1',
    omnirouteUrl: 'http://localhost:20128/v1',
    omnirouteApiKey: '',
    model: 'aico-rag-qwen2.5-coder-7b',
    providerModels: {
      custom: 'aico-rag-qwen2.5-coder-7b',
      openai: 'gpt-5.6-sol',
      gemini: 'gemini-3.8-flash-high',
      claude: 'claude-3-5-sonnet-latest',
      omniroute: 'auto'
    }
  },
  ssh: {
    id: 'server-1',
    name: '1차 ClearCase 서버 (메인)',
    host: '192.168.16.200',
    port: 22,
    username: 'dev',
    password: '',
    enabled: true
  },
  sshServers: [
    {
      id: 'server-1',
      name: '1차 ClearCase 서버 (메인)',
      host: '192.168.16.200',
      port: 22,
      username: 'dev',
      password: '',
      enabled: true
    }
  ],
  theme: 'dark',
  itemsPerPage: 50
};

// Local storage keys
const STORAGE_KEY_SETTINGS = 'mantis_cr_settings_v1';
const STORAGE_KEY_BOOKMARKS = 'mantis_cr_bookmarks_v1';
const STORAGE_KEY_LOCAL_CRS = 'mantis_cr_offline_cache_v1';
const STORAGE_KEY_LOCAL_META = 'mantis_cr_offline_meta_v1';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (!merged.sshServers || merged.sshServers.length === 0) {
        merged.sshServers = [
          {
            id: 'server-1',
            name: '1차 ClearCase 서버 (메인)',
            ...(merged.ssh || DEFAULT_SETTINGS.ssh)
          }
        ];
      }
      return merged;
    }
  } catch (e) {
    console.warn('Failed to load settings from storage', e);
  }
  return DEFAULT_SETTINGS;
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    // Also asynchronously persist to local disk file via API
    axios.post(`${API_BASE}/settings`, settings).catch(err => {
      console.warn('Failed to persist settings to disk API:', err.message);
    });
  } catch (e) {
    console.warn('Failed to save settings', e);
  }
}

// Presence: this server is shared over the LAN (see usePresence.ts), so a
// heartbeat here keeps this tab/window counted as "currently open" and the
// count read-back is how many such heartbeats (across everyone pointed at
// this server) are still fresh — see PRESENCE_STALE_MS in server/index.js.
export async function sendPresenceHeartbeat(sessionId: string): Promise<void> {
  await axios.post(`${API_BASE}/presence/heartbeat`, { sessionId });
}

export async function fetchPresenceCount(): Promise<{ ok: boolean; count: number }> {
  const res = await axios.get(`${API_BASE}/presence/count`);
  return res.data;
}

export interface ServerStatus {
  ok: boolean;
  onlineCount: number;
  level: 'idle' | 'moderate' | 'busy';
  pool: {
    maxPerHost: number;
    totalInUse: number;
    totalCapacity: number;
    totalQueued: number;
    perHost: Array<{ host: string; inUse: number; capacity: number; queued: number }>;
    recentRequestCount: number;
  };
  indexer: {
    status: string;
    concurrency: number;
    activeWorkers: number;
    percentage: number;
  };
  activeVobCompareJobs: Array<{
    requestId: string;
    kind: 'quick' | 'full';
    phase?: string;
    done: number;
    total: number;
  }>;
  serverHealth: SSHServerHealth[];
}

export interface SSHServerHealth {
  name: string;
  host: string;
  port: number;
  status: 'up' | 'down';
  lastCheckedAt: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
}

// Combined presence + load snapshot — see the matching comment on
// /api/presence/status in server/index.js for why this is one call rather
// than several.
export async function fetchServerStatus(): Promise<ServerStatus> {
  const res = await axios.get(`${API_BASE}/presence/status`);
  return res.data;
}

export async function fetchSettingsFromDisk(): Promise<AppSettings | null> {
  try {
    const res = await axios.get(`${API_BASE}/settings`);
    if (res.data && res.data.ok && res.data.settings) {
      const merged = { ...DEFAULT_SETTINGS, ...res.data.settings };
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(merged));
      return merged;
    }
  } catch (e) {
    console.warn('[Settings] Failed to fetch settings from disk API:', e);
  }
  return null;
}

export async function saveSettingsToDisk(settings: AppSettings): Promise<{ ok: boolean; message?: string }> {
  try {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    const res = await axios.post(`${API_BASE}/settings`, settings);
    return res.data;
  } catch (e: any) {
    console.warn('[Settings] Failed to save settings to disk API:', e);
    return { ok: false, message: e.message };
  }
}

export function loadBookmarks(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BOOKMARKS);
    if (raw) return new Set(JSON.parse(raw));
  } catch (e) {
    console.warn('Failed to load bookmarks', e);
  }
  return new Set();
}

export function saveBookmarks(bookmarks: Set<string>): void {
  try {
    localStorage.setItem(STORAGE_KEY_BOOKMARKS, JSON.stringify(Array.from(bookmarks)));
  } catch (e) {
    console.warn('Failed to save bookmarks', e);
  }
}

export async function fetchStatus(): Promise<{ meta: SyncMeta; totalCount: number; dataDir?: string; dbFilePath?: string }> {
  const resp = await axios.get(`${API_BASE}/status`);
  return resp.data;
}

export async function openDataDirectory(): Promise<{ ok: boolean; dataDir?: string }> {
  try {
    const resp = await axios.post(`${API_BASE}/open-data-dir`);
    return resp.data;
  } catch (e: any) {
    return { ok: false };
  }
}

export async function fetchAllCRs(): Promise<{ meta: SyncMeta; crs: CRItem[] }> {
  try {
    const resp = await axios.get(`${API_BASE}/crs`, { timeout: 90000 });
    if (resp.data.ok && resp.data.crs) {
      // Save offline snapshot to local storage or IndexedDB if feasible
      try {
        // Only save small meta to localStorage
        localStorage.setItem(STORAGE_KEY_LOCAL_META, JSON.stringify(resp.data.meta));
      } catch (e) {
        // Ignore quota exceeded
      }
      return resp.data;
    }
  } catch (err) {
    console.warn('[API] Server request failed, checking offline storage:', err);
    // If backend is unreachable, return empty or fallback
  }
  return { meta: { status: 'error', totalCount: 0, lastSyncTime: null, error: '서버 연결 실패' }, crs: [] };
}

export async function triggerSync(mantisUrl: string): Promise<{ meta: SyncMeta; count: number }> {
  try {
    const resp = await axios.post(`${API_BASE}/sync`, { mantisUrl }, { timeout: 90000 });
    return resp.data;
  } catch (err: any) {
    const msg = err.response?.data?.details || err.response?.data?.error || err.message;
    throw new Error(msg);
  }
}

export async function fetchCRDetail(crid: string, mantisUrl?: string, options?: { refresh?: boolean }): Promise<{ cr: CRItem; similar: CRItem[] }> {
  const params = new URLSearchParams();
  if (mantisUrl) params.set('mantisUrl', mantisUrl);
  if (options?.refresh) params.set('refresh', 'true');
  const qs = params.toString();
  const url = `${API_BASE}/cr/${crid}${qs ? `?${qs}` : ''}`;
  const resp = await axios.get(url);
  return resp.data;
}

export function getAttachmentViewUrl(fileId: string, mantisUrl?: string): string {
  const query = mantisUrl ? `?mantisUrl=${encodeURIComponent(mantisUrl)}` : '';
  return `${API_BASE}/attachment/view/${fileId}${query}`;
}

export function getAttachmentDownloadUrl(fileId: string, filename?: string, mantisUrl?: string): string {
  const params = new URLSearchParams();
  if (filename) params.set('filename', filename);
  if (mantisUrl) params.set('mantisUrl', mantisUrl);
  const qs = params.toString();
  return `${API_BASE}/attachment/download/${fileId}${qs ? `?${qs}` : ''}`;
}

export async function fetchStats(): Promise<StatsData> {
  const resp = await axios.get(`${API_BASE}/stats`);
  return resp.data;
}

export interface AIProviderStatusItem {
  key: string;
  label: string;
  available: boolean;
  ready: boolean;
  badge?: string;
  reason?: string;
  hint?: string;
  detectedKey?: string | null;
  effectiveKey?: string | null;
  hasOmnirouteCli?: boolean;
}

export async function fetchAIProvidersStatus(aiConfig?: any): Promise<{ ok: boolean; status: Record<string, AIProviderStatusItem> }> {
  const resp = await axios.get(`${API_BASE}/ai/providers-status`, { params: aiConfig });
  return resp.data;
}

export async function queryAI(
  query: string, 
  contextCrs: CRItem[], 
  aiConfig: AppSettings['ai'],
  useDeepAnalysis: boolean = false,
  sshConfig?: SSHConfig
): Promise<{ answer: string; matchedCrs?: any[]; provider?: string; fallbackNotice?: string }> {
  const resp = await axios.post(`${API_BASE}/ai/query`, {
    query,
    crs: contextCrs.slice(0, 20),
    config: {
      ...aiConfig,
      useDeepAnalysis,
      sshConfig
    }
  }, { timeout: 300000 }); // Increased timeout to 300s (5min) for deep reasoning / OmniRoute Diff models
  return resp.data.result;
}

export async function testSSH(sshConfig: SSHConfig): Promise<{ ok: boolean; message: string }> {
  try {
    const resp = await axios.post(`${API_BASE}/ssh/test`, { sshConfig }, { timeout: 15000 });
    return resp.data;
  } catch (err: any) {
    const msg = err.response?.data?.error || err.response?.data?.message || err.message;
    throw new Error(msg);
  }
}

export async function fetchFileDiff(
  sshConfig: SSHConfig, 
  filePath: string, 
  checkinLog?: string,
  sshServers?: SSHConfig[]
): Promise<DiffResult> {
  try {
    const localServers = loadSettings()?.sshServers;
    const resp = await axios.post(`${API_BASE}/ssh/diff`, {
      sshConfig,
      sshServers: sshServers || sshConfig?.servers || localServers,
      filePath,
      checkinLog
    }, { timeout: 35000 });
    return resp.data;
  } catch (err: any) {
    const msg = err.response?.data?.error || err.response?.data?.message || err.message;
    throw new Error(msg);
  }
}

// Local Diff Dataset & AI Analysis
export async function fetchCRDiffCache(crid: string): Promise<{ ok: boolean; cached: boolean; data: any }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/${crid}`);
  return resp.data;
}

// VOB-centric change history — browse cached diffs across all CRs touching one
// VOB, independent of any single CR number.
export interface VobListItem {
  vob: string;
  crCount: number;
  fileCount: number;
}

export interface VobHistoryEntry {
  crid: string;
  id?: number;
  summary: string;
  customer: string;
  module: string;
  dateSubmitted: string;
  lastUpdated: string;
  reporter: string;
  fileName: string;
  filePath: string;
  isDirectory?: boolean;
  status: string;
  hasChanges: boolean;
  error?: string | null;
  oldVersion: string;
  newVersion: string;
  unifiedDiff: string;
  fetchedAt: string | null;
  checkinLog?: string;
}

export async function fetchVobList(): Promise<{ ok: boolean; vobs: VobListItem[] }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs`);
  return resp.data;
}

export interface VobTreeNode {
  vob: string;
  baseVob: string | null;
  family: string;
  familyName: string;
  familyColor: string;
  crCount: number;
  fileCount: number;
  createdDate: string | null;
  crid: string | null;
  summary: string | null;
  historyLines?: string[];
  reporter?: string | null;
  assignee?: string | null;
  isHeuristicLink?: boolean;
  children: VobTreeNode[];
}

export interface VobTreeFamily {
  id: string;
  name: string;
  color: string;
  roots: VobTreeNode[];
}

export interface VobTreeFlatNode {
  vob: string;
  baseVob: string | null;
  family: string;
  familyName: string;
  familyColor: string;
  crCount: number;
  fileCount: number;
  createdDate: string | null;
  crid: string | null;
  summary: string | null;
  childCount: number;
}

export interface VobTreeResponse {
  ok: boolean;
  updatedAt: string;
  totalVobs: number;
  rootCount: number;
  families: VobTreeFamily[];
  roots: VobTreeNode[];
  nodes: VobTreeFlatNode[];
}

export async function fetchVobTree(refresh = false): Promise<VobTreeResponse> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs-tree${refresh ? '?refresh=true' : ''}`);
  return resp.data;
}

export interface VobRelatedCR {
  crid: string;
  id?: number;
  summary: string;
  customer: string;
  module: string;
  reporter: string;
  dateSubmitted: string;
  lastUpdated: string;
  status: string;
  fileCount: number;
  totalFiles: number;
  isCached: boolean;
  isPartial: boolean;
}

export async function fetchVobHistory(vob: string, viewTag?: string | null): Promise<{
  ok: boolean;
  vob: string;
  totalCrs: number;
  cachedCrs: number;
  uncachedCrids: string[];
  partiallyCachedCrids: string[];
  relatedCrs?: VobRelatedCR[];
  entries: VobHistoryEntry[];
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/${encodeURIComponent(vob)}/history`, {
    params: viewTag ? { viewTag } : undefined
  });
  return resp.data;
}

// Which ClearCase server(s) this VOB was last fetched from, and whether any
// of them look down right now — backs the stale-data warning banner shown
// when a user picks a VOB whose server has lost connectivity.
export async function fetchVobServerStatus(vob: string): Promise<{
  ok: boolean;
  servers: Array<{ host: string; name: string; status: 'up' | 'down' | 'unknown'; lastError: string | null }>;
  anyDown: boolean;
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/${encodeURIComponent(vob)}/server-status`);
  return resp.data;
}

// ClearCase-view-centric browsing: list every distinct view tag (e.g.
// "hyungduk_view") seen across all CRs' checkinLogs, and drill into which
// VOBs one view touched — the entry points for the "View 변경이력" tab.
export interface ViewListItem {
  view: string;
  crCount: number;
  vobCount: number;
}

export async function fetchViewList(): Promise<{ ok: boolean; views: ViewListItem[] }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/views`);
  return resp.data;
}

export async function fetchViewVobList(view: string): Promise<{ ok: boolean; view: string; vobs: VobListItem[] }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/views/${encodeURIComponent(view)}/vobs`);
  return resp.data;
}

// "VOB 비교" tab: diff two VOBs branched from the same (or any) BASE down to
// just the files that actually differ between them — e.g. B and C both split
// off A, and changes made in B never got (correctly) merged into C.
export interface VobCompareFileSide {
  hasHistory: boolean;
  crid?: string;
  reporter?: string;
  // ClearCase view tag stamped on this checkin line — see FileVersionChainItem.
  viewTag?: string | null;
  dateSubmitted?: string;
  version?: number;
  checkinLog?: string;
  content?: string;
  base64?: string;
  // The actual absolute ClearCase path THIS side's file lives under (e.g.
  // "/vobs/REL/SSW_KTC4_41A/..."), distinct from VobCompareFile.filePath
  // (the VOB-relative path used to match "the same file" across the two
  // differently-named VOBs). Needed to open this side's own version history
  // — the relative path alone can't resolve to a real ClearCase file.
  absolutePath?: string;
}

export interface VobCompareFile {
  filePath: string;
  fileName: string;
  a: VobCompareFileSide;
  b: VobCompareFileSide;
}

// Starts a VOB compare in the background on the server (one SSH round-trip
// per file per side, so this can run long) and returns a requestId to poll
// for progress/results with fetchVobCompareProgress — see that route's
// comment in server/index.js for why this isn't one blocking request.
export async function startVobCompare(
  vobA: string,
  vobB: string,
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[]
): Promise<{ ok: boolean; requestId: string }> {
  const resp = await axios.post(`${API_BASE}/diff-cache/vobs/compare`, { vobA, vobB, sshConfig, sshServers });
  return resp.data;
}

// files[].a/b here never carry content/base64 — see toLiteCompareFile in
// server/index.js. Fetch a given file's full content on demand with
// fetchVobCompareFile when the user actually opens it in the diff viewer.
export async function fetchVobCompareProgress(requestId: string, signal?: AbortSignal): Promise<{
  ok: boolean;
  done: number;
  total: number;
  files: VobCompareFile[];
  filesSkipped: Array<{ filePath: string; error: string }>;
  finished: boolean;
  error: string | null;
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/compare/${requestId}/progress`, { signal });
  return resp.data;
}

// Fetches the full content/base64 for one already-found differing file —
// kept out of fetchVobCompareProgress so polling never re-sends every
// found file's full content on every tick (see server/index.js for why).
export async function fetchVobCompareFile(requestId: string, filePath: string): Promise<{
  ok: boolean;
  file?: VobCompareFile;
  error?: string;
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/compare/${requestId}/file`, {
    params: { filePath }
  });
  return resp.data;
}

// "코드 비교": full-VOB compare across EVERY file in both VOBs (not just
// CR-attributed ones) — see compareVobsFull's comment in diff-cache.js.
// Same fire-and-poll shape as startVobCompare/fetchVobCompareProgress above.
export interface VobCompareFullFile {
  filePath: string;
  fileName: string;
  onlyIn?: 'a' | 'b';
  fromCache?: boolean;
  // Same size on both sides but a binary file, so content was never fetched
  // to check byte-equality (see compareVobsFull's comment) — shown as "같은
  // 크기(바이너리, 내용 확인 불가)" rather than silently treated as identical.
  isBinarySameSize?: boolean;
  // Same size on both sides but over compareVobsFull's source-file size cap
  // (2MB) — these are generated data dumps rather than reviewable code, so
  // content is never fetched for them either, same rationale as isBinarySameSize.
  isTooLargeSameSize?: boolean;
  a: { absolutePath: string | null; size?: number; content?: string };
  b: { absolutePath: string | null; size?: number; content?: string };
}

export async function startVobCompareFull(
  vobA: string,
  vobB: string,
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[],
  excludeBinary?: boolean
): Promise<{ ok: boolean; requestId: string }> {
  const resp = await axios.post(`${API_BASE}/diff-cache/vobs/compare-full`, { vobA, vobB, sshConfig, sshServers, excludeBinary });
  return resp.data;
}

export async function fetchVobCompareFullProgress(requestId: string, signal?: AbortSignal): Promise<{
  ok: boolean;
  phase: 'listing' | 'comparing' | 'done';
  done: number;
  total: number;
  totalFilesA?: number;
  totalFilesB?: number;
  files: VobCompareFullFile[];
  filesSkipped: Array<{ filePath: string; error: string }>;
  finished: boolean;
  error: string | null;
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/compare-full/${requestId}/progress`, { signal });
  return resp.data;
}

export async function fetchVobCompareFullFile(requestId: string, filePath: string): Promise<{
  ok: boolean;
  file?: VobCompareFullFile;
  error?: string;
}> {
  const resp = await axios.get(`${API_BASE}/diff-cache/vobs/compare-full/${requestId}/file`, {
    params: { filePath }
  });
  return resp.data;
}

export async function collectVobUncachedCRs(vob: string, crids: string[], targetFilePath?: string): Promise<{
  ok: boolean;
  // The server responds as soon as the request is accepted — the actual
  // audit (live Mantis scrape, DB save, cache reconciliation) runs in the
  // background afterward, so these counts are no longer available synchronously.
  accepted?: boolean;
  requestedCount?: number;
  queued?: number;
  auditedCount?: number;
  updatedCrsCount?: number;
  newlyDiscoveredFiles?: number;
  queuedCrids?: string[];
}> {
  const resp = await axios.post(`${API_BASE}/diff-cache/vobs/${encodeURIComponent(vob)}/collect`, {
    crids,
    targetFilePath
  });
  return resp.data;
}

// Full ClearCase version chain (0..latest) for one file, with per-version CR
// attribution and cached-diff content when already collected.
export interface FileVersionChainItem {
  version: number;
  crid: string | null;
  reporter?: string | null;
  // ClearCase view tag actually stamped on this checkin line (e.g.
  // "hyungduk_view") — distinct from `reporter` (who filed the Mantis CR,
  // not necessarily who ran the checkin). Null when this line's checkinLog
  // format carries no view field at all.
  viewTag?: string | null;
  dateSubmitted?: string | null;
  lastUpdated?: string | null;
  cached: { unifiedDiff: string; oldVersion: string; newVersion: string } | null;
}

export async function fetchFileVersionChain(
  filePath: string,
  checkinLog?: string,
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[]
): Promise<{
  ok: boolean;
  filePath: string;
  latestVersion: number | null;
  chain: FileVersionChainItem[];
}> {
  const resp = await axios.post(`${API_BASE}/diff-cache/file-version-chain`, { filePath, checkinLog, sshConfig, sshServers });
  return resp.data;
}

// Live ClearCase SSH lookups for a specific set of version numbers of one file —
// used both to list what versions exist and to load one on demand when it isn't
// already in the local diff cache.
export interface FileVersionResult {
  version: number;
  versionSuffix: string;
  content: string;
  base64: string;
  byteLength: number;
  isDirectory?: boolean;
}

export async function fetchFileVersionHistorySSH(
  sshConfig: SSHConfig | undefined,
  sshServers: SSHConfig[] | undefined,
  filePath: string,
  checkinLog?: string
): Promise<{ ok: boolean; filePath: string; versions: number[]; latestVersion: number }> {
  const resp = await axios.post(`${API_BASE}/ssh/file-version-history`, { sshConfig, sshServers, filePath, checkinLog }, { timeout: 30000 });
  return resp.data;
}

export async function fetchFileVersionsSSH(
  sshConfig: SSHConfig | undefined,
  sshServers: SSHConfig[] | undefined,
  filePath: string,
  checkinLog: string | undefined,
  versions: number[]
): Promise<{ ok: boolean; filePath: string; fileName: string; branchPath: string; results: FileVersionResult[] }> {
  const resp = await axios.post(`${API_BASE}/ssh/file-versions`, { sshConfig, sshServers, filePath, checkinLog, versions }, { timeout: 60000 });
  return resp.data;
}

export async function fetchAndCacheCRDiffAPI(
  cr: CRItem, 
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[],
  forceRefresh?: boolean
): Promise<{ ok: boolean; cached: boolean; data: any }> {
  const localServers = loadSettings()?.sshServers;
  const resp = await axios.post(`${API_BASE}/diff-cache/fetch`, { 
    cr, 
    sshConfig,
    sshServers: sshServers || sshConfig?.servers || localServers,
    forceRefresh: !!forceRefresh
  }, { timeout: 60000 });
  return resp.data;
}

export async function fetchDiffCacheStats(): Promise<{ ok: boolean; stats: any }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/stats`);
  return resp.data;
}

export async function analyzeCRDiffAPI(
  cr: CRItem,
  aiConfig: AppSettings['ai'],
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[]
): Promise<{ ok: boolean; analysis: string; provider: string; fileCount: number; cached: boolean }> {
  const localServers = loadSettings()?.sshServers;
  const resp = await axios.post(`${API_BASE}/ai/analyze-cr-diff`, {
    cr,
    sshConfig,
    sshServers: sshServers || sshConfig?.servers || localServers,
    config: aiConfig
  }, { timeout: 300000 });
  return resp.data;
}

export async function compareCRsAPI(
  crs: CRItem[],
  aiConfig: AppSettings['ai'],
  sshConfig?: SSHConfig,
  sshServers?: SSHConfig[]
): Promise<{ ok: boolean; analysis: string; provider: string; overlappingFiles: string[]; crCount: number; diffMap: any }> {
  const localServers = loadSettings()?.sshServers;
  const resp = await axios.post(`${API_BASE}/ai/compare-crs`, {
    crs,
    sshConfig,
    sshServers: sshServers || sshConfig?.servers || localServers,
    config: aiConfig
  }, { timeout: 300000 });
  return resp.data;
}

export async function startOmniRouteDaemonAPI(): Promise<{ ok: boolean; message?: string; status?: any }> {
  try {
    const resp = await axios.post(`${API_BASE}/ai/omniroute/start`, {}, { timeout: 15000 });
    return resp.data;
  } catch (err: any) {
    const msg = err.response?.data?.error || err.response?.data?.message || err.message;
    throw new Error(msg);
  }
}

export interface DiffTaskProgress {
  crid: string;
  currentFile: string;
  filePath: string;
  fileIndex: number;
  totalFiles: number;
  updatedAt?: number;
}

export interface DiffQueuedTask {
  crid: string;
  summary?: string;
  totalFiles?: number;
  status: 'queued' | 'pending';
}

export interface DiffWorkerStatus {
  enabled: boolean;
  status: 'idle' | 'running' | 'paused' | 'waiting_ssh' | 'completed';
  concurrency?: number;
  activeWorkers?: number;
  activeCrids?: string[];
  activeTasks?: DiffTaskProgress[];
  queuedTasks?: DiffQueuedTask[];
  queuedTotalCount?: number;
  currentCrid: string | null;
  totalCRs: number;
  targetCRsWithFiles: number;
  cachedCRs: number;
  remainingCRs?: number;
  priorityQueueCount?: number;
  activeCount?: number;
  pendingCount?: number;
  totalFiles: number;
  totalSizeBytes: number;
  totalSizeFormatted: string;
  percentage: number;
  lastProcessedAt: string | null;
  lastError: string | null;
}

export async function fetchDiffWorkerStatus(): Promise<{ ok: boolean; status: DiffWorkerStatus }> {
  const resp = await axios.get(`${API_BASE}/diff-cache/worker-status`);
  return resp.data;
}

export async function controlDiffWorker(enabled?: boolean, concurrency?: number): Promise<{ ok: boolean; status: DiffWorkerStatus }> {
  const resp = await axios.post(`${API_BASE}/diff-cache/worker-control`, { enabled, concurrency });
  return resp.data;
}

export async function fetchForcedTextFiles(): Promise<string[]> {
  const resp = await axios.get(`${API_BASE}/diff-cache/forced-text-files`);
  return resp.data?.files || [];
}

export async function addForcedTextFile(filePath: string, fileName?: string, crid?: string): Promise<string[]> {
  const resp = await axios.post(`${API_BASE}/diff-cache/forced-text-files`, { filePath, fileName, crid });
  return resp.data?.files || [];
}

export async function removeForcedTextFile(filePath: string, fileName?: string): Promise<string[]> {
  const resp = await axios.delete(`${API_BASE}/diff-cache/forced-text-files`, { data: { filePath, fileName } });
  return resp.data?.files || [];
}

// Issue board: a GitHub-Issues-backed "문제점 등록/반영여부 확인" board the
// user opens from the header — all content (title/body/status/comments) is
// read live from GitHub on each fetch, never cached server-side.
export interface IssueBoardItem {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  status: string;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
  htmlUrl: string;
}

export interface IssueBoardComment {
  id: number;
  author: string;
  authorAvatar: string | null;
  body: string;
  createdAt: string;
}

export async function fetchIssueBoardConfig(): Promise<{ ok: boolean; configured: boolean }> {
  const resp = await axios.get(`${API_BASE}/issue-board/config`);
  return resp.data;
}

export async function saveIssueBoardToken(token: string): Promise<{ ok: boolean; error?: string }> {
  const resp = await axios.post(`${API_BASE}/issue-board/config`, { token });
  return resp.data;
}

export async function fetchIssueBoardIssues(): Promise<{ ok: boolean; issues: IssueBoardItem[] }> {
  const resp = await axios.get(`${API_BASE}/issue-board/issues`);
  return resp.data;
}

export async function createIssueBoardIssue(title: string, body: string): Promise<{ ok: boolean; issue?: IssueBoardItem; error?: string }> {
  const resp = await axios.post(`${API_BASE}/issue-board/issues`, { title, body });
  return resp.data;
}

export async function fetchIssueBoardComments(issueNumber: number): Promise<{ ok: boolean; comments: IssueBoardComment[] }> {
  const resp = await axios.get(`${API_BASE}/issue-board/issues/${issueNumber}/comments`);
  return resp.data;
}
