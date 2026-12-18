import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { Worker } from 'worker_threads';
import { fetchFileDiffSSH, findCheckinLogEntry } from './ssh.js';
import { sshPool } from './ssh-pool.js';
import { DATA_DIR, ROOT_DIR } from './paths.js';
import { toLiteCache, getLiteMetaPath } from './cache-lite.js';
import { loadForcedTextFiles, saveForcedTextFiles, isForcedTextFile, isBinaryFile, BINARY_FILE_RE } from './binary-utils.js';

export { loadForcedTextFiles, saveForcedTextFiles, isForcedTextFile, isBinaryFile, BINARY_FILE_RE };

// See the matching comment in server/paths.js for why this isn't named
// __dirname (the dev/web Babel build transpiles import.meta.url to a
// CommonJS equivalent, which broke under that name).
const _moduleDirname = path.dirname(fileURLToPath(import.meta.url));

// A cache file below this size is parsed inline (JSON.parse cost is trivial
// enough that spinning up a worker round-trip would be pure overhead).
// Above it, parsing happens on the dedicated worker thread below so a
// large CR's multi-second JSON.parse never blocks the main event loop —
// see json-parse-worker.js for why this matters.
const WORKER_PARSE_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5MB

let jsonParseWorker = null;
let workerRequestId = 0;
const pendingWorkerRequests = new Map();

function getJsonParseWorker() {
  if (jsonParseWorker) return jsonParseWorker;
  jsonParseWorker = new Worker(path.join(_moduleDirname, 'json-parse-worker.js'), {
    execArgv: ['--max-old-space-size=4096'],
    resourceLimits: { maxOldSpaceSizeMb: 4096 }
  });
  jsonParseWorker.on('message', (msg) => {
    const pending = pendingWorkerRequests.get(msg.id);
    if (!pending) return;
    pendingWorkerRequests.delete(msg.id);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error));
  });
  jsonParseWorker.on('error', (err) => {
    console.error('[jsonParseWorker error]', err);
    for (const pending of pendingWorkerRequests.values()) pending.reject(err);
    pendingWorkerRequests.clear();
    jsonParseWorker = null;
  });
  jsonParseWorker.on('exit', (code) => {
    if (code !== 0) {
      console.warn(`[jsonParseWorker exit] Exited with code ${code}`);
      for (const pending of pendingWorkerRequests.values()) {
        pending.reject(new Error(`Worker exited with code ${code}`));
      }
      pendingWorkerRequests.clear();
    }
    jsonParseWorker = null;
  });
  return jsonParseWorker;
}

/**
 * Spin up the parse/stringify worker threads immediately at server startup
 * instead of lazily on the first large-cache read. Spawning a worker_thread
 * (loading its module, starting its own V8 isolate) is itself a real cost —
 * on Windows in this environment, on the order of several seconds — so
 * paying it once during startup means the first real request that happens
 * to hit a large CR isn't also stuck waiting for the worker to come up.
 */
export function prewarmDiffCacheWorkers() {
  try { getJsonParseWorker(); } catch (e) {}
  try { getJsonStringifyWorker(); } catch (e) {}
}

// Parse a JSON file off the main thread. Falls back to inline sync parsing
// if the worker itself fails to start (e.g. sandboxed/restricted environment)
// so a worker_threads issue never turns into a total cache-read failure.
function parseJsonFileOffThread(filePath) {
  return new Promise((resolve) => {
    let settled = false;
    const finishInline = () => {
      if (settled) return;
      settled = true;
      try {
        const content = fs.readFileSync(filePath, 'utf8');
        resolve({ ok: true, parsed: JSON.parse(content), sizeBytes: Buffer.byteLength(content, 'utf8') });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    };

    try {
      const worker = getJsonParseWorker();
      const id = ++workerRequestId;
      pendingWorkerRequests.set(id, {
        resolve: (msg) => { if (!settled) { settled = true; resolve(msg); } },
        reject: () => finishInline()
      });
      worker.postMessage({ id, filePath });
    } catch (err) {
      finishInline();
    }
  });
}

// Mirror of the parse worker, for JSON.stringify + write of large payloads —
// see json-stringify-worker.js.
let jsonStringifyWorker = null;
let stringifyRequestId = 0;
const pendingStringifyRequests = new Map();

function getJsonStringifyWorker() {
  if (jsonStringifyWorker) return jsonStringifyWorker;
  jsonStringifyWorker = new Worker(path.join(_moduleDirname, 'json-stringify-worker.js'), {
    execArgv: ['--max-old-space-size=4096'],
    resourceLimits: { maxOldSpaceSizeMb: 4096 }
  });
  jsonStringifyWorker.on('message', (msg) => {
    const pending = pendingStringifyRequests.get(msg.id);
    if (!pending) return;
    pendingStringifyRequests.delete(msg.id);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error));
  });
  jsonStringifyWorker.on('error', (err) => {
    console.error('[jsonStringifyWorker error]', err);
    for (const pending of pendingStringifyRequests.values()) pending.reject(err);
    pendingStringifyRequests.clear();
    jsonStringifyWorker = null;
  });
  jsonStringifyWorker.on('exit', (code) => {
    if (code !== 0) {
      console.warn(`[jsonStringifyWorker exit] Exited with code ${code}`);
      for (const pending of pendingStringifyRequests.values()) {
        pending.reject(new Error(`Worker exited with code ${code}`));
      }
      pendingStringifyRequests.clear();
    }
    jsonStringifyWorker = null;
  });
  return jsonStringifyWorker;
}

function stringifyAndWriteOffThread(filePath, diffData) {
  return new Promise((resolve) => {
    let settled = false;
    const finishInline = () => {
      if (settled) return;
      settled = true;
      try {
        const jsonStr = JSON.stringify(diffData);
        fs.writeFileSync(filePath, jsonStr, 'utf8');
        resolve({ ok: true, sizeBytes: Buffer.byteLength(jsonStr, 'utf8') });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    };

    try {
      const worker = getJsonStringifyWorker();
      const id = ++stringifyRequestId;
      pendingStringifyRequests.set(id, {
        resolve: (msg) => { if (!settled) { settled = true; resolve(msg); } },
        reject: () => finishInline()
      });
      worker.postMessage({ id, filePath, diffData });
    } catch (err) {
      finishInline();
    }
  });
}

export const DIFF_CACHE_DIR = path.join(DATA_DIR, 'diff_cache');

// Ensure diff_cache directory exists in writable location
if (!fs.existsSync(DIFF_CACHE_DIR)) {
  try {
    fs.mkdirSync(DIFF_CACHE_DIR, { recursive: true });
  } catch (e) {
    console.warn('[DiffCache] Warning creating diff cache dir:', e.message);
  }
}

// In-Memory Fast Cache Index (crid -> { sizeBytes, cachedAt, fileCount, mtimeMs })
const cacheIndex = new Map();
let totalCachedFiles = 0;
let totalCachedBytes = 0;
let isIndexInitialized = false;

export function initCacheIndex(forceReset = false) {
  if (isIndexInitialized && !forceReset) return;
  isIndexInitialized = true;
  cacheIndex.clear();
  totalCachedFiles = 0;
  totalCachedBytes = 0;
  if (!fs.existsSync(DIFF_CACHE_DIR)) return;

  // Only stat() here — with thousands of cache files this alone is already
  // a real synchronous cost, and reading the first couple KB of every one
  // of them (to also learn fileCount up front) turned a ~1s scan into a
  // 6+ second one on a real dataset, blocking the server's very first
  // request right after startup. fileCount starts undefined (meaning
  // "unknown, treat as incomplete" per the callers below) and gets filled
  // in lazily the moment each CR's cache is actually read through
  // getCRDiffCache/getCRDiffCacheAsync, which every real code path already
  // goes through before trusting a cache as complete.
  try {
    const files = fs.readdirSync(DIFF_CACHE_DIR);
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const crid = f.slice(0, -5);
      const fullPath = path.join(DIFF_CACHE_DIR, f);
      try {
        const stat = fs.statSync(fullPath);
        cacheIndex.set(crid, {
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
          cachedAt: new Date(stat.mtimeMs).toISOString(),
          fileCount: undefined
        });
        totalCachedBytes += stat.size;
      } catch (e) {}
    }
  } catch (err) {
    console.warn('[DiffCache] Error initializing cache index:', err.message);
  }
}

export function addForcedTextFile(filePath, fileName, crid) {
  const current = new Set(loadForcedTextFiles());
  const candidates = [filePath, fileName].filter(Boolean).map(s => String(s).trim().toLowerCase());
  for (const c of candidates) {
    current.add(c);
    const base = c.split('/').pop();
    if (base) current.add(base);
  }
  const saved = saveForcedTextFiles(Array.from(current));

  // If crid provided, clean up any status: 'binary' in diff_cache/{crid}.json
  if (crid) {
    try {
      const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
      const cachePath = path.join(DIFF_CACHE_DIR, `${safeId}.json`);
      if (fs.existsSync(cachePath)) {
        const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (cache && Array.isArray(cache.files)) {
          let modified = false;
          cache.files = cache.files.filter(f => {
            const matches = candidates.includes((f.filePath || '').toLowerCase()) ||
                            candidates.includes((f.fileName || '').toLowerCase()) ||
                            candidates.includes(((f.filePath || '').split('/').pop() || '').toLowerCase());
            if (matches && f.status === 'binary') {
              modified = true;
              return false; // remove so it can be re-collected as text diff
            }
            return true;
          });
          if (modified) {
            fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2), 'utf8');
            console.log(`[DiffCache] Removed binary entry for ${filePath} from CR #${crid} cache.`);
          }
        }
      }
    } catch (e) {
      console.warn(`[DiffCache] Failed to clean binary entry in CR #${crid}:`, e.message);
    }
  }

  return saved;
}

export function removeForcedTextFile(filePath, fileName) {
  const current = new Set(loadForcedTextFiles());
  const candidates = [filePath, fileName].filter(Boolean).map(s => String(s).trim().toLowerCase());
  for (const c of candidates) {
    current.delete(c);
    const base = c.split('/').pop();
    if (base) current.delete(base);
  }
  return saveForcedTextFiles(Array.from(current));
}

const BINARY_EXTS = new Set([
  '.exe', '.o', '.a', '.so', '.dll', '.tar', '.gz', '.zip', 
  '.class', '.jar', '.png', '.jpg', '.jpeg', '.gif', '.pdf', 
  '.bin'
]);

const KNOWN_CODE_EXTS = new Set([
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 's', 'asm',
  'sh', 'bash', 'csh', 'ksh', 'tcsh', 'py', 'pl', 'pm', 'rb',
  'java', 'go', 'rs', 'js', 'ts', 'jsx', 'tsx', 'json', 'xml',
  'yaml', 'yml', 'sql', 'tbl', 'awk', 'sed', 'mk', 'mak',
  'cfg', 'conf', 'ini', 'properties', 'txt', 'md', 'csv', 'log',
  'diff', 'patch', 'pc', 'ec', 'sqc', 'def', 'idl', 'dat', 'fmt',
  'ctl', 'dg', 'xdb', 'ucf', 'tab', 'dil', 'rlt'
]);

/**
 * Determine if an entry is a ClearCase directory element or branch activity rather than a source file
 */
export function isDirectoryElement(fileName, filePath = '', unifiedDiff = '') {
  const fn = (fileName || '').toLowerCase().trim();
  const fp = (filePath || '').toLowerCase().trim();
  if (!fn && !fp) return false;

  const cleanName = fn.split('/').pop() || fn;
  const cleanPathName = fp.split('/').pop() || '';

  // Dummy elements (e.g. xxxx) or ClearCase branch activity names
  if (cleanName === 'xxxx' || cleanPathName === 'xxxx') return true;
  if (fn.startsWith('crdb') || fn.startsWith('cr_') || fp.includes('/crdb') || fp.includes('/cr_')) return true;
  // Explicit directory marker in unified diff
  if (unifiedDiff && unifiedDiff.includes('[DIRECTORY:')) return true;

  // Platform/arch directories (e.g. Linux_2.6.32_ICC, SunOS_5.10, etc.)
  if (/^(linux|sunos|aix|hp-ux|solaris)_/i.test(cleanName) || /^(linux|sunos|aix|hp-ux|solaris)_/i.test(cleanPathName)) return true;

  return false;
}

/**
 * Extract modified function and method names from unified diff hunks
 */
export function extractModifiedSymbolsFromDiff(unifiedDiff) {
  if (!unifiedDiff || typeof unifiedDiff !== 'string') return [];
  const symbols = new Set();

  // Pattern 1: Unified diff hunk headers: @@ -10,5 +10,7 @@ int function_name(...)
  const hunkHeaderRegex = /@@\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@\s*(.*)/g;
  let match;
  while ((match = hunkHeaderRegex.exec(unifiedDiff)) !== null) {
    const rawContext = (match[1] || '').trim();
    if (rawContext) {
      const fnMatch = rawContext.match(/(?:(?:void|int|bool|char|double|float|auto|func|def|function|public|private|protected|static|inline|virtual)\s+)+([a-zA-Z0-9_:]+)\s*\(/);
      if (fnMatch && fnMatch[1]) {
        symbols.add(fnMatch[1]);
      } else {
        const cleanContext = rawContext.replace(/[\{\}\;].*$/, '').trim();
        if (cleanContext.length > 2 && cleanContext.length < 80 && /[a-zA-Z_]/.test(cleanContext)) {
          symbols.add(cleanContext);
        }
      }
    }
  }

  // Pattern 2: Changed lines with function declarations (+ void foo())
  const funcDeclRegex = /^\+\s*(?:(?:void|int|bool|char|double|float|auto|func|def|function|static)\s+)+([a-zA-Z0-9_:]+)\s*\([^;]*\)\s*\{?/gm;
  while ((match = funcDeclRegex.exec(unifiedDiff)) !== null) {
    if (match[1] && !['if', 'for', 'while', 'switch', 'catch'].includes(match[1])) {
      symbols.add(match[1]);
    }
  }

  return Array.from(symbols).slice(0, 50);
}

function getCacheFilePath(crid) {
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  return path.join(DIFF_CACHE_DIR, `${safeId}.json`);
}

/**
 * Check if a CR has cached diff in memory (0ms, 0 disk I/O)
 */
export function hasCRDiffCache(crid) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  return cacheIndex.has(safeId);
}

/**
 * Get cached diffs for a CR from local disk
 */
export function getCRDiffCache(crid) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');

  let filePath = path.join(DIFF_CACHE_DIR, `${safeId}.json`);
  if (!fs.existsSync(filePath) && ROOT_DIR) {
    const fallback = path.join(ROOT_DIR, 'data', 'diff_cache', `${safeId}.json`);
    if (fs.existsSync(fallback)) {
      filePath = fallback;
    }
  }
  if (fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(content);

      // Filter out directory elements and branch pseudo-elements from files list
      if (parsed && Array.isArray(parsed.files)) {
        parsed.files = filterOutDirectoryEntries(parsed.files);
      }

      // Keep index updated
      if (parsed.cachedAt) {
        cacheIndex.set(safeId, {
          sizeBytes: Buffer.byteLength(content),
          fileCount: (parsed.files || []).length,
          cachedAt: parsed.cachedAt
        });
      }
      return parsed;
    } catch (e) {
      console.warn(`[DiffCache] Corrupted cache for CR #${crid}:`, e.message);
      return null;
    }
  }
  return null;
}

// Shared post-processing: drop directory elements / branch pseudo-entries and
// entries that are actually a parent directory of another entry in the same
// list. O(n) via parent Set lookup instead of O(n^2) Array#some scan, which
// matters once a single CR's cache reaches hundreds of files.
function filterOutDirectoryEntries(files) {
  if (!Array.isArray(files) || files.length === 0) return files || [];
  const pathSet = new Set(files.map(f => f.filePath || f.fileName || '').filter(Boolean));
  const dirPaths = new Set();
  for (const p of pathSet) {
    let parent = p;
    let slashIdx;
    while ((slashIdx = parent.lastIndexOf('/')) > 0) {
      parent = parent.slice(0, slashIdx);
      if (pathSet.has(parent)) dirPaths.add(parent);
    }
  }
  return files.filter(f => {
    if (f.isDirectory) return false;
    if (isDirectoryElement(f.fileName, f.filePath, f.unifiedDiff)) return false;
    const fp = f.filePath || f.fileName || '';
    if (fp && dirPaths.has(fp)) return false;
    return true;
  });
}

/**
 * Sanitize diffData before writing to disk:
 * 1. Filter out directory/dummy elements (including 'xxxx')
 * 2. Empty diff text for binary files and set status: 'binary'
 * 3. Truncate oversized diffs (>256KB) to prevent cache bloat and OOM
 */
export function sanitizeDiffData(diffData) {
  if (!diffData || !Array.isArray(diffData.files)) return diffData;
  const filtered = filterOutDirectoryEntries(diffData.files);
  const sanitized = filtered.map(f => {
    if (!f) return f;
    if (isBinaryFile(f.fileName, f.filePath)) {
      return {
        ...f,
        status: 'binary',
        unifiedDiff: '',
        oldVersion: '',
        newVersion: ''
      };
    }
    if (typeof f.unifiedDiff === 'string' && f.unifiedDiff.length > 256 * 1024) {
      return {
        ...f,
        unifiedDiff: f.unifiedDiff.slice(0, 256 * 1024) + '\n\n... [Diff truncated: file exceeds 256KB limit to preserve system memory] ...'
      };
    }
    return f;
  });
  return { ...diffData, files: sanitized };
}

/**
 * Async twin of getCRDiffCache, for callers that run inside the background
 * indexer's loop and must not block the event loop. A CR's cache file can
 * legitimately reach several hundred MB (a release-style CR with 1000+
 * files, each carrying a full unified diff) — fs.readFileSync + JSON.parse
 * on a file that size stalls the whole process for multiple seconds, and
 * with several concurrent workers each doing that to their own large CR,
 * the server can become unresponsive to every other request for a stretch.
 * Reading async keeps the disk I/O off the event loop; files above
 * WORKER_PARSE_THRESHOLD_BYTES additionally have their JSON.parse done on a
 * separate worker thread so even that CPU cost doesn't stall anything else
 * the server is doing.
 */
export async function getCRDiffCacheAsync(crid) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');

  let filePath = path.join(DIFF_CACHE_DIR, `${safeId}.json`);
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    if (ROOT_DIR) {
      const fallback = path.join(ROOT_DIR, 'data', 'diff_cache', `${safeId}.json`);
      try {
        stat = await fs.promises.stat(fallback);
        filePath = fallback;
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  try {
    let parsed, sizeBytes;
    if (stat.size >= WORKER_PARSE_THRESHOLD_BYTES) {
      const result = await parseJsonFileOffThread(filePath);
      if (!result.ok) throw new Error(result.error);
      parsed = result.parsed;
      sizeBytes = result.sizeBytes;
    } else {
      const content = await fs.promises.readFile(filePath, 'utf8');
      parsed = JSON.parse(content);
      sizeBytes = Buffer.byteLength(content, 'utf8');
    }

    if (parsed && Array.isArray(parsed.files)) {
      parsed.files = filterOutDirectoryEntries(parsed.files);
    }
    if (parsed.cachedAt) {
      cacheIndex.set(safeId, {
        sizeBytes,
        fileCount: (parsed.files || []).length,
        isComplete: parsed.isComplete === true,
        cachedAt: parsed.cachedAt,
        mtimeMs: stat.mtimeMs
      });
    }
    return parsed;
  } catch (e) {
    console.warn(`[DiffCache] Corrupted cache for CR #${crid}:`, e.message);
    return null;
  }
}

/**
 * Ultra-fast, lightweight read of CR diff cache: returns file metadata and status
 * with unifiedDiff stripped. Reads from the dedicated _meta/<crid>.json sidecar
 * (<20KB, 0ms latency, zero worker overhead).
 * Used by VOB History, audit sweeps, and cache reconciliation where diff text is not needed.
 */
export async function getCRDiffCacheLiteAsync(crid) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');

  const metaDir = path.join(DIFF_CACHE_DIR, '_meta');
  const metaFilePath = path.join(metaDir, `${safeId}.json`);

  // 1. Try reading sidecar first (<20KB, 0ms, zero worker overhead)
  try {
    const content = await fs.promises.readFile(metaFilePath, 'utf8');
    const parsed = JSON.parse(content);
    if (parsed && Array.isArray(parsed.files)) {
      parsed.files = filterOutDirectoryEntries(parsed.files);
    }
    return parsed;
  } catch (_) {}

  // Check fallback root dir for sidecar
  if (ROOT_DIR) {
    const fallbackMeta = path.join(ROOT_DIR, 'data', 'diff_cache', '_meta', `${safeId}.json`);
    try {
      const content = await fs.promises.readFile(fallbackMeta, 'utf8');
      const parsed = JSON.parse(content);
      if (parsed && Array.isArray(parsed.files)) {
        parsed.files = filterOutDirectoryEntries(parsed.files);
      }
      return parsed;
    } catch (_) {}
  }

  // 2. Fallback: read full cache, create sidecar for future queries, and return lite view
  const fullCache = await getCRDiffCacheAsync(crid);
  if (!fullCache) return null;
  const lite = toLiteCache(fullCache);
  try {
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
    await fs.promises.writeFile(metaFilePath, JSON.stringify(lite), 'utf8');
  } catch (_) {}
  return lite;
}

/**
 * Save diffs for a CR to local disk (Asynchronous write + In-Memory Index update)
 */
export function saveCRDiffCache(crid, diffData) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  const filePath = path.join(DIFF_CACHE_DIR, `${safeId}.json`);
  const cleanData = sanitizeDiffData(diffData);

  try {
    const jsonStr = JSON.stringify(cleanData);
    const sizeBytes = Buffer.byteLength(jsonStr, 'utf8');
    const fileCount = Array.isArray(cleanData.files) ? cleanData.files.length : 0;

    // Asynchronous non-blocking write to avoid freezing the Node event loop
    fs.writeFile(filePath, jsonStr, 'utf8', (err) => {
      if (err) console.error(`[DiffCache] Async write error for CR #${crid}:`, err.message);
    });

    // Also save lightweight metadata sidecar
    try {
      const metaDir = path.join(DIFF_CACHE_DIR, '_meta');
      if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
      const metaFilePath = path.join(metaDir, `${safeId}.json`);
      const liteData = toLiteCache(cleanData);
      fs.writeFile(metaFilePath, JSON.stringify(liteData), 'utf8', () => {});
    } catch (_) {}

    // Immediate in-memory index update (0ms availability for all subsequent queries)
    const existing = cacheIndex.get(safeId);
    if (existing) {
      totalCachedBytes -= (existing.sizeBytes || 0);
      totalCachedFiles -= (existing.fileCount || 0);
    }
    cacheIndex.set(safeId, {
      sizeBytes,
      fileCount,
      isComplete: cleanData.isComplete === true,
      cachedAt: cleanData.cachedAt || new Date().toISOString(),
      mtimeMs: Date.now()
    });
    totalCachedBytes += sizeBytes;
    totalCachedFiles += fileCount;
    return true;
  } catch (e) {
    console.error(`[DiffCache] Failed to write cache for CR #${crid}:`, e.message);
    return false;
  }
}

/**
 * Async twin of saveCRDiffCache for the background indexer's own save path.
 * A large CR's payload (hundreds of files, each with a full unified diff)
 * makes JSON.stringify itself a multi-second synchronous CPU cost — moving
 * it to the same worker thread used for parsing keeps that off the main
 * event loop too, matching getCRDiffCacheAsync's read-side handling.
 */
export async function saveCRDiffCacheAsync(crid, diffData) {
  if (!isIndexInitialized) initCacheIndex();
  const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  const filePath = path.join(DIFF_CACHE_DIR, `${safeId}.json`);
  const cleanData = sanitizeDiffData(diffData);
  const fileCount = Array.isArray(cleanData.files) ? cleanData.files.length : 0;

  try {
    // Rough size estimate to decide worker vs. inline without stringifying
    // twice — good enough since this only gates which code path runs.
    const estimatedSize = fileCount * 50000; // ~50KB/file average is a safe over-estimate for routing purposes
    let sizeBytes;
    if (estimatedSize >= WORKER_PARSE_THRESHOLD_BYTES) {
      const result = await stringifyAndWriteOffThread(filePath, cleanData);
      if (!result.ok) throw new Error(result.error);
      sizeBytes = result.sizeBytes;
    } else {
      const jsonStr = JSON.stringify(cleanData);
      sizeBytes = Buffer.byteLength(jsonStr, 'utf8');
      await fs.promises.writeFile(filePath, jsonStr, 'utf8');
    }

    // Also save lightweight metadata sidecar
    try {
      const metaDir = path.join(DIFF_CACHE_DIR, '_meta');
      if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
      const metaFilePath = path.join(metaDir, `${safeId}.json`);
      const liteData = toLiteCache(cleanData);
      await fs.promises.writeFile(metaFilePath, JSON.stringify(liteData), 'utf8');
    } catch (_) {}

    const existing = cacheIndex.get(safeId);
    if (existing) {
      totalCachedBytes -= (existing.sizeBytes || 0);
      totalCachedFiles -= (existing.fileCount || 0);
    }
    cacheIndex.set(safeId, {
      sizeBytes,
      fileCount,
      isComplete: cleanData.isComplete === true,
      cachedAt: cleanData.cachedAt || new Date().toISOString(),
      mtimeMs: Date.now()
    });
    totalCachedBytes += sizeBytes;
    totalCachedFiles += fileCount;
    return true;
  } catch (e) {
    console.error(`[DiffCache] Failed to write cache async for CR #${crid}:`, e.message);
    return false;
  }
}

/**
 * Delete a CR diff cache from disk and memory index
 */
export function deleteCRDiffCache(crid) {
  if (!isIndexInitialized) initCacheIndex();
  const rawStr = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  if (!rawStr) return false;

  const paddedStr = rawStr.padStart(7, '0');
  const unpaddedStr = String(parseInt(rawStr, 10) || rawStr);
  const idVariants = Array.from(new Set([rawStr, paddedStr, unpaddedStr]));

  let anyDeleted = false;
  for (const id of idVariants) {
    const candidatePaths = [
      path.join(DIFF_CACHE_DIR, `${id}.json`),
      path.join(DIFF_CACHE_DIR, '_meta', `${id}.json`)
    ];
    if (ROOT_DIR) {
      candidatePaths.push(path.join(ROOT_DIR, 'data', 'diff_cache', `${id}.json`));
      candidatePaths.push(path.join(ROOT_DIR, 'data', 'diff_cache', '_meta', `${id}.json`));
    }

    for (const filePath of candidatePaths) {
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
          anyDeleted = true;
        } catch (e) {
          console.warn(`[DiffCache] Error unlinking ${filePath}:`, e.message);
        }
      }
    }

    const existing = cacheIndex.get(id);
    if (existing) {
      totalCachedBytes -= (existing.sizeBytes || 0);
      totalCachedFiles -= (existing.fileCount || 0);
      cacheIndex.delete(id);
      anyDeleted = true;
    }
  }

  if (anyDeleted) {
    console.log(`[DiffCache] Deleted diff cache for CR #${crid}`);
  }
  return anyDeleted;
}

export function normalizeCrid(crid) {
  if (!crid) return '';
  const clean = String(crid).replace(/^[#\s]+/, '').trim();
  const num = parseInt(clean, 10);
  return isNaN(num) ? clean : String(num).padStart(7, '0');
}

// In-flight promise map to deduplicate concurrent requests for the exact same CR
const inFlightCRDiffPromises = new Map();

/**
 * Fetch and cache diffs for a CR using SSH. maxFiles defaults to unlimited —
 * a CR's filePaths can legitimately run into the hundreds or low thousands
 * (e.g. a single large release/deployment check-in touching every Makefile
 * across several VOBs), and capping collection at a small fixed number left
 * those CRs permanently showing only a handful of files while the cache
 * entry itself was marked complete, silently hiding the rest from VOB
 * history and anything else that reads the cache. Files are still fetched
 * one at a time with a yield between each, so an unlimited count doesn't
 * flood the SSH pool — it just takes longer for very large CRs.
 */
export async function fetchAndCacheCRDiff(cr, sshConfig, maxFiles = Infinity, forceRefresh = false, targetVob = null, onFileProgress = null, targetFilePath = null) {
  if (!cr || !cr.crid) return null;
  const crid = cr.crid;
  const normId = normalizeCrid(crid);

  // If a full-fetch for this exact CR is already in-flight, reuse its existing promise to prevent duplicate SSH round-trips
  if (inFlightCRDiffPromises.has(normId) && !targetFilePath && !forceRefresh) {
    console.log(`[DiffCache] CR #${normId} is already actively being fetched in another worker/request. Awaiting existing promise...`);
    return inFlightCRDiffPromises.get(normId);
  }

  const executionPromise = (async () => {

  // 1. Check existing cache
  const cached = await getCRDiffCacheAsync(crid);
  // Files already successfully cached, keyed by filePath — reused below so a
  // partial cache (e.g. one saved back when collection was capped at 5-10
  // files per CR) only fetches what's actually MISSING over SSH instead of
  // re-fetching everything from scratch. forceRefresh bypasses this and
  // always re-fetches every file (used when the user explicitly retries a
  // failed file).
  const alreadyCachedByPath = new Map();
  if (cached && Array.isArray(cached.files)) {
    for (const f of cached.files) {
      if (f.status === 'success' && f.filePath) alreadyCachedByPath.set(f.filePath, f);
    }
  }

  // If a specific target file was requested, remove it from alreadyCachedByPath so it is always re-fetched
  if (targetFilePath && alreadyCachedByPath.has(targetFilePath)) {
    alreadyCachedByPath.delete(targetFilePath);
  }

  if (cached && cached.files && cached.files.length > 0 && !forceRefresh) {
    // Smart incremental update: ClearCase version diffs are immutable, so the
    // only thing that can make an already-"success" cached file stale is a
    // NEW checkin landing on it after it was cached (same file, same CR,
    // more versions appended to checkinLog since). Comparing checkinLog text
    // is cheap (one string compare) and catches that regardless of whether
    // cr.lastUpdated/cached.cachedAt were ever touched — gating this on
    // "Mantis ticket's lastUpdated moved" (as this used to) missed the exact
    // case that matters: a file re-checked in with no Mantis-side ticket
    // edit at all (confirmed: crdb00016126/filemanager.c kept checking in
    // for months after its cache entry was written, lastUpdated never
    // reflected that, so the stale v10 cache silently never got picked up
    // for re-fetch no matter how many times "재수집" ran).
    // If checkinLog is unchanged character-for-character, NO files changed
    // in ClearCase at all — skip the per-file scan below entirely. Only when
    // it differs is there any need to find out WHICH files' versions moved,
    // and even then only those specific files are invalidated — every other
    // already-cached file is still reused as-is, keeping this the cheapest
    // "did anything actually change" check available short of re-fetching.
    const currentCheckinLog = (cr.checkinLog || '').trim();
    const cachedCheckinLog = (cached.checkinLog || '').trim();
    if (cachedCheckinLog && currentCheckinLog && cachedCheckinLog !== currentCheckinLog) {
      let invalidatedCount = 0;
      for (const [filePath, cachedFile] of alreadyCachedByPath.entries()) {
        const logEntry = findCheckinLogEntry(currentCheckinLog, filePath);
        if (logEntry) {
          let parsedVer = String(cachedFile.newVersion || cachedFile.currVersion || '').trim();
          if (!parsedVer && cachedFile.unifiedDiff) {
            const diffHeaderMatch = cachedFile.unifiedDiff.match(/\+\+\+ [^\t\n]+@@([^\t\n\r]+)/);
            if (diffHeaderMatch) parsedVer = diffHeaderMatch[1].trim();
          }

          const matchesVersion = parsedVer && (
            parsedVer.endsWith(`/${logEntry.verNum}`) ||
            parsedVer === String(logEntry.verNum) ||
            parsedVer.endsWith(`/${logEntry.branchPath}/${logEntry.verNum}`) ||
            parsedVer.includes(`/${logEntry.verNum}`)
          );

          if (!matchesVersion && parsedVer) {
            alreadyCachedByPath.delete(filePath);
            invalidatedCount++;
          }
        }
      }
      console.log(`[DiffCache] CR #${crid} checkinLog changed since last cache. Retained ${alreadyCachedByPath.size} unchanged files, re-fetching ${invalidatedCount} modified/new files.`);
    }

    // Still also refresh Mantis-side metadata (summary/module/etc.) whenever
    // the ticket itself was edited there, independent of whether any file
    // needed re-fetching above — a pure metadata edit with no new checkins
    // otherwise never got its cached copy updated at all.
    let modifiedInMantis = false;
    if (cr.lastUpdated && cached.cachedAt) {
      const crTime = new Date(cr.lastUpdated).getTime();
      const cacheTime = new Date(cached.cachedAt).getTime();
      if (!isNaN(crTime) && !isNaN(cacheTime) && crTime > cacheTime) {
        modifiedInMantis = true;
      }
    }

    const crFileCount = (cr.files || []).length;
    const hasErrors = cached.files.some(f => f.status === 'error');
    const allFilesCached = crFileCount === 0 || (cr.filePaths && cr.filePaths.length === crFileCount
      ? cr.filePaths.every(fp => alreadyCachedByPath.has(fp))
      : cr.files.every(fn => Array.from(alreadyCachedByPath.keys()).some(fp => fp.endsWith('/' + fn) || fp === fn)));

    if (!hasErrors && allFilesCached && alreadyCachedByPath.size >= crFileCount) {
      if (modifiedInMantis) {
        cached.summary = cr.summary || cached.summary;
        cached.cleanSummary = cr.cleanSummary || cached.cleanSummary;
        cached.module = cr.module || cached.module;
        cached.customer = cr.customer || cached.customer;
        cached.checkinLog = cr.checkinLog || cached.checkinLog;
        cached.description = cr.description || cached.description || '';
        cached.stepsToReproduce = cr.stepsToReproduce || cached.stepsToReproduce || '';
        cached.additionalInfo = cr.additionalInfo || cached.additionalInfo || '';
        cached.cachedAt = new Date().toISOString();
        await saveCRDiffCacheAsync(crid, cached);
      }
      return cached;
    }
    console.log(`[DiffCache] CR #${crid} has ${alreadyCachedByPath.size}/${crFileCount} files cached. Fetching only missing/changed files...`);
  }

  let servers = Array.isArray(sshConfig) 
    ? sshConfig 
    : (sshConfig?.servers || (sshConfig?.host ? [sshConfig] : []));

  // Also include backgroundDiffIndexer servers if available to guarantee multi-server coverage
  if (backgroundDiffIndexer?.sshConfig) {
    const bgServers = Array.isArray(backgroundDiffIndexer.sshConfig)
      ? backgroundDiffIndexer.sshConfig
      : (backgroundDiffIndexer.sshConfig?.servers || (backgroundDiffIndexer.sshConfig?.host ? [backgroundDiffIndexer.sshConfig] : []));
    servers = [...servers, ...bgServers];
  }

  // Deduplicate servers by host:port:username
  const serverMap = new Map();
  for (const s of servers) {
    if (!s || !s.host || s.enabled === false) continue;
    const key = `${s.host}:${s.port || 22}:${s.username || ''}`;
    if (!serverMap.has(key)) {
      serverMap.set(key, { ...s });
    } else {
      const ex = serverMap.get(key);
      if (!ex.password && s.password) serverMap.set(key, { ...ex, ...s });
    }
  }
  const validServers = Array.from(serverMap.values());

  if (validServers.length === 0) {
    throw new Error('SSH 설정이 구성되지 않아 ClearCase 서버에서 소스코드를 가져올 수 없습니다.');
  }

  const files = cr.files || [];
  const filePaths = cr.filePaths || [];
  const checkinLog = cr.checkinLog || '';

  // Detect directory elements from filePaths using O(N) parent lookup
  const rawPathSet = new Set(filePaths);
  const dirPaths = new Set();
  for (const p of filePaths) {
    let parent = p;
    let slashIdx;
    while ((slashIdx = parent.lastIndexOf('/')) > 0) {
      parent = parent.slice(0, slashIdx);
      if (rawPathSet.has(parent)) dirPaths.add(parent);
    }
  }

  // Files already successfully cached are reused as-is (not re-fetched); only
  // missing/failed ones go through SSH below. Carry them over first so the
  // final payload has all of them regardless of how many are newly fetched.
  const results = Array.from(alreadyCachedByPath.values());
  let processed = 0;
  let newlyFetchedCount = 0;
  let lastIncrementalSaveAt = Date.now();

  // If a targetFilePath or targetVob was specified, prioritize:
  // 1) targetFilePath: exact file requested by the user -> index 0
  // 2) targetVob: files belonging to that VOB -> ahead of files in other VOBs
  const fileIndices = files.map((_, idx) => idx);
  if (targetFilePath || targetVob) {
    fileIndices.sort((a, b) => {
      const fpA = filePaths[a] || files[a];
      const fpB = filePaths[b] || files[b];
      if (targetFilePath) {
        const isMatchA = fpA === targetFilePath ? 0 : (fpA.endsWith('/' + targetFilePath.split('/').pop()) ? 1 : 2);
        const isMatchB = fpB === targetFilePath ? 0 : (fpB.endsWith('/' + targetFilePath.split('/').pop()) ? 1 : 2);
        if (isMatchA !== isMatchB) return isMatchA - isMatchB;
      }
      if (targetVob) {
        const vobA = extractVobFromPath(fpA) === targetVob ? 0 : 1;
        const vobB = extractVobFromPath(fpB) === targetVob ? 0 : 1;
        if (vobA !== vobB) return vobA - vobB;
      }
      return 0;
    });
  }

  // Calculate eligible files count for accurate progress (N / M)
  const eligibleIndices = fileIndices.filter(idx => {
    const fn = files[idx];
    const fp = filePaths[idx] || fn;
    if (isDirectoryElement(fn, fp) || dirPaths.has(fp)) return false;
    return true;
  });
  const totalEligibleCount = eligibleIndices.length || files.length;

  try {
    for (const i of fileIndices) {
      if (processed >= maxFiles) break;

      const fileName = files[i];
      const filePath = filePaths[i] || fileName;

      // Already have a successful diff for this exact file — skip the SSH round-trip.
      if (alreadyCachedByPath.has(filePath)) continue;

      // Skip directory elements & branch pseudo-elements
      if (isDirectoryElement(fileName, filePath) || dirPaths.has(filePath)) continue;

      // Binary files (e.g. .so, .so.1.1, .a, .exe, .dll, etc.) - keep in cache with status: 'binary'
      if (isBinaryFile(fileName, filePath)) {
        results.push({
          fileName,
          filePath,
          oldVersion: '',
          newVersion: '',
          unifiedDiff: '',
          hasChanges: false,
          status: 'binary',
          error: null,
          fetchedAt: new Date().toISOString()
        });
        continue;
      }

      processed++;
      if (typeof onFileProgress === 'function') {
        try {
          onFileProgress({
            crid,
            fileName,
            filePath,
            fileIndex: processed,
            totalFiles: totalEligibleCount
          });
        } catch (_) {}
      }
      if (sshPool.isUserActive()) {
        await new Promise(res => setTimeout(res, 1200)); // Momentarily yield to interactive user requests
      }
      // Yield to Node.js event loop before starting next diff
      await new Promise(res => setImmediate(res));

      try {
        const diffRes = await fetchFileDiffSSH(validServers, filePath, checkinLog, { priority: 'background' });
        // Skip if diff result indicates a directory element
        if (diffRes.isDirectory || (diffRes.unifiedDiff && diffRes.unifiedDiff.includes('[DIRECTORY:'))) {
          continue;
        }
        let uDiff = diffRes.unifiedDiff || '';
        if (uDiff.length > 256 * 1024) {
          uDiff = uDiff.slice(0, 256 * 1024) + '\n\n... [Diff truncated: file exceeds 256KB limit to preserve system memory] ...';
        }
        const existingIdx = results.findIndex(r => r.filePath === filePath);
        const newEntry = {
          fileName,
          filePath,
          status: diffRes.ok ? 'success' : 'error',
          hasChanges: diffRes.hasChanges || false,
          error: diffRes.error || null,
          serverHost: diffRes.serverHost || null,
          serverName: diffRes.serverName || null,
          oldVersion: diffRes.oldVersion || diffRes.prevVersion || '',
          newVersion: diffRes.newVersion || diffRes.currVersion || '',
          prevVersion: diffRes.prevVersion || '',
          currVersion: diffRes.currVersion || '',
          unifiedDiff: uDiff,
          modifiedFunctions: extractModifiedSymbolsFromDiff(uDiff),
          fetchedAt: new Date().toISOString()
        };
        if (existingIdx >= 0) {
          results[existingIdx] = newEntry;
        } else {
          results.push(newEntry);
        }
        newlyFetchedCount++;
      } catch (err) {
        const existingIdx = results.findIndex(r => r.filePath === filePath);
        const errEntry = {
          fileName,
          filePath,
          status: 'error',
          hasChanges: false,
          error: err.message,
          unifiedDiff: '',
          modifiedFunctions: [],
          fetchedAt: new Date().toISOString()
        };
        if (existingIdx >= 0) {
          results[existingIdx] = errEntry;
        } else {
          results.push(errEntry);
        }
        newlyFetchedCount++;
      }

      // Incremental disk save every 10 seconds or every 5 newly fetched files so VOB history reflects progress
      const INCREMENTAL_SAVE_INTERVAL_MS = 10000;
      if (newlyFetchedCount > 0 && (Date.now() - lastIncrementalSaveAt >= INCREMENTAL_SAVE_INTERVAL_MS || newlyFetchedCount % 5 === 0)) {
        lastIncrementalSaveAt = Date.now();
        try {
          await saveCRDiffCacheAsync(crid, {
            crid,
            summary: cr.summary || '',
            cleanSummary: cr.cleanSummary || cr.summary || '',
            module: cr.module || '',
            customer: cr.customer || '',
            checkinLog: cr.checkinLog || '',
            description: cr.description || cached?.description || '',
            stepsToReproduce: cr.stepsToReproduce || cached?.stepsToReproduce || '',
            additionalInfo: cr.additionalInfo || cached?.additionalInfo || '',
            aiKnowledge: cached?.aiKnowledge || null,
            cachedAt: new Date().toISOString(),
            fileCount: results.length,
            files: results
          });
        } catch (e) {}
      }
    }
  } finally {
    // If the loop aborted early, persist any newly fetched files so partial work is never lost!
    if (newlyFetchedCount > 0) {
      try {
        await saveCRDiffCacheAsync(crid, {
          crid,
          summary: cr.summary || '',
          cleanSummary: cr.cleanSummary || cr.summary || '',
          module: cr.module || '',
          customer: cr.customer || '',
          checkinLog: cr.checkinLog || '',
          description: cr.description || cached?.description || '',
          stepsToReproduce: cr.stepsToReproduce || cached?.stepsToReproduce || '',
          additionalInfo: cr.additionalInfo || cached?.additionalInfo || '',
          aiKnowledge: cached?.aiKnowledge || null,
          cachedAt: new Date().toISOString(),
          fileCount: results.length,
          files: results
        });
      } catch (_) {}
    }
  }

  const cachePayload = {
    crid,
    summary: cr.summary || '',
    cleanSummary: cr.cleanSummary || cr.summary || '',
    module: cr.module || '',
    customer: cr.customer || '',
    checkinLog: cr.checkinLog || '',
    description: cr.description || cached?.description || '',
    stepsToReproduce: cr.stepsToReproduce || cached?.stepsToReproduce || '',
    additionalInfo: cr.additionalInfo || cached?.additionalInfo || '',
    aiKnowledge: cached?.aiKnowledge || null,
    cachedAt: new Date().toISOString(),
    fileCount: results.length,
    isComplete: true,
    files: results
  };

  if (typeof onFileProgress === 'function') {
    try {
      onFileProgress({
        crid,
        fileName: '',
        filePath: '',
        fileIndex: processed,
        totalFiles: totalEligibleCount,
        completed: true
      });
    } catch (_) {}
  }

  await saveCRDiffCacheAsync(crid, cachePayload);
  return cachePayload;
  })();

  if (!targetFilePath && !forceRefresh) {
    inFlightCRDiffPromises.set(normId, executionPromise);
  }

  try {
    return await executionPromise;
  } finally {
    if (!targetFilePath && !forceRefresh) {
      inFlightCRDiffPromises.delete(normId);
    }
  }
}

// Matches the VOB directory name segment right after /vobs/<category>/, e.g.
// "/vobs/REL/POTS_KT_34A/SSW/src/..." -> "POTS_KT_34A". This is the ground-truth
// VOB per file — far more reliable than CRItem.vob, which is free-text parsed out
// of the Mantis title tag and can be stale, missing, or (for ~19 CRs) a
// comma-joined list of multiple values. A single CR's filePaths frequently span
// more than one real VOB (~62% of CRs with filePaths in the production dataset),
// so VOB membership must be computed per FILE, not per CR.
const VOB_PATH_RE = /\/vobs\/[^/]+\/([^/]+)\//;

export function extractVobFromPath(filePath) {
  if (!filePath) return null;
  const m = VOB_PATH_RE.exec(filePath);
  return m ? m[1] : null;
}

// Two call sites in this file end up holding "the same file" under two
// different string shapes: cr.filePaths/cached diff entries (produced by
// server/sync.js's parseCheckinLog straight off the raw Mantis checkinLog
// line, which keeps a leading "/view/<tag>" when the line happened to be
// fully view-qualified) vs mapFileViewTags's own keys (deliberately stripped
// down to the bare /vobs/... form). Comparing them with === without first
// normalizing both sides silently failed for every checkin line that used
// the "/view/<tag>/vobs/..." form — getVobHistory's viewTag filter dropped
// those files even though mapFileViewTags had correctly attributed them to
// that view, because "/view/hyungduk_view/vobs/REL/X/Y.c" !== "/vobs/REL/X/Y.c".
// Strip the same prefix mapFileViewTags's own path capture already omits,
// so both sides compare on equal footing.
function normalizeVobPath(filePath) {
  if (!filePath) return filePath;
  return filePath.replace(/^\/view\/[a-zA-Z0-9_\-\.]+(?=\/vobs\/)/, '');
}

/**
 * Extract only the checkinLog lines relevant to a specific file path.
 * Prevents duplicating the entire hundreds-of-KB CR checkinLog for every single
 * file entry in getVobHistory, which causes RangeError: Invalid string length
 * when JSON.stringify produces hundreds of MBs of redundant text.
 */
export function extractFileCheckinLog(fullLog, filePath) {
  if (!fullLog || !filePath) return '';
  return extractFileCheckinLogFromLines(fullLog.split(/\r?\n/), filePath);
}

// getVobHistory calls extractFileCheckinLog once per FILE, but a single CR's
// checkinLog (shared across all of that CR's files) can run to 1M+ chars /
// 10K+ lines — re-splitting and re-scanning it per file turned a 44-CR,
// 1700-file VOB history request into 100%-CPU, 2-minute+ responses on nana's
// older, non-turbo Xeon (confirmed: node pegged at 100% on one core for the
// whole request, no I/O wait). Splitting into lines once per CR and reusing
// across its files removes the O(files × lines) blowup.
const checkinLogLinesCache = new Map(); // fullLog string -> split lines
function getCheckinLogLines(fullLog) {
  let lines = checkinLogLinesCache.get(fullLog);
  if (!lines) {
    lines = fullLog.split(/\r?\n/);
    checkinLogLinesCache.set(fullLog, lines);
  }
  return lines;
}

function extractFileCheckinLogFromLines(lines, filePath) {
  if (!filePath) return '';
  const baseFileName = filePath.split('/').pop() || filePath;
  const cleanReqPath = filePath.replace(/(_|@@)\/.*$/, '');
  const reqVob = extractVobFromPath(filePath);
  const matched = [];
  // See findCheckinLogEntry's comment in ssh.js: a bare l.includes(cleanReqPath)
  // also matches every line for a file NESTED under cleanReqPath (its own
  // path is a superstring with cleanReqPath as a prefix), so looking up a
  // directory element's own checkin history pulled in every file inside it
  // too. Anchoring to the element-suffix marker restricts this to real
  // lines for exactly this path.
  const exactPathRe = new RegExp(`${cleanReqPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(_|@@)/`);
  for (const l of lines) {
    if (exactPathRe.test(l)) {
      matched.push(l.trim());
      continue;
    }
    // Basename-only fallback for when cleanReqPath doesn't appear verbatim
    // (e.g. a relative path, or this line using a different /view/<tag>
    // prefix than the requested filePath) — but a bare filename match with
    // no VOB check let any OTHER file sharing that same basename in a
    // DIFFERENT VOB leak into this file's displayed checkinLog (confirmed:
    // 35%+ of file entries in the production dataset pick up at least one
    // wrong-VOB line this way, e.g. two same-named LSMC_sts.c under
    // POTS_KT_40A and POTS_KT_40P contaminating each other). Requiring the
    // matched line's own VOB segment to equal the requested file's VOB
    // keeps the fallback for path-shape mismatches while rejecting
    // same-name-different-VOB false positives.
    if (l.includes(baseFileName) && l.includes('/') && (!reqVob || extractVobFromPath(l) === reqVob)) {
      matched.push(l.trim());
    }
  }
  return matched.length > 0 ? matched.join('\n') : '';
}

// Same three patterns server/ssh.js uses to recover the ClearCase view tag
// (the name an engineer gave their own `cleartool setview`'d workspace, e.g.
// "hyungduk_view") from a checkinLog line: either the file path is fully
// qualified as /view/<tag>/vobs/..., or the CSV-style checkin line carries a
// field ending in "_view" as its own column, or (the format this org's
// Mantis checkinLog actually uses most often, confirmed against a real
// line: "crdb00015972,dev edited, By /view/hyungduk_view, 10/02/26
// 13:48:39, arena") the comment text says "By /view/<tag>," with a comma
// terminating it rather than "/vobs" or a leading comma — VIEW_IN_PATH_RE
// and VIEW_FIELD_RE both miss that shape entirely, which silently dropped
// every file whose checkin line only had this comment form from view
// attribution (getVobHistory's per-file view filter) even though the CR
// itself clearly went through that view.
const VIEW_IN_PATH_RE = /\/view\/([a-zA-Z0-9_\-\.]+)\/vobs/;
const VIEW_FIELD_RE = /,([a-zA-Z0-9_\-\.]+_view),/i;
const VIEW_COMMENT_RE = /\/view\/([a-zA-Z0-9_\-\.]+)/;

function extractViewTagFromLine(line) {
  if (!line) return null;
  const pathMatch = VIEW_IN_PATH_RE.exec(line);
  if (pathMatch) return pathMatch[1];
  const fieldMatch = VIEW_FIELD_RE.exec(line);
  if (fieldMatch) return fieldMatch[1];
  const commentMatch = VIEW_COMMENT_RE.exec(line);
  if (commentMatch) return commentMatch[1];
  return null;
}

// A checkinLog line carries the ACTUAL checkin date for that specific
// version as its own CSV field — confirmed against real data, one line
// looks like:
//   /vobs/REL/.../filemanager.c_/main/21,hyungduk_view,12/15/26_16:07:50,crdb00016126,arena
// i.e. <path>_/main/<ver>,<viewTag>,MM/DD/YY_HH:MM:SS,<crid>,<project> — the
// date is the field right after the view tag, MM/DD/YY with an underscore
// (not a space) before the time. This is NOT the same as the CR's
// dateSubmitted (when the Mantis ticket was first filed) — a long-lived CR
// stays open for months, accumulating checkins on many different days, so
// using dateSubmitted for every one of its versions made every version of
// such a CR show that CR's original filing date instead of when that
// version was actually checked in (confirmed: CR filed in September, file
// versions checked in through December all showed "2026-09-15"). Falls back
// to null when the line doesn't match this shape (older/different format)
// so callers can fall back to dateSubmitted.
const CHECKIN_DATE_RE = /,(\d{1,2})\/(\d{1,2})\/(\d{2,4})_(\d{1,2}):(\d{2}):(\d{2}),/;

// Keeps the checkin TIME too (not just the date) — the version list's clock
// icon next to this value was always meant to show a timestamp, but the
// CR-filing-date fallback this replaced never had one, so it silently
// rendered a bare date with no time for every entry. "YYYY-MM-DD HH:MM:SS"
// stays a valid prefix for both the date-range filter (which only reads the
// first 10 chars) and chronological sort (Date.parse/`new Date()` both parse
// a space-separated date+time string the same as a date alone).
function extractCheckinDateFromLine(line) {
  if (!line) return null;
  const m = CHECKIN_DATE_RE.exec(line);
  if (!m) return null;
  const [, mm, dd, yy, hh, min, ss] = m;
  const year = yy.length === 2 ? `20${yy}` : yy;
  return `${year}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')} ${hh.padStart(2, '0')}:${min}:${ss}`;
}

// Finds, within a (possibly multi-version) per-file checkinLog excerpt, the
// one line that actually created `targetVersion` and extracts ITS checkin
// date — vs. extractCheckinDateFromLine on the excerpt's first/last line,
// which would grab whichever version happened to be listed there instead of
// the one actually being displayed. `targetVersion` can be either a bare
// number (as mapFileVersionsToCRs' verNum is) or the "@@/main/21"-style
// suffix string fetchFileDiffSSH returns as newVersion/oldVersion — plain
// Number() on the latter is NaN, which silently never matched anything, so
// this pulls the trailing number out of either shape before comparing.
function extractCheckinDateForVersion(fileCheckinLog, targetVersion) {
  if (!fileCheckinLog || targetVersion === null || targetVersion === undefined || targetVersion === '') return null;
  const targetMatch = String(targetVersion).match(/(\d+)\s*$/);
  if (!targetMatch) return null;
  const targetNum = parseInt(targetMatch[1], 10);
  for (const l of fileCheckinLog.split(/\r?\n/)) {
    const vMatch = l.match(/(_|@@)(\/[a-zA-Z0-9_\-\.\/]+)\/(\d+)/);
    if (!vMatch) continue;
    if (parseInt(vMatch[3], 10) !== targetNum) continue;
    const date = extractCheckinDateFromLine(l);
    if (date) return date;
  }
  return null;
}

/**
 * Per-file view attribution for one CR: scans every checkinLog line and, for
 * each one that mentions filePath, records the view tag that line carries (if
 * any). A single CR's checkinLog can legitimately mix lines from different
 * views — e.g. one engineer's fix pass through their own named view followed
 * by another's through theirs — so this is resolved per checkin LINE, not
 * once per CR, and the file is treated as touched by the view if ANY of its
 * lines mention that view's tag.
 *
 * Returns a Map<filePath, Set<viewTag>>; filePaths with no view-bearing line
 * at all (older checkinLog formats, or lines that never carried a view field)
 * are simply absent from the map, and getViewList/getViewVobList treat them
 * as not attributable to any view rather than guessing.
 */
export function mapFileViewTags(checkinLog) {
  const fileToViews = new Map();
  if (!checkinLog) return fileToViews;
  const lines = checkinLog.split(/\r?\n/);
  for (const l of lines) {
    if (!l.trim()) continue;
    const viewTag = extractViewTagFromLine(l);
    if (!viewTag) continue;
    const pathMatch = l.match(/(\/vobs\/[a-zA-Z0-9_\-\.\/]+)/);
    if (!pathMatch) continue;
    const filePath = pathMatch[1].replace(/(_|@@)\/.*$/, '');
    if (!fileToViews.has(filePath)) fileToViews.set(filePath, new Set());
    fileToViews.get(filePath).add(viewTag);
  }
  return fileToViews;
}

/**
 * List every distinct ClearCase view tag seen across all CRs' checkinLogs,
 * with how many CRs and VOBs each view touched — the entry screen for the
 * "View 변경이력" tab, sorted alphabetically (locale-aware so Korean/Latin/
 * digits sort the way a person expects) rather than by count, since this is
 * a lookup list the user searches by name, not a leaderboard.
 */
export function getViewList(allCrs) {
  const viewMap = new Map(); // viewTag -> { crids: Set, vobs: Set }

  for (const cr of allCrs || []) {
    if (!cr.checkinLog) continue;
    const fileToViews = mapFileViewTags(cr.checkinLog);
    if (fileToViews.size === 0) continue;

    for (const [filePath, views] of fileToViews) {
      if (isDirectoryElement(filePath)) continue;
      const vob = extractVobFromPath(filePath);
      for (const viewTag of views) {
        if (!viewMap.has(viewTag)) viewMap.set(viewTag, { crids: new Set(), vobs: new Set() });
        viewMap.get(viewTag).crids.add(cr.crid);
        if (vob) viewMap.get(viewTag).vobs.add(vob);
      }
    }
  }

  const list = Array.from(viewMap.entries()).map(([view, data]) => ({
    view,
    crCount: data.crids.size,
    vobCount: data.vobs.size
  }));
  list.sort((a, b) => a.view.localeCompare(b.view, undefined, { numeric: true, sensitivity: 'base' }));
  return list;
}

/**
 * VOBs touched by one ClearCase view, with per-vob CR/file counts scoped to
 * that view — same shape as getVobList so the "View 변경이력" tab's VOB panel
 * can reuse VobHistoryView's existing VOB-list UI verbatim. Only files whose
 * checkin line actually carried this view's tag count toward these totals;
 * a CR that touched the VOB through some OTHER view is excluded even if it
 * also happens to be in allCrs.
 */
export function getViewVobList(viewTag, allCrs) {
  const vobMap = new Map(); // vobName -> { crids: Set, files: Set }

  for (const cr of allCrs || []) {
    if (!cr.checkinLog) continue;
    const fileToViews = mapFileViewTags(cr.checkinLog);
    let touchedThisCr = false;
    for (const [filePath, views] of fileToViews) {
      if (!views.has(viewTag)) continue;
      if (isDirectoryElement(filePath)) continue;
      const vob = extractVobFromPath(filePath);
      if (!vob) continue;
      if (!vobMap.has(vob)) vobMap.set(vob, { crids: new Set(), files: new Set() });
      vobMap.get(vob).files.add(filePath);
      vobMap.get(vob).crids.add(cr.crid);
      touchedThisCr = true;
    }
  }

  const list = Array.from(vobMap.entries()).map(([vob, data]) => ({
    vob,
    crCount: data.crids.size,
    fileCount: data.files.size
  }));
  list.sort((a, b) => b.crCount - a.crCount);
  return list;
}

/**
 * For one file path, scan every CR's checkinLog to find which CR produced which
 * ClearCase version number. Unlike server/ssh.js's single-diff version parser
 * (which only needs ONE version per CR and stops at the first matching line),
 * this collects EVERY matching line per CR, because a checkinLog can record the
 * same file checked in multiple times within one CR (e.g. "...main/6,...
 * crdb00016126,..." then later "...main/7,...crdb00016126,..." after a second
 * fix pass on the same ticket) — all of those version bumps belong to that CR.
 *
 * ClearCase also reuses version numbers across generations of the same VOB
 * path: if the element is rmelem'd and later recreated at that path, the new
 * element's versioning restarts at /main/0, colliding with the old element's
 * /main/0..N. When a version number is claimed by more than one CR, the one
 * with the LATEST submission date wins — the newest claim is the one that
 * actually describes the element as it exists today, which is what every
 * caller of this map (the version-chain diff view) needs. A CR with no
 * parseable dateSubmitted never displaces an already-dated claim, since there
 * is nothing reliable to compare it against.
 *
 * Returns a Map<versionNumber, { crid, checkinLine, reporter, dateSubmitted,
 * lastUpdated, submittedAt }> for quick lookup when rendering a version-history
 * timeline. submittedAt is the parsed epoch-ms of dateSubmitted (or null if it
 * couldn't be parsed) — kept alongside the raw string so callers that need a
 * sortable value don't have to re-parse it.
 */
export function mapFileVersionsToCRs(filePath, allCrs) {
  const versionToCr = new Map();
  // Normalize once up front: a file's OWN checkins can be split across
  // checkinLog lines in either form — one engineer's line fully
  // view-qualified ("/view/ejkwon_view/vobs/REL/X/Y.c"), another's bare
  // ("/vobs/REL/X/Y.c") — for the exact same file. Comparing a raw,
  // possibly-/view/-prefixed `filePath` against `l.includes(filePath)`
  // only ever matched lines sharing that exact prefix, silently dropping
  // every checkin recorded under a different prefix (often including the
  // file's actual latest version) from the returned version chain.
  const normalizedFilePath = normalizeVobPath(filePath);

  for (const cr of allCrs || []) {
    if (!cr.checkinLog) continue;
    const submittedAt = cr.dateSubmitted ? Date.parse(cr.dateSubmitted) : NaN;
    const parsedSubmittedAt = isNaN(submittedAt) ? null : submittedAt;
    const lines = cr.checkinLog.split(/\r?\n/);
    for (const l of lines) {
      // Require the full VOB-qualified path, not just the bare filename — many
      // same-named files (e.g. CsbUtil.c) exist under different VOBs/directories,
      // and a basename-only match cross-pollutes their version histories.
      // Normalize the LINE's own prefix too, so a view-qualified line still
      // matches a plain filePath (and vice versa) as long as the underlying
      // /vobs/... path is the same file.
      if (!normalizeVobPath(l).includes(normalizedFilePath)) continue;
      const vMatch = l.match(/(_|@@)(\/[a-zA-Z0-9_\-\.\/]+)\/(\d+)/);
      if (!vMatch) continue;
      const verNum = parseInt(vMatch[3], 10);
      const existing = versionToCr.get(verNum);
      const isNewerClaim = !existing || (parsedSubmittedAt !== null && (existing.submittedAt === null || parsedSubmittedAt > existing.submittedAt));
      if (isNewerClaim) {
        versionToCr.set(verNum, {
          crid: cr.crid,
          checkinLine: l.trim(),
          // reporter is who filed the CR in Mantis, not necessarily who
          // actually ran this checkin — the ClearCase view tag on THIS
          // exact line (e.g. "hyungduk_view") is the only thing the
          // checkinLog itself asserts about who/where the checkin happened,
          // so it's offered alongside reporter rather than as a replacement
          // for it; null when this line's format has no view field at all
          // (older checkinLog formats).
          viewTag: extractViewTagFromLine(l),
          reporter: cr.reporter || '',
          // This version's OWN checkin date (parsed from this exact line)
          // when the line has one, rather than the CR's dateSubmitted — a
          // long-lived CR accumulates checkins across many days/months
          // after it was first filed, so using dateSubmitted here made
          // every version of such a CR display that CR's original filing
          // date regardless of when it was actually checked in. Falls back
          // to dateSubmitted only for older checkinLog lines with no
          // per-line date.
          dateSubmitted: extractCheckinDateFromLine(l) || cr.dateSubmitted || '',
          lastUpdated: cr.lastUpdated || '',
          submittedAt: parsedSubmittedAt
        });
      }
    }
  }

  return versionToCr;
}

/**
 * Even after mapFileVersionsToCRs resolves same-number collisions to the
 * newest claim, a prior generation's HIGH version numbers (e.g. old gen's
 * /main/6../main/12) have no counterpart in the new generation to collide
 * with and compete against — so they survive untouched, and the version
 * chain still splices "today's /main/0../main/5" together with "a deleted
 * element's /main/6../main/12" as if it were one continuous history. Since
 * that deleted element's versions never produced any content that exists at
 * this path today, that chain renders as blank/wrong diffs for 6..12.
 *
 * Detects the boundary heuristically: CRs are the only source of "when did
 * this version get recorded" available without an extra SSH round-trip per
 * request, so this sorts the map's entries by each CR's submission time and
 * looks for the point where version numbers stop increasing — i.e. a later
 * CR (by date) records a lower version number than an earlier one, which can
 * only happen if the element was recreated in between. Only the most recent
 * contiguous run (the current generation) is kept; every dated entry before
 * the last such drop is assumed to belong to a prior, since-deleted
 * generation and is dropped from the map entirely so it never reaches the
 * diff-chain UI.
 *
 * Entries with no parseable submission date are left in place and never used
 * as a split point (there's nothing reliable to compare them against); if
 * fewer than two entries have a date, the map is returned unchanged.
 */
export function pruneToCurrentGeneration(versionToCr) {
  const dated = Array.from(versionToCr.entries()).filter(([, info]) => info.submittedAt !== null);
  if (dated.length < 2) return versionToCr;

  dated.sort((a, b) => a[1].submittedAt - b[1].submittedAt);

  let splitAt = -1; // index into `dated` of the first entry of the current generation
  for (let i = 1; i < dated.length; i++) {
    if (dated[i][0] < dated[i - 1][0]) {
      splitAt = i;
    }
  }
  if (splitAt === -1) return versionToCr;

  const datedVersions = new Set(dated.map(([v]) => v));
  const keepVersions = new Set(dated.slice(splitAt).map(([v]) => v));
  const pruned = new Map();
  for (const [v, info] of versionToCr) {
    if (!datedVersions.has(v) || keepVersions.has(v)) {
      pruned.set(v, info);
    }
  }
  return pruned;
}

/**
 * List all distinct VOBs (derived from real file paths, not the free-text CR.vob
 * title tag) with CR/file counts, sorted by CR count descending. 0ms — reduces
 * over the already-in-memory CR list, same cost class as /api/stats's byProject.
 */
export function getVobList(allCrs) {
  const vobMap = new Map(); // vobName -> { crids: Set, files: Set }

  for (const cr of allCrs || []) {
    if (!cr.filePaths || cr.filePaths.length === 0) continue;
    const vobsInThisCR = new Set();
    for (const fp of cr.filePaths) {
      if (isDirectoryElement(fp)) continue; // Skip directory elements
      const vob = extractVobFromPath(fp);
      if (!vob) continue;
      vobsInThisCR.add(vob);
      if (!vobMap.has(vob)) vobMap.set(vob, { crids: new Set(), files: new Set() });
      vobMap.get(vob).files.add(fp);
    }
    for (const vob of vobsInThisCR) {
      vobMap.get(vob).crids.add(cr.crid);
    }
  }

  const list = Array.from(vobMap.entries()).map(([vob, data]) => ({
    vob,
    crCount: data.crids.size,
    fileCount: data.files.size
  }));
  list.sort((a, b) => b.crCount - a.crCount);
  return list;
}

/**
 * Change history for one VOB: every cached file-diff, across every CR, whose
 * filePath falls under that VOB — sorted newest-first by the CR's report date so
 * the user sees "how has this VOB evolved" as a timeline, not grouped by CR.
 *
 * Cache-only by design: scanning hundreds of CRs' files over SSH on every request
 * would be far too slow for an interactive view. CRs touching this VOB that have
 * no cached diff yet are reported separately (uncachedCrids) so the caller can
 * show "N건 아직 수집되지 않음" and optionally queue them via
 * backgroundDiffIndexer.queuePriority() rather than block the response on them.
 *
 * `viewTag`, when given, scopes every file (not just every CR) to the ones
 * whose own checkin line carries that ClearCase view's tag — powering the
 * "View 변경이력" tab's CR/file panel, which must show only the subset of a
 * CR's files actually touched through that view, not every file the CR
 * happens to also carry in some other view.
 */
export async function getVobHistory(vobName, allCrs, viewTag = null) {
  if (!isIndexInitialized) initCacheIndex();

  const viewFilesByCr = viewTag ? new Map() : null; // crid -> Set<filePath> touched via viewTag
  const matchingCrs = (allCrs || []).filter(cr => {
    if (!(cr.filePaths || []).some(fp => extractVobFromPath(fp) === vobName)) return false;
    if (!viewTag) return true;
    const fileToViews = mapFileViewTags(cr.checkinLog);
    const matched = new Set();
    for (const [filePath, views] of fileToViews) {
      if (views.has(viewTag) && extractVobFromPath(filePath) === vobName) matched.add(filePath);
    }
    if (matched.size === 0) return false;
    viewFilesByCr.set(cr.crid, matched);
    return true;
  });

  const entries = [];
  const uncachedCrids = [];
  const partiallyCachedCrids = [];

  const toRead = [];
  for (const cr of matchingCrs) {
    if (!hasCRDiffCache(cr.crid)) {
      uncachedCrids.push(cr.crid);
    } else {
      toRead.push(cr);
    }
  }

  // Read every matching CR's cache concurrently rather than one at a time —
  // a VOB can easily match 200-300+ CRs, and awaiting getCRDiffCacheAsync
  // sequentially means every small, fast CR still waits behind whatever
  // large one happens to sit earlier in the list. Batched so a VOB with an
  // extreme number of matches doesn't open hundreds of file handles at once.
  const READ_BATCH_SIZE = 8;
  const readResults = [];
  for (let i = 0; i < toRead.length; i += READ_BATCH_SIZE) {
    const batch = toRead.slice(i, i + READ_BATCH_SIZE);
    const batchResults = await Promise.all(batch.map(cr => getCRDiffCacheLiteAsync(cr.crid)));
    readResults.push(...batchResults);
  }

  for (let i = 0; i < toRead.length; i++) {
    const cr = toRead[i];
    const cached = readResults[i];
    if (!cached || !Array.isArray(cached.files)) continue;

    // Cache exists but has fewer files than the CR actually has (e.g. saved
    // back when per-CR collection was capped) — what's cached is still shown
    // below, but flagged separately so the caller can offer "재수집" instead
    // of implying the CR is fully collected.
    const isPartial = (cr.files || []).length > cached.files.length;
    if (isPartial) {
      partiallyCachedCrids.push(cr.crid);
    }

    // The same element can be cached under two different filePath SHAPES —
    // the bare "/vobs/.../filemanager.c" one fetch resolved through, and a
    // view-qualified "/view/hyungduk_view/vobs/.../filemanager.c" another
    // fetch (same file, same CR) resolved through — since filePath itself is
    // cached.files' only key and nothing normalizes it before storing.
    // Without deduping here, getVobHistory showed the SAME file/CR pair as
    // two separate timeline entries, one of them often a much older/emptier
    // fetch (no oldVersion/newVersion at all, from before the view-qualified
    // form started being used) that happened to win the display instead of
    // the real, later one — confirmed: crdb00016126/filemanager.c listed
    // twice, one entry from a September probe with no version info, the
    // other from a real November diff with the correct one. Keyed by
    // normalizeVobPath so both shapes collide into the single most-recently
    // fetched entry (ties broken by whichever happens to be looked at last,
    // same as a plain Map.set would).
    const dedupedFiles = new Map(); // normalizedPath -> file entry
    for (const f of cached.files) {
      const key = normalizeVobPath(f.filePath);
      const existing = dedupedFiles.get(key);
      if (!existing || new Date(f.fetchedAt || 0) >= new Date(existing.fetchedAt || 0)) {
        dedupedFiles.set(key, f);
      }
    }
    const dedupedFileList = Array.from(dedupedFiles.values());

    const cachedByPath = new Map(dedupedFileList.map(f => [f.filePath, f]));
    const cachedFilePathSet = new Set(dedupedFileList.map(f => f.filePath).filter(Boolean));
    const cachedDirPaths = new Set();
    for (const cf of dedupedFileList) {
      let parent = cf.filePath;
      let slashIdx;
      while ((slashIdx = parent?.lastIndexOf('/')) > 0) {
        parent = parent.slice(0, slashIdx);
        if (cachedFilePathSet.has(parent)) cachedDirPaths.add(parent);
      }
    }

    const viewFiles = viewTag ? viewFilesByCr.get(cr.crid) : null;
    for (const f of dedupedFileList) {
      if (extractVobFromPath(f.filePath) !== vobName) continue; // this CR's other files may be in a different VOB
      if (viewFiles && !viewFiles.has(normalizeVobPath(f.filePath))) continue; // file wasn't touched through viewTag
      // Skip directory elements and branch pseudo-elements completely
      if (f.isDirectory || isDirectoryElement(f.fileName, f.filePath, f.unifiedDiff)) continue;
      if (cachedDirPaths.has(f.filePath)) continue;

      const fileCheckinLog = cr.checkinLog
        ? extractFileCheckinLogFromLines(getCheckinLogLines(cr.checkinLog), f.filePath)
        : '';
      entries.push({
        crid: cr.crid,
        id: cr.id,
        summary: cr.cleanSummary || cr.summary || '',
        customer: cr.customer || '',
        module: cr.module || '',
        // This file's OWN checkin date for the version actually shown here,
        // not the CR's overall filing date — see extractCheckinDateForVersion's
        // comment for why (a long-lived CR's dateSubmitted otherwise got
        // stamped on every one of its checkins regardless of when each one
        // actually happened, e.g. a December checkin showing a September date).
        dateSubmitted: extractCheckinDateForVersion(fileCheckinLog, f.newVersion) || cr.dateSubmitted || '',
        lastUpdated: cr.lastUpdated || '',
        reporter: cr.reporter || '',
        fileName: f.fileName,
        filePath: f.filePath,
        isDirectory: false,
        status: f.status,
        hasChanges: f.hasChanges,
        error: f.error || null,
        oldVersion: f.oldVersion,
        newVersion: f.newVersion,
        unifiedDiff: '',
        fetchedAt: f.fetchedAt,
        checkinLog: fileCheckinLog
      });
    }

    // Surface any files in cr.filePaths that are not yet in cached.files (e.g. newly added checkins,
    // uncollected files, or interrupted fetch) so they are NEVER hidden from the user.
    const filePaths = cr.filePaths || [];
    const rawPathSet = new Set(filePaths);
    const dirPaths = new Set();
    for (const p of filePaths) {
      let parent = p;
      let slashIdx;
      while ((slashIdx = parent.lastIndexOf('/')) > 0) {
        parent = parent.slice(0, slashIdx);
        if (rawPathSet.has(parent)) dirPaths.add(parent);
      }
    }

    let hasUncachedFiles = false;
    for (let j = 0; j < filePaths.length; j++) {
      const fp = filePaths[j];
      if (extractVobFromPath(fp) !== vobName) continue;
      if (viewFiles && !viewFiles.has(normalizeVobPath(fp))) continue; // file wasn't touched through viewTag
      if (cachedByPath.has(fp)) continue; // already has a success/error entry above
      const fn = fp.split('/').pop() || (cr.files && cr.files[j]) || '';
      if (isDirectoryElement(fn, fp) || dirPaths.has(fp)) continue; // directory element
      const isBin = isBinaryFile(fn, fp);

      hasUncachedFiles = true;
      entries.push({
        crid: cr.crid,
        id: cr.id,
        summary: cr.cleanSummary || cr.summary || '',
        customer: cr.customer || '',
        module: cr.module || '',
        dateSubmitted: cr.dateSubmitted || '',
        lastUpdated: cr.lastUpdated || '',
        reporter: cr.reporter || '',
        fileName: fn,
        filePath: fp,
        isDirectory: false,
        status: isBin ? 'binary' : 'not_collected',
        hasChanges: false,
        error: isBin ? null : '아직 Diff 미수집 (우선 수집 요청을 클릭하세요)',
        oldVersion: '',
        newVersion: '',
        unifiedDiff: '',
        fetchedAt: null,
        checkinLog: cr.checkinLog
          ? extractFileCheckinLogFromLines(getCheckinLogLines(cr.checkinLog), fp)
          : ''
      });
    }

    if (hasUncachedFiles || (cr.files || []).length > cached.files.length) {
      partiallyCachedCrids.push(cr.crid);
    }
  }

  // Newest first — prefer the CR's actual report date over cache fetch time, so
  // the timeline reflects when the change actually happened in Mantis/ClearCase.
  entries.sort((a, b) => {
    const ta = new Date(a.dateSubmitted || a.lastUpdated || 0).getTime() || 0;
    const tb = new Date(b.dateSubmitted || b.lastUpdated || 0).getTime() || 0;
    return tb - ta;
  });

  const uncachedSet = new Set(uncachedCrids);
  const partialSet = new Set(partiallyCachedCrids);

  const relatedCrs = matchingCrs.map(cr => {
    const viewFiles = viewTag ? viewFilesByCr.get(cr.crid) : null;
    const vobFiles = (cr.filePaths || []).filter(fp =>
      extractVobFromPath(fp) === vobName && !isDirectoryElement(fp) && (!viewFiles || viewFiles.has(normalizeVobPath(fp)))
    );
    return {
      crid: cr.crid,
      id: cr.id,
      summary: cr.cleanSummary || cr.summary || '',
      customer: cr.customer || '',
      module: cr.module || '',
      reporter: cr.reporter || '',
      dateSubmitted: cr.dateSubmitted || '',
      lastUpdated: cr.lastUpdated || '',
      status: cr.status || '',
      fileCount: vobFiles.length,
      totalFiles: (cr.filePaths || []).length,
      isCached: !uncachedSet.has(cr.crid),
      isPartial: partialSet.has(cr.crid)
    };
  });

  relatedCrs.sort((a, b) => {
    const ta = new Date(a.dateSubmitted || a.lastUpdated || 0).getTime() || 0;
    const tb = new Date(b.dateSubmitted || b.lastUpdated || 0).getTime() || 0;
    return tb - ta;
  });

  return {
    vob: vobName,
    totalCrs: matchingCrs.length,
    cachedCrs: matchingCrs.length - uncachedCrids.length,
    uncachedCrids,
    partiallyCachedCrids: Array.from(new Set(partiallyCachedCrids)),
    relatedCrs,
    entries
  };
}

/**
 * For every file that's EVER been checked in through any CR under one VOB,
 * find the single CR that most recently touched it — i.e. "as of right now,
 * who/when/which-CR produced the version of this file that's actually sitting
 * in this VOB". This is the per-file attribution the "VOB 비교" tab needs on
 * both sides of a diff (author/date/CR), and also the version number to fetch
 * over SSH for the file's actual current content.
 *
 * Deliberately does NOT need a full ClearCase directory listing: two VOBs
 * branched from the same BASE are only capable of differing on files that
 * were actually checked in again on one side or the other after the branch —
 * anything neither side ever touched is still identical to BASE on both, so
 * comparing "the union of every file any CR under either VOB ever mentioned"
 * is already a complete and correct set to diff, with zero SSH directory scan.
 *
 * Returns a Map<filePath, { crid, reporter, dateSubmitted, lastUpdated,
 * newVersion, branchPath, checkinLog }>. newVersion/branchPath come from
 * parsing that CR's checkinLog line for this exact file (same regex
 * findCheckinLogEntry uses standalone, inlined here since we need it per
 * matched line rather than per isolated lookup) — null if unparseable, which
 * callers must treat as "can't fetch live content for this file" rather than
 * silently defaulting to some version number.
 */
// Matches the same /vobs/<category>/<VOBNAME>/<rest> shape as VOB_PATH_RE,
// but captures <rest> too — getVobFinalFileAttributions keys its Map by
// <rest> (the path relative to the VOB root) rather than the full absolute
// path, specifically so compareVobs can match "the same file" across two
// DIFFERENT VOB names (vobA's /vobs/REL/B/src/foo.c and vobB's
// /vobs/REL/C/src/foo.c both key to "src/foo.c"). Keying by the full
// absolute path (as this used to) made every file's key embed its own VOB
// name, so the two sides' Maps could never share a key and "both sides
// touched this file" was structurally impossible to detect.
const VOB_RELATIVE_PATH_RE = /\/vobs\/([^/]+)\/([^/]+)\/(.+)/;

export function getVobFinalFileAttributions(vobName, allCrs) {
  const attributions = new Map();

  for (const cr of allCrs || []) {
    if (!cr.checkinLog) continue;
    const submittedAt = Date.parse(cr.dateSubmitted || cr.lastUpdated || '');
    const sortKey = isNaN(submittedAt) ? 0 : submittedAt;
    const lines = cr.checkinLog.split(/\r?\n/);

    for (const l of lines) {
      if (!l.trim()) continue;
      const pathMatch = l.match(/(\/vobs\/[a-zA-Z0-9_\-\.\/]+)/);
      if (!pathMatch) continue;
      const filePath = pathMatch[1].replace(/(_|@@)\/.*$/, '');
      if (extractVobFromPath(filePath) !== vobName) continue;
      const fileNameOnly = filePath.split('/').pop() || filePath;
      if (isDirectoryElement(fileNameOnly, filePath)) continue;

      const relMatch = VOB_RELATIVE_PATH_RE.exec(filePath);
      if (!relMatch) continue;
      const category = relMatch[1];
      const relativePath = relMatch[3];

      const vMatch = l.match(/(_|@@)(\/[a-zA-Z0-9_\-\.\/]+)\/(\d+)/);
      if (!vMatch) continue;
      const branchPath = vMatch[2];
      const verNum = parseInt(vMatch[3], 10);

      const existing = attributions.get(relativePath);
      if (existing) {
        // Same CR checking the same file in multiple lines (several fix
        // passes within one ticket) all share this CR's sortKey, so the
        // sortKey-only check below can never tell them apart — it kept
        // whichever line this loop happened to see FIRST and silently
        // discarded every later, higher-versioned line for the rest of
        // this CR's pass, even when that later line was the file's actual
        // latest content (confirmed: BASE/include/LIB/UEnc/UEnc.h under
        // SSW_KTC4_41A has CR #0016126 checking it in up through
        // /main/17, but this bug pinned the attribution at the first line
        // encountered, /main/6 — stale by 11 versions). Within the same
        // CR, prefer the higher version number; across different CRs,
        // fall back to submission date as before.
        if (existing.crid === cr.crid ? existing.newVersion >= verNum : existing.sortKey >= sortKey) continue;
      }

      attributions.set(relativePath, {
        crid: cr.crid,
        reporter: cr.reporter || '',
        // See mapFileVersionsToCRs: the view tag on THIS checkin line is
        // what actually happened here, as opposed to reporter (who filed
        // the Mantis CR, which can be a different person than whoever ran
        // this exact checkin).
        viewTag: extractViewTagFromLine(l),
        dateSubmitted: cr.dateSubmitted || '',
        lastUpdated: cr.lastUpdated || '',
        newVersion: verNum,
        branchPath,
        category,
        filePath,
        checkinLog: extractFileCheckinLog(cr.checkinLog, filePath),
        sortKey
      });
    }
  }

  return attributions;
}

/**
 * Compare two VOBs branched from the same (or any) BASE — or from each other
 * (e.g. C branched off B): for every file either side's CR history has ever
 * touched, fetch each side's actual latest content live over SSH (the diff
 * cache only ever stores N-1->N patches, not full file snapshots, so there's
 * no way to reconstruct "current content" from cache alone) and report only
 * the files whose content differs between the two VOBs — files neither side
 * changed, or where both sides ended up identical anyway, are entirely
 * omitted so the result is exactly "what did NOT get merged over".
 *
 * getVobFinalFileAttributions keys its Map by path RELATIVE to the VOB root,
 * so a file CR-attributed under vobA and the "same" file under vobB line up
 * under one key here even though their absolute ClearCase paths differ (they
 * literally live under two different VOB directories). A file attributed on
 * only one side still needs a verdict against the OTHER side's actual
 * content — that side was simply never re-checked-in there, which could mean
 * "still identical to BASE" (nothing to report) or "diverged before CR
 * tracking started" (should still show up) — so fetchOtherSideLive
 * reconstructs that VOB's absolute path (its own category/name + the shared
 * relative path) and asks ClearCase directly for whatever is currently
 * sitting there, rather than assuming "no CR here" means "identical".
 *
 * Deliberately bounded to files findCheckinLogEntry-style parsing can
 * identify: filesSkipped lists any attribution this couldn't resolve to a
 * fetchable version (so the caller can say "N files couldn't be checked"
 * rather than silently dropping them).
 */
export async function compareVobs(vobA, vobB, allCrs, sshServers, options = {}) {
  const attrA = getVobFinalFileAttributions(vobA, allCrs);
  const attrB = getVobFinalFileAttributions(vobB, allCrs);

  const allRelativePaths = new Set([...attrA.keys(), ...attrB.keys()]);
  const { fetchFileVersionsSSH, fetchFileVersionHistorySSH } = await import('./ssh.js');

  const batchSize = Math.max(1, sshPool.maxPerHost || 3);
  const relativePathsList = Array.from(allRelativePaths);
  const results = [];
  const filesSkipped = [];

  // Fetch a file this side DOES have a CR attribution for. CR checkinLogs
  // only ever record versions a tracked CR actually checked in — a checkin
  // made directly by vobadm (or anyone bypassing Mantis) bumps the VOB's
  // real /main/N past info.newVersion with no CR to tell us about it, so
  // trusting info.newVersion alone silently compares against a stale
  // version (confirmed: SSW_KTC4_50A's UEnc.h sits at /main/6 live while its
  // last CR only attributes /main/4). Asking lshistory for this file's
  // actual latest version and using whichever is higher closes that gap —
  // it only ever raises the version compared, never lowers it below what
  // the CR attribution already guarantees.
  const fetchAttributedSide = async info => {
    if (!info) return null;
    try {
      let targetVersion = info.newVersion;
      // When lshistory shows a later version than the CR attributes (a
      // vobadm/direct checkin with no CR behind it), that later version's
      // own real author/date/view must replace info's — otherwise the UI
      // ends up showing "compared at /main/5" right next to the CR's
      // /main/4 checkin date, which reads as if a stale version was used
      // even though the content fetched below is actually /main/5's.
      let liveDetail = null;
      let effectiveViews = null;
      try {
        const historyRes = await fetchFileVersionHistorySSH(sshServers, info.filePath, info.checkinLog, { priority: 'normal' });
        effectiveViews = historyRes.effectiveViews || null;
        if (historyRes.ok && typeof historyRes.latestVersion === 'number' && historyRes.latestVersion > targetVersion) {
          targetVersion = historyRes.latestVersion;
          liveDetail = historyRes.details?.[targetVersion] || null;
        }
      } catch (_) {
        // lshistory lookup failed — fall back to the CR-attributed version rather than failing the whole comparison
      }
      // Reuses the view(s) just found above — same file, same server, so the
      // view can't have changed between these two calls — to skip
      // fetchFileVersionsSSH's own otherwise-identical probe+startview round-trip.
      const res = await fetchFileVersionsSSH(sshServers, info.filePath, info.checkinLog, [targetVersion], { priority: 'normal', effectiveViews });
      const match = res.results?.find(r => r.version === targetVersion);
      if (!match) return null;
      return {
        content: match.content,
        base64: match.base64,
        byteLength: match.byteLength,
        isDirectory: match.isDirectory,
        version: targetVersion,
        // Only set when the version was bumped past the CR's — null means
        // "use info's own reporter/viewTag/dateSubmitted as before".
        liveReporter: liveDetail?.user || null,
        liveViewTag: liveDetail?.viewTag || null,
        liveDate: liveDetail?.date || null
      };
    } catch (err) {
      return { error: err.message };
    }
  };

  // Fetch a file THIS side has no CR history for at all: reconstruct its
  // absolute path under thisVobName using the OTHER side's category/relative
  // path (both sides share the same VOB directory layout under /vobs), find
  // its current latest version live, and fetch that. No checkinLog to pass
  // (we have none for this side) — fetchFileVersionHistorySSH only needs one
  // to help resolve which view/branch to probe, and falls back fine without it.
  const fetchUnattributedSide = async (thisVobName, otherInfo, relativePath) => {
    const absolutePath = `/vobs/${otherInfo.category}/${thisVobName}/${relativePath}`;
    try {
      const historyRes = await fetchFileVersionHistorySSH(sshServers, absolutePath, '', { priority: 'normal' });
      if (!historyRes.ok || historyRes.latestVersion === null || historyRes.latestVersion === undefined) return null;
      // Reuses the view fetchFileVersionHistorySSH just found for this exact
      // file/server, skipping fetchFileVersionsSSH's own duplicate probe.
      const res = await fetchFileVersionsSSH(sshServers, absolutePath, '', [historyRes.latestVersion], { priority: 'normal', effectiveViews: historyRes.effectiveViews || null });
      const match = res.results?.find(r => r.version === historyRes.latestVersion);
      return match
        ? { content: match.content, base64: match.base64, byteLength: match.byteLength, isDirectory: match.isDirectory, version: historyRes.latestVersion, absolutePath }
        : null;
    } catch (err) {
      // Most common cause: this file simply doesn't exist under thisVobName
      // at all (e.g. it was added only after the branch point, or the VOBs
      // don't actually share this subtree) — not a real error, just "nothing
      // to compare against", so this is swallowed rather than skipped-with-error.
      return null;
    }
  };

  for (let start = 0; start < relativePathsList.length; start += batchSize) {
    const batch = relativePathsList.slice(start, start + batchSize);
    const batchResults = await Promise.all(
      batch.map(async relativePath => {
        const infoA = attrA.get(relativePath);
        const infoB = attrB.get(relativePath);

        const [sideA, sideB] = await Promise.all([
          infoA ? fetchAttributedSide(infoA) : infoB ? fetchUnattributedSide(vobA, infoB, relativePath) : Promise.resolve(null),
          infoB ? fetchAttributedSide(infoB) : infoA ? fetchUnattributedSide(vobB, infoA, relativePath) : Promise.resolve(null)
        ]);

        if ((infoA && sideA?.error) || (infoB && sideB?.error)) {
          filesSkipped.push({ filePath: relativePath, error: sideA?.error || sideB?.error });
          return null;
        }

        // checkinLog line matching (getVobFinalFileAttributions) can't tell a
        // directory element from a real file purely by name pattern the way
        // isDirectoryElement does for known junk patterns — ClearCase itself
        // is the only authority on that, and fetchFileVersionsSSH already
        // asked it (isDirectory: true when the path resolved to a dir and
        // content is just an "[DIRECTORY: ...]" placeholder + a one-level ls,
        // not real file content). Comparing that placeholder text would
        // surface every VOB's internal directories as "different files".
        if (sideA?.isDirectory || sideB?.isDirectory) return null;

        const contentA = sideA?.content ?? '';
        const contentB = sideB?.content ?? '';
        const identical = contentA === contentB;
        if (identical) return null;

        // sideX.liveReporter/liveViewTag/liveDate are only set when
        // fetchAttributedSide bumped the compared version past what the CR
        // attributes (see its comment) — in that case the CR's own
        // reporter/viewTag/dateSubmitted describe a checkin that is NOT the
        // version actually being compared here and must not be shown next
        // to it, or the UI looks like it compared a stale version.
        const wasBumpedA = infoA && sideA && sideA.version !== infoA.newVersion;
        const wasBumpedB = infoB && sideB && sideB.version !== infoB.newVersion;
        return {
          filePath: relativePath,
          fileName: relativePath.split('/').pop() || relativePath,
          a: infoA
            ? {
                crid: wasBumpedA ? null : infoA.crid,
                reporter: wasBumpedA ? (sideA.liveReporter || null) : infoA.reporter,
                viewTag: wasBumpedA ? (sideA.liveViewTag || null) : infoA.viewTag,
                dateSubmitted: wasBumpedA ? (sideA.liveDate || '') : infoA.dateSubmitted,
                version: sideA?.version ?? infoA.newVersion,
                checkinLog: infoA.checkinLog,
                hasHistory: true,
                content: contentA,
                base64: sideA?.base64 || '',
                absolutePath: infoA.filePath
              }
            : { hasHistory: false, content: contentA, base64: sideA?.base64 || '', absolutePath: sideA?.absolutePath },
          b: infoB
            ? {
                crid: wasBumpedB ? null : infoB.crid,
                reporter: wasBumpedB ? (sideB.liveReporter || null) : infoB.reporter,
                viewTag: wasBumpedB ? (sideB.liveViewTag || null) : infoB.viewTag,
                dateSubmitted: wasBumpedB ? (sideB.liveDate || '') : infoB.dateSubmitted,
                version: sideB?.version ?? infoB.newVersion,
                checkinLog: infoB.checkinLog,
                hasHistory: true,
                content: contentB,
                base64: sideB?.base64 || '',
                absolutePath: infoB.filePath
              }
            : { hasHistory: false, content: contentB, base64: sideB?.base64 || '', absolutePath: sideB?.absolutePath }
        };
      })
    );
    results.push(...batchResults.filter(Boolean));
    if (typeof options.onProgress === 'function') {
      try {
        options.onProgress({
          done: Math.min(start + batchSize, relativePathsList.length),
          total: relativePathsList.length,
          newFiles: batchResults.filter(Boolean)
        });
      } catch (_) {}
    }
  }

  results.sort((a, b) => a.filePath.localeCompare(b.filePath));

  return {
    vobA,
    vobB,
    totalCompared: relativePathsList.length,
    differentCount: results.length,
    files: results,
    filesSkipped
  };
}

// ---------------------------------------------------------------------------
// Full VOB compare ("코드 비교"): unlike compareVobs (CR-attribution based —
// only ever looks at files some tracked CR touched), this walks EVERY file
// in both VOBs so nothing that was ever changed outside Mantis tracking is
// missed. A VOB can hold tens of thousands of files, and fetching full
// content for every single one over SSH would take far too long, so this
// relies on fetchVobFileListingSSH's single-round-trip size+mtime listing
// (~15s for ~19k files, measured) to cut the real work down to just the
// files that need it:
//   1. A size mismatch proves two files differ without reading either one.
//   2. A size+mtime MATCH against this VOB's own cached listing from a
//      previous run means ClearCase has nothing new to say about this file
//      since last time, so its previous identical/different verdict (cached
//      on disk, see FULL_COMPARE_CACHE_DIR below) is reused outright.
//   3. Only the remainder (new, resized, or re-touched-but-same-size files)
//      ever needs its actual content fetched and diffed.
const FULL_COMPARE_CACHE_DIR = path.join(DATA_DIR, 'vob_full_compare_cache');
if (!fs.existsSync(FULL_COMPARE_CACHE_DIR)) {
  try { fs.mkdirSync(FULL_COMPARE_CACHE_DIR, { recursive: true }); } catch (e) {}
}

function fullCompareCacheKey(vobA, vobB) {
  // Order-independent so comparing A-vs-B reuses the same cache as B-vs-A
  const [x, y] = [vobA, vobB].sort();
  return `${x}__${y}`;
}

// This cache's correctness depends entirely on mtime comparisons catching
// every real change — fine for ClearCase's own writes, but a cache entry
// saved before, say, a clock skew, a restored/rebased VOB, or any write path
// that doesn't bump mtime the way expected would silently serve a stale
// verdict forever since there was no other expiry. Capping entries at 24h
// bounds how long such a blind spot could go unnoticed, while still letting
// same-day repeat compares (the common case) skip almost all content
// fetches exactly as before.
const FULL_COMPARE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function loadFullCompareCache(vobA, vobB) {
  const file = path.join(FULL_COMPARE_CACHE_DIR, `${fullCompareCacheKey(vobA, vobB)}.json`);
  try {
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const savedAt = data.savedAt ? Date.parse(data.savedAt) : NaN;
      if (!isNaN(savedAt) && Date.now() - savedAt > FULL_COMPARE_CACHE_MAX_AGE_MS) {
        return { entries: {} };
      }
      return data;
    }
  } catch (e) {}
  return { entries: {} }; // relativePath -> { sizeA, sizeB, mtimeA, mtimeB, identical }
}

function saveFullCompareCache(vobA, vobB, data) {
  const file = path.join(FULL_COMPARE_CACHE_DIR, `${fullCompareCacheKey(vobA, vobB)}.json`);
  try {
    if (!fs.existsSync(FULL_COMPARE_CACHE_DIR)) fs.mkdirSync(FULL_COMPARE_CACHE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch (e) {
    console.warn('[FullCompareCache] Failed to save:', e.message);
  }
  sweepStaleFullCompareCache();
}

// No standalone timer/cron for this — a full compare (the only thing that
// writes to this directory) is infrequent enough that piggybacking the sweep
// on every save keeps the dir bounded without adding a background job to
// reason about. mtime (file write time), not savedAt inside the JSON, is
// used here so a file that somehow has no/garbled savedAt still ages out.
function sweepStaleFullCompareCache() {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(FULL_COMPARE_CACHE_DIR)) {
      if (!name.endsWith('.json')) continue;
      const fp = path.join(FULL_COMPARE_CACHE_DIR, name);
      try {
        const stat = fs.statSync(fp);
        if (now - stat.mtimeMs > FULL_COMPARE_CACHE_MAX_AGE_MS) fs.unlinkSync(fp);
      } catch (e) {}
    }
  } catch (e) {}
}

/**
 * Full-VOB "코드 비교": every file either VOB has, not just CR-touched ones.
 * See the block comment above for the size/mtime pre-filter strategy that
 * makes this feasible on VOBs with tens of thousands of files.
 */
export async function compareVobsFull(vobA, vobB, sshServers, options = {}) {
  const { fetchVobFileListingSSH, readLiveFileContentsBatchSSH, readLiveFileContentSSH } = await import('./ssh.js');

  if (typeof options.onProgress === 'function') {
    try { options.onProgress({ phase: 'listing', done: 0, total: 0 }); } catch (_) {}
  }

  const [listingA, listingB] = await Promise.all([
    fetchVobFileListingSSH(sshServers, vobA, { priority: 'normal' }),
    fetchVobFileListingSSH(sshServers, vobB, { priority: 'normal' })
  ]);

  const cache = loadFullCompareCache(vobA, vobB);
  const cacheEntries = cache.entries || {};

  const allRelativePaths = new Set([...listingA.files.keys(), ...listingB.files.keys()]);
  const relativePathsList = Array.from(allRelativePaths);

  const results = [];
  const filesSkipped = [];
  const newCacheEntries = {};
  const toFetch = [];

  // Binary files are INCLUDED by default (judged by size only, same as any
  // other file above) — options.excludeBinary opts into the old
  // always-skip behavior for when the user only cares about source changes.
  // Content is never fetched for a binary either way: even two same-size
  // binaries landing in the "needs content fetch" bucket below would just
  // get byte-for-byte text-diffed, which is meaningless for a binary and
  // wastes an SSH round-trip — so a same-size binary pair is reported as
  // "can't tell, no content comparison" rather than silently calling it
  // identical.
  for (const relativePath of relativePathsList) {
    const fileName = relativePath.split('/').pop() || relativePath;
    const isBin = isBinaryFile(fileName, relativePath);
    if (isBin && options.excludeBinary) continue;

    const metaA = listingA.files.get(relativePath) || null;
    const metaB = listingB.files.get(relativePath) || null;

    // Present on only one side: always a real difference, no content fetch
    // needed to prove it (identical-content-but-missing-on-one-side is not
    // a real scenario — if it's missing, it's missing).
    if (!metaA || !metaB) {
      results.push({
        filePath: relativePath,
        fileName,
        onlyIn: metaA ? 'a' : 'b',
        a: metaA ? { absolutePath: metaA.absolutePath, size: metaA.size } : { absolutePath: null },
        b: metaB ? { absolutePath: metaB.absolutePath, size: metaB.size } : { absolutePath: null }
      });
      continue;
    }

    // Size differs: definitely different, skip content fetch entirely.
    if (metaA.size !== metaB.size) {
      results.push({
        filePath: relativePath,
        fileName,
        a: { absolutePath: metaA.absolutePath, size: metaA.size },
        b: { absolutePath: metaB.absolutePath, size: metaB.size }
      });
      newCacheEntries[relativePath] = { sizeA: metaA.size, sizeB: metaB.size, mtimeA: metaA.mtime, mtimeB: metaB.mtime, identical: false };
      continue;
    }

    // Same-size binary pair: can't meaningfully text-diff it, and a
    // byte-identical check would need the same SSH content fetch a real
    // diff does anyway with none of the benefit — reported as "same size,
    // content unverified" rather than silently assumed identical or forced
    // through the text-diff path below. Not cached either: there's no
    // verdict to reuse next time, only a size/mtime pair that'll just
    // re-hit this same branch.
    if (isBin) {
      results.push({
        filePath: relativePath,
        fileName,
        isBinarySameSize: true,
        a: { absolutePath: metaA.absolutePath, size: metaA.size },
        b: { absolutePath: metaB.absolutePath, size: metaB.size }
      });
      continue;
    }

    // Same-size pair that's huge by TEXT-diff standards even though its
    // extension isn't in BINARY_FILE_RE — these are real VOBs' generated
    // data dumps (seen in practice: multi-MB .dat/.RESULT catalog exports
    // that are nominally "text" but aren't source anyone reviews line by
    // line). Treated exactly like the same-size-binary case above: "can't
    // tell, no content comparison" rather than spending an SSH content fetch
    // (and, for truly oversized ones, risking execSSHBuffer's 25MB ceiling)
    // on something that was never going to render as a meaningful code diff.
    const SOURCE_FILE_SIZE_CAP = 2 * 1024 * 1024;
    if (metaA.size > SOURCE_FILE_SIZE_CAP) {
      results.push({
        filePath: relativePath,
        fileName,
        isTooLargeSameSize: true,
        a: { absolutePath: metaA.absolutePath, size: metaA.size },
        b: { absolutePath: metaB.absolutePath, size: metaB.size }
      });
      continue;
    }

    // Same size: check whether this exact pairing was already resolved by a
    // previous full compare (mtimes on both sides unchanged since then).
    const cached = cacheEntries[relativePath];
    if (cached && cached.sizeA === metaA.size && cached.sizeB === metaB.size &&
        cached.mtimeA === metaA.mtime && cached.mtimeB === metaB.mtime) {
      newCacheEntries[relativePath] = cached;
      if (!cached.identical) {
        results.push({
          filePath: relativePath,
          fileName,
          a: { absolutePath: metaA.absolutePath, size: metaA.size },
          b: { absolutePath: metaB.absolutePath, size: metaB.size },
          fromCache: true
        });
      }
      continue;
    }

    toFetch.push({ relativePath, fileName, metaA, metaB });
  }

  // Batched over BOTH files-per-round-trip (readLiveFileContentsBatchSSH packs
  // many paths into one SSH exec) AND concurrent connections (sshPool.maxPerHost
  // parallel execs at once) — previously this fetched content with one SSH exec
  // PER FILE PER SIDE (2 execs/file), which dominated runtime on VOB pairs with
  // many same-size-but-changed files since each exec pays its own channel-open
  // round-trip regardless of file size. A chunk is capped on TWO axes: file
  // count (FILES_PER_EXEC, so the command string itself can't get unwieldy)
  // and total raw bytes (CHUNK_BYTE_CAP) — execSSHBuffer hard-fails an exec
  // whose combined stdout exceeds 25MB, and base64 inflates size by ~1.33x,
  // so a cluster of same-directory files that are each modest but numerous
  // (confirmed in practice: 25 files around 80KB each, all under one VOB's
  // db-alter directory, summed to ~20MB raw / ~27MB base64'd and silently
  // dropped the ENTIRE chunk as "missing" once that ceiling was hit) would
  // otherwise overflow it even while comfortably under the file-count cap.
  const FILES_PER_EXEC = 40;
  const CHUNK_BYTE_CAP = 8 * 1024 * 1024; // stays well under the 25MB exec ceiling after base64's ~1.33x inflation
  // Nothing in toFetch should exceed SOURCE_FILE_SIZE_CAP (2MB) any more —
  // anything bigger was already diverted to isTooLargeSameSize above — so in
  // practice hugeFiles is always empty today. Kept as a backstop rather than
  // removed: if SOURCE_FILE_SIZE_CAP is ever raised past CHUNK_BYTE_CAP, a
  // single oversized file could still land here and would otherwise either
  // form a lone chunk risking the 25MB ceiling once base64'd, or force every
  // batch containing it to break early — this routes it to the original
  // un-batched path instead, which base64-encodes nothing and so tolerates
  // up to execSSHBuffer's full 25MB raw ceiling.
  const hugeFiles = toFetch.filter(f => Math.max(f.metaA.size, f.metaB.size) > CHUNK_BYTE_CAP);
  const batchable = toFetch.filter(f => Math.max(f.metaA.size, f.metaB.size) <= CHUNK_BYTE_CAP);
  // Each chunk below acquires TWO SSH pool connections at once — one for
  // vobA's content fetch, one for vobB's — so chunk parallelism must stay
  // within maxPerHost connections PER SIDE, not per chunk. Most VOB pairs
  // live on different servers, where that's fine as-is (each side draws from
  // its own host's pool). But vobA and vobB are often the same host (sibling
  // release branches of the same subsystem, same ClearCase server) — there,
  // `maxPerHost` concurrent chunks means 2x `maxPerHost` simultaneous
  // acquire() calls hitting that ONE host's pool, which only ever grants
  // `maxPerHost` at a time. Confirmed by direct measurement: 10 concurrent
  // chunks (my sshPool.maxPerHost) against two same-host VOBs took 7.2s for
  // 800 files (110 files/s) from pool queuing/connection churn, vs 0.4s
  // (1087 files/s) once concurrency was halved to actually fit the pool.
  const sameHost = listingA.serverHost && listingA.serverHost === listingB.serverHost;
  const concurrency = Math.max(1, Math.floor((sshPool.maxPerHost || 3) / (sameHost ? 2 : 1)));
  let done = 0;
  const total = toFetch.length;
  if (typeof options.onProgress === 'function') {
    try { options.onProgress({ phase: 'comparing', done: 0, total }); } catch (_) {}
  }

  for (let hStart = 0; hStart < hugeFiles.length; hStart += concurrency) {
    const hugeBatch = hugeFiles.slice(hStart, hStart + concurrency);
    const hugeResults = await Promise.all(
      hugeBatch.map(async ({ relativePath, fileName, metaA, metaB }) => {
        try {
          const [contentA, contentB] = await Promise.all([
            readLiveFileContentSSH(sshServers, metaA.absolutePath, listingA.serverHost),
            readLiveFileContentSSH(sshServers, metaB.absolutePath, listingB.serverHost)
          ]);
          const identical = contentA === contentB;
          newCacheEntries[relativePath] = { sizeA: metaA.size, sizeB: metaB.size, mtimeA: metaA.mtime, mtimeB: metaB.mtime, identical };
          if (identical) return null;
          return {
            filePath: relativePath,
            fileName,
            a: { absolutePath: metaA.absolutePath, size: metaA.size, content: contentA },
            b: { absolutePath: metaB.absolutePath, size: metaB.size, content: contentB }
          };
        } catch (err) {
          filesSkipped.push({ filePath: relativePath, error: err.message });
          return null;
        }
      })
    );
    results.push(...hugeResults.filter(Boolean));
    done += hugeBatch.length;
    if (typeof options.onProgress === 'function') {
      try { options.onProgress({ phase: 'comparing', done, total }); } catch (_) {}
    }
  }

  for (let start = 0; start < batchable.length; ) {
    const megaBatch = [];
    while (start < batchable.length && megaBatch.length < FILES_PER_EXEC * concurrency) {
      megaBatch.push(batchable[start++]);
    }
    const chunks = [];
    let cur = [];
    let curBytes = 0;
    for (const item of megaBatch) {
      const itemBytes = item.metaA.size + item.metaB.size;
      if (cur.length > 0 && (cur.length >= FILES_PER_EXEC || curBytes + itemBytes > CHUNK_BYTE_CAP)) {
        chunks.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(item);
      curBytes += itemBytes;
    }
    if (cur.length > 0) chunks.push(cur);

    const chunkResults = await Promise.all(
      chunks.map(async (chunk) => {
        // The full listing already resolved each side's absolute LIVE path
        // (the view's current checked-out content, no @@/branch/N version
        // suffix needed) — read it directly rather than going through the
        // CR-oriented version-suffix helpers, which assume a checkinLog to
        // resolve a branch/version from and don't apply here.
        const pathsA = chunk.map(c => c.metaA.absolutePath);
        const pathsB = chunk.map(c => c.metaB.absolutePath);
        const [contentMapA, contentMapB] = await Promise.all([
          readLiveFileContentsBatchSSH(sshServers, pathsA, listingA.serverHost),
          readLiveFileContentsBatchSSH(sshServers, pathsB, listingB.serverHost)
        ]);

        const out = [];
        for (const { relativePath, fileName, metaA, metaB } of chunk) {
          const contentA = contentMapA.get(metaA.absolutePath);
          const contentB = contentMapB.get(metaB.absolutePath);
          if (contentA == null || contentB == null) {
            filesSkipped.push({ filePath: relativePath, error: '파일 내용을 가져오지 못했습니다.' });
            continue;
          }
          const identical = contentA === contentB;
          newCacheEntries[relativePath] = { sizeA: metaA.size, sizeB: metaB.size, mtimeA: metaA.mtime, mtimeB: metaB.mtime, identical };
          if (identical) continue;
          out.push({
            filePath: relativePath,
            fileName,
            a: { absolutePath: metaA.absolutePath, size: metaA.size, content: contentA },
            b: { absolutePath: metaB.absolutePath, size: metaB.size, content: contentB }
          });
        }
        return out;
      })
    );

    const newFiles = chunkResults.flat();
    results.push(...newFiles);
    done += megaBatch.length;
    if (typeof options.onProgress === 'function') {
      try { options.onProgress({ phase: 'comparing', done, total, newFiles }); } catch (_) {}
    }
  }

  saveFullCompareCache(vobA, vobB, { entries: newCacheEntries, savedAt: new Date().toISOString() });

  results.sort((a, b) => a.filePath.localeCompare(b.filePath));

  return {
    vobA,
    vobB,
    totalFilesA: listingA.fileCount,
    totalFilesB: listingB.fileCount,
    totalCompared: relativePathsList.length,
    differentCount: results.length,
    files: results,
    filesSkipped
  };
}

/**
 * Automated audit & priority collection routine for a VOB:
 * 1. Audits all candidate CRs in this VOB.
 * 2. Re-parses checkinLogs to restore any previously omitted files (e.g. extensionless, binary, or new checkins).
 * 3. Scrapes live Mantis pages for target/recent CRs to catch newly added checkin items.
 * 4. Updates the local DB file immediately if new files or changes were discovered.
 * 5. Reconciles diff caches: checks if cached files match cr.filePaths. If files are missing, queues priority collection.
 * 6. Wakes background indexer and returns comprehensive audit report.
 */
export async function auditAndCollectVob(vobName, requestedCrids = [], mantisUrl, targetFilePath = null) {
  if (!isIndexInitialized) initCacheIndex();
  const { fetchCRPageDetails, parseCheckinLog, getLocalDatabase, DB_FILE } = await import('./sync.js');
  const { crs, meta } = getLocalDatabase();
  const effectiveMantisUrl = mantisUrl || meta?.mantisUrl || 'http://192.168.16.200';

  let newlyDiscoveredFiles = 0;
  let updatedCrsCount = 0;
  let dbChanged = false;
  const queuedCrids = new Set((requestedCrids || []).filter(Boolean));

  const hasSpecificRequests = Array.isArray(requestedCrids) && requestedCrids.length > 0;
  const targetCridSet = new Set((requestedCrids || []).map(String));

  // 1. Identify CRs to audit (restrict strictly to requestedCrids if specified)
  const candidateCrs = (crs || []).filter(cr => {
    if (hasSpecificRequests) {
      return targetCridSet.has(String(cr.crid)) || targetCridSet.has(String(cr.id));
    }
    if ((cr.filePaths || []).some(fp => extractVobFromPath(fp) === vobName)) return true;
    if (cr.checkinLog && (cr.checkinLog.includes(vobName) || cr.checkinLog.includes('/vobs/'))) return true;
    if (cr.vob && cr.vob.includes(vobName)) return true;
    return false;
  });

  // 2. Re-audit checkinLogs using the latest parser
  for (const cr of candidateCrs) {
    if (!cr.checkinLog) continue;
    const parsed = parseCheckinLog(cr.checkinLog);
    const existingPathSet = new Set(cr.filePaths || []);
    const newlyFound = (parsed.filePaths || []).filter(p => !existingPathSet.has(p));

    if (newlyFound.length > 0) {
      cr.filePaths = Array.from(new Set([...(cr.filePaths || []), ...parsed.filePaths]));
      cr.files = Array.from(new Set([...(cr.files || []), ...parsed.files]));
      newlyDiscoveredFiles += newlyFound.length;
      updatedCrsCount++;
      dbChanged = true;
      queuedCrids.add(cr.crid);
    }
  }

  // 3. For target CRs or CRs with 0 files touching this VOB, check live Mantis page in parallel
  const liveAuditTargets = candidateCrs.filter(cr =>
    requestedCrids.includes(cr.crid) ||
    !cr.filePaths?.length ||
    (cr.lastUpdated && cr.lastUpdated.includes('2026'))
  ).slice(0, 15);

  if (liveAuditTargets.length > 0) {
    await Promise.allSettled(liveAuditTargets.map(async cr => {
      try {
        const details = await fetchCRPageDetails(cr.id, effectiveMantisUrl);
        if (details && details.checkinLog) {
          const parsed = parseCheckinLog(details.checkinLog);
          const existingPathSet = new Set(cr.filePaths || []);
          const newlyFound = (parsed.filePaths || []).filter(p => !existingPathSet.has(p));
          if (newlyFound.length > 0 || (parsed.filePaths && parsed.filePaths.length > (cr.filePaths?.length || 0))) {
            cr.checkinLog = details.checkinLog;
            cr.filePaths = parsed.filePaths;
            cr.files = parsed.files;
            newlyDiscoveredFiles += newlyFound.length;
            updatedCrsCount++;
            dbChanged = true;
            queuedCrids.add(cr.crid);
          }
        }
      } catch (err) {
        // Non-fatal
      }
    }));
  }

  // 4. Save DB to disk if updated
  if (dbChanged) {
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(crs), 'utf8');
      const altPaths = [
        path.join(os.homedir(), 'Library', 'Application Support', 'mantis-cr-search-hub', 'data', 'cr_database.json'),
        path.join(os.homedir(), 'Library', 'Application Support', 'Mantis CR Ultra Hub', 'data', 'cr_database.json')
      ];
      for (const p of altPaths) {
        try {
          if (fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify(crs), 'utf8');
        } catch (_) {}
      }
      console.log(`[DiffCache Audit] Successfully updated ${updatedCrsCount} CRs with ${newlyDiscoveredFiles} newly discovered files.`);
    } catch (e) {
      console.warn('[DiffCache Audit] DB save error:', e.message);
    }
  }

  // 5. Diff-cache reconciliation: check if any file in cr.filePaths (for this VOB) is missing from the cache
  for (const cr of candidateCrs) {
    const vobFiles = (cr.filePaths || []).filter(fp => extractVobFromPath(fp) === vobName && !isDirectoryElement(fp));
    if (vobFiles.length === 0) continue;

    if (!hasCRDiffCache(cr.crid)) {
      queuedCrids.add(cr.crid);
    } else {
      const cached = await getCRDiffCacheLiteAsync(cr.crid);
      if (!cached || !Array.isArray(cached.files)) {
        queuedCrids.add(cr.crid);
      } else {
        const cachedPaths = new Set(cached.files.map(f => f.filePath));
        const missingVobFiles = vobFiles.filter(fp => !cachedPaths.has(fp));
        if (missingVobFiles.length > 0) {
          queuedCrids.add(cr.crid);
        }
      }
    }
  }

  // 6. Queue priority indexing
  for (const crid of queuedCrids) {
    backgroundDiffIndexer.queuePriority(crid, vobName, targetFilePath);
  }
  backgroundDiffIndexer.wake();

  return {
    ok: true,
    auditedCount: candidateCrs.length,
    updatedCrsCount,
    newlyDiscoveredFiles,
    queued: queuedCrids.size,
    queuedCrids: Array.from(queuedCrids)
  };
}

/**
 * Get global stats about local diff cache (0ms in-memory query, 0 sync disk I/O)
 */
export function getDiffCacheStats() {
  if (!isIndexInitialized) initCacheIndex();
  return {
    crCount: cacheIndex.size,
    totalFiles: totalCachedFiles || (cacheIndex.size * 3),
    totalSizeBytes: totalCachedBytes,
    totalSizeFormatted: `${(totalCachedBytes / (1024 * 1024)).toFixed(2)} MB`
  };
}

/**
 * Batch prefetch diffs for a list of CRs
 */
export async function batchIndexDiffs(crs, sshConfig, options = {}) {
  const { maxCRs = 50, maxFilesPerCR = Infinity, onProgress } = options;
  const targets = crs.slice(0, maxCRs);

  let successCount = 0;
  let skippedCount = 0;
  let failCount = 0;

  for (let i = 0; i < targets.length; i++) {
    const cr = targets[i];
    const cached = await getCRDiffCacheAsync(cr.crid);
    if (cached && cached.files && cached.files.length > 0) {
      skippedCount++;
      if (onProgress) onProgress({ current: i + 1, total: targets.length, crid: cr.crid, status: 'cached' });
      continue;
    }

    try {
      await fetchAndCacheCRDiff(cr, sshConfig, maxFilesPerCR);
      successCount++;
      if (onProgress) onProgress({ current: i + 1, total: targets.length, crid: cr.crid, status: 'success' });
    } catch (err) {
      failCount++;
      if (onProgress) onProgress({ current: i + 1, total: targets.length, crid: cr.crid, status: 'fail', error: err.message });
    }
  }

  return {
    total: targets.length,
    successCount,
    skippedCount,
    failCount
  };
}

// A CR at or above this many files can have a cache file reaching several
// hundred MB (each entry carries a full unified diff). Reading/parsing one
// of those still costs real event-loop time even with async I/O, so only
// one such CR is ever processed concurrently — letting several workers pile
// onto several large CRs at once was what made the whole server go
// unresponsive for stretches while multiple 500MB+ JSON.parse calls
// competed for the single JS thread.
const LARGE_CR_FILE_THRESHOLD = 200;

/**
 * Background Automatic Diff Indexer Service
 * High-performance concurrent worker pool (up to 10 workers) for parallel diff collection
 */
class BackgroundDiffIndexer {
  constructor() {
    this.enabled = false; // User preference (default OFF — user opts in via Settings)
    this.isRunning = false;
    this.status = 'idle'; // 'idle' | 'running' | 'completed' | 'paused' | 'waiting_ssh'
    this.concurrency = 3; // 1 ~ 10 parallel workers (default 3)
    this.activeWorkers = 0;
    this.activeCrids = new Set(); // Currently processing CR IDs
    this.activeLargeCrids = new Set(); // Subset of activeCrids whose file count exceeds LARGE_CR_FILE_THRESHOLD
    this.activeTasks = new Map(); // crid -> { crid, currentFile, filePath, fileIndex, totalFiles, updatedAt }
    this.priorityTasks = [];
    this.priorityQueue = []; // CR IDs to process immediately (e.g. newly synced CRs)
    this.priorityVobs = new Map(); // crid -> targetVob
    this.priorityTargetFiles = new Map(); // crid -> targetFilePath
    this.sshConfig = null;
    this.lastError = null;
    this.lastProcessedAt = null;
    this.processedCount = 0;
    this.completedCrids = new Set(); // CR IDs successfully indexed during current session
    this.failedAttempts = new Map(); // crid -> { count, lastFailedAt }
    this.allCrsProvider = null;
    this._wakeResolve = null;
  }

  _sleep(ms) {
    return new Promise(res => {
      const timer = setTimeout(() => {
        this._wakeResolve = null;
        res();
      }, ms);
      this._wakeResolve = () => {
        clearTimeout(timer);
        this._wakeResolve = null;
        res();
      };
    });
  }

  wake() {
    if (typeof this._wakeResolve === 'function') {
      this._wakeResolve();
    }
  }

  setConcurrency(val) {
    const num = parseInt(val, 10);
    if (!isNaN(num) && num >= 1 && num <= 10) {
      this.concurrency = num;
      console.log(`[BackgroundDiffIndexer] Concurrency set to ${this.concurrency} parallel workers`);
      if (sshPool && typeof sshPool.setMaxPerHost === 'function') {
        sshPool.setMaxPerHost(Math.max(3, num));
      }
    }
  }

  init(allCrsProvider, sshConfig, initialConcurrency) {
    this.allCrsProvider = allCrsProvider;
    this.sshConfig = sshConfig;
    if (initialConcurrency) {
      this.setConcurrency(initialConcurrency);
    } else if (sshPool && typeof sshPool.setMaxPerHost === 'function') {
      sshPool.setMaxPerHost(Math.max(3, this.concurrency));
    }
    if (this.enabled) {
      this.start();
    }
  }

  updateSSHConfig(sshConfig) {
    this.sshConfig = sshConfig;
    this.wake();
  }

  queuePriority(crid, targetVob = null, targetFilePath = null) {
    const normId = normalizeCrid(crid);
    this.completedCrids.delete(normId);
    this.completedCrids.delete(crid);
    this.failedAttempts.delete(normId);
    this.failedAttempts.delete(crid);
    if (targetVob) {
      this.priorityVobs.set(normId, targetVob);
      this.priorityVobs.set(crid, targetVob);
    }
    if (targetFilePath) {
      this.priorityTargetFiles.set(normId, targetFilePath);
      this.priorityTargetFiles.set(crid, targetFilePath);
    }
    // Prevent duplicate entries: skip if already actively running or already in queue
    if (!this.priorityQueue.includes(normId) && !this.activeCrids.has(normId) && !this.activeCrids.has(crid)) {
      this.priorityQueue.unshift(normId);
    }
    // Explicit priority items should run immediately even if auto-sweep is disabled
    if (!this.isRunning) {
      this.isRunning = true;
      this._runLoop();
    } else {
      this.wake();
    }
  }

  queueUpdates(crList) {
    if (!Array.isArray(crList)) return;
    for (const cr of crList) {
      const crid = cr?.crid || cr;
      if (crid) {
        const normId = normalizeCrid(crid);
        this.completedCrids.delete(normId);
        this.completedCrids.delete(crid);
        this.failedAttempts.delete(normId);
        this.failedAttempts.delete(crid);
        if (!this.priorityQueue.includes(normId) && !this.activeCrids.has(normId) && !this.activeCrids.has(crid)) {
          this.priorityQueue.push(normId);
        }
      }
    }
    this.wake();
  }

  removeCR(crid) {
    const safeId = String(crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
    const normId = normalizeCrid(crid);
    this.completedCrids.delete(safeId);
    this.completedCrids.delete(normId);
    this.failedAttempts.delete(safeId);
    this.failedAttempts.delete(normId);
    this.priorityVobs.delete(safeId);
    this.priorityVobs.delete(normId);
    this.priorityTargetFiles.delete(safeId);
    this.priorityTargetFiles.delete(normId);
    this.activeTasks.delete(safeId);
    this.activeTasks.delete(normId);
    this.activeCrids.delete(safeId);
    this.activeCrids.delete(normId);
    this.priorityQueue = this.priorityQueue.filter(id => id !== safeId && id !== normId);
    deleteCRDiffCache(safeId);
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.enabled = true;
    this._runLoop();
  }

  pause() {
    this.enabled = false;
    this.status = 'paused';
    this.wake();
  }

  resume() {
    this.enabled = true;
    if (!this.isRunning) {
      this.start();
    } else {
      this.wake();
    }
  }

  getStatus() {
    const stats = getDiffCacheStats();
    const allCrs = typeof this.allCrsProvider === 'function' ? this.allCrsProvider() : [];
    const crsWithFiles = allCrs.filter(c => c.files && c.files.length > 0);
    const totalTargetCount = crsWithFiles.length || allCrs.length || 1;

    // Accurately count FULLY cached CRs that belong to current target CRs with
    // files — a CR whose cache exists but has fewer files than it actually
    // has (e.g. saved back when collection was capped) must not count as
    // done, or the progress bar shows 100% while VOB history and everything
    // else reading the cache is still missing most of that CR's files.
    //
    // meta.fileCount is undefined until a CR's cache is actually read once
    // through getCRDiffCache/getCRDiffCacheAsync (initCacheIndex only
    // stat()s files at boot to stay fast — see its comment). Right after
    // startup essentially every cached CR is in that "not yet read" state,
    // so treating undefined as "incomplete" made the progress bar show
    // 0/N right after a fresh install even though most CRs were already
    // Exclude CRs that are actively being indexed or waiting in the priority queue
    const activeAndQueued = new Set([
      ...Array.from(this.activeCrids),
      ...this.priorityQueue.map(item => (typeof item === 'object' ? item.crid : item))
    ]);

    let cachedTargetCRs = 0;
    for (const cr of crsWithFiles) {
      // If this CR is currently active or queued for (re)indexing, it is NOT complete yet!
      if (activeAndQueued.has(cr.crid)) {
        continue;
      }
      if (this.completedCrids.has(cr.crid)) {
        cachedTargetCRs++;
        continue;
      }
      const safeId = String(cr.crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
      const meta = cacheIndex.get(safeId);
      if (!meta) continue;
      if (meta.isComplete) {
        cachedTargetCRs++;
        continue;
      }
      if (typeof meta.fileCount === 'number' && meta.fileCount <= 10 && cr.files.length > 15) continue;
      cachedTargetCRs++;
    }

    // Pending queued items that have not yet been assigned to a worker
    const queuedCrids = this.priorityQueue
      .map(item => (typeof item === 'object' ? item.crid : item))
      .filter(crid => !this.activeCrids.has(crid));

    const queuedTasks = queuedCrids.slice(0, 30).map(crid => {
      const cr = (allCrs || []).find(c => String(c.crid) === String(crid) || String(c.id) === String(crid));
      return {
        crid,
        summary: cr?.cleanSummary || cr?.summary || '',
        totalFiles: cr?.files?.length || cr?.filePaths?.length || 0,
        status: 'queued'
      };
    });

    const remainingCount = Math.max(0, totalTargetCount - cachedTargetCRs);
    const progressPercent = Math.min(100, (cachedTargetCRs / totalTargetCount) * 100);
    const activeList = Array.from(this.activeCrids);

    return {
      enabled: this.enabled,
      status: this.status,
      concurrency: this.concurrency,
      activeWorkers: this.activeWorkers,
      activeCrids: activeList,
      activeTasks: Array.from(this.activeTasks.values()),
      queuedTasks,
      queuedTotalCount: queuedCrids.length,
      currentCrid: activeList.length > 0 ? activeList.join(', ') : null,
      totalCRs: allCrs.length,
      targetCRsWithFiles: crsWithFiles.length,
      cachedCRs: cachedTargetCRs,
      remainingCRs: remainingCount,
      priorityQueueCount: this.priorityQueue.length,
      activeCount: this.activeCrids.size,
      pendingCount: activeAndQueued.size,
      totalFiles: stats.totalFiles,
      totalSizeBytes: stats.totalSizeBytes,
      totalSizeFormatted: stats.totalSizeFormatted,
      percentage: Number(progressPercent.toFixed(1)),
      lastProcessedAt: this.lastProcessedAt,
      lastError: this.lastError
    };
  }

  _pickNextCR(allCrs) {
    if (!isIndexInitialized) initCacheIndex();

    // 1. Check priority queue first
    while (this.priorityQueue.length > 0) {
      const priorityId = this.priorityQueue.shift();
      const normPriorityId = normalizeCrid(priorityId);
      if (!this.activeCrids.has(normPriorityId) && !this.activeCrids.has(priorityId)) {
        const cr = allCrs.find(c => {
          const cNorm = normalizeCrid(c.crid);
          return cNorm === normPriorityId || String(c.id) === String(parseInt(normPriorityId, 10)) || c.crid === priorityId;
        });
        if (cr) {
          const normCrid = normalizeCrid(cr.crid);
          // Lock immediately upon picking so subsequent concurrent ticks never pick the same CR
          this.activeCrids.add(normCrid);
          this.activeCrids.add(cr.crid);
          return cr;
        }
        // No matching CR (stale/malformed id, or CR removed since it was
        // queued) — drop its priority hints now rather than leaving them in
        // priorityVobs/priorityTargetFiles forever, since nothing else will
        // ever pick this priorityId again to clean them up.
        this.priorityVobs.delete(normPriorityId);
        this.priorityVobs.delete(priorityId);
        this.priorityTargetFiles.delete(normPriorityId);
        this.priorityTargetFiles.delete(priorityId);
      }
    }

    // 2. Find next un-cached or modified/stale CR with files not currently in activeCrids
    const largeSlotTaken = this.activeLargeCrids.size > 0;
    const now = Date.now();
    for (const cr of allCrs) {
      if (!cr.files || cr.files.length === 0) continue;
      const normCrid = normalizeCrid(cr.crid);
      if (this.activeCrids.has(normCrid) || this.activeCrids.has(cr.crid)) continue;
      if (this.completedCrids.has(normCrid) || this.completedCrids.has(cr.crid)) continue;

      // Exponential backoff check for failed CRs (prevents CPU-burning infinite retry loops)
      const failure = this.failedAttempts.get(normCrid) || this.failedAttempts.get(cr.crid);
      if (failure) {
        const backoffMs = Math.min(1800000, 30000 * Math.pow(4, failure.count - 1));
        if (now - failure.lastFailedAt < backoffMs) {
          continue; // In backoff cooldown, skip for now
        }
      }

      // Don't start a second large CR while one is already being processed —
      // see LARGE_CR_FILE_THRESHOLD above.
      if (largeSlotTaken && cr.files.length >= LARGE_CR_FILE_THRESHOLD) continue;
      const safeId = String(cr.crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
      const meta = cacheIndex.get(safeId) || cacheIndex.get(normCrid);

      // If not cached at all in memory, pick immediately! (0ms, 0 disk I/O)
      if (!meta) {
        this.activeCrids.add(normCrid);
        this.activeCrids.add(cr.crid);
        return cr;
      }

      // If marked as fully complete and not updated in Mantis since cachedAt, skip
      if (meta.isComplete && (!cr.lastUpdated || !meta.mtimeMs || new Date(cr.lastUpdated).getTime() <= meta.mtimeMs)) {
        continue;
      }

      // Check if stale using pre-cached millisecond timestamp (0 Date object allocations per tick)
      if (cr.lastUpdated && meta.mtimeMs) {
        if (!cr._lastUpdatedMs) {
          const t = new Date(cr.lastUpdated).getTime();
          cr._lastUpdatedMs = isNaN(t) ? 0 : t;
        }
        if (cr._lastUpdatedMs > meta.mtimeMs) {
          this.activeCrids.add(normCrid);
          this.activeCrids.add(cr.crid);
          return cr;
        }
      }

      // Re-pick only CRs whose cache was saved back when per-CR file collection was capped
      // (<= 10 files while the CR actually has > 15 files). Normal CRs whose file count difference
      // is merely skipped directory elements or binary files are never endlessly re-picked.
      if (!meta.isComplete && typeof meta.fileCount === 'number' && meta.fileCount <= 10 && cr.files.length > 15) {
        this.activeCrids.add(normCrid);
        this.activeCrids.add(cr.crid);
        return cr;
      }
    }
    return null;
  }

  async _processCRWorker(targetCR) {
    const crid = targetCR.crid;
    const normCrid = normalizeCrid(crid);
    const targetVob = this.priorityVobs.get(normCrid) || this.priorityVobs.get(crid) || null;
    const targetFilePath = this.priorityTargetFiles.get(normCrid) || this.priorityTargetFiles.get(crid) || null;
    this.priorityVobs.delete(normCrid);
    this.priorityVobs.delete(crid);
    this.priorityTargetFiles.delete(normCrid);
    this.priorityTargetFiles.delete(crid);
    const isLarge = (targetCR.files || []).length >= LARGE_CR_FILE_THRESHOLD;
    this.activeWorkers++;
    this.activeCrids.add(normCrid);
    this.activeCrids.add(crid);
    if (isLarge) {
      this.activeLargeCrids.add(normCrid);
      this.activeLargeCrids.add(crid);
    }
    this.status = 'running';

    const initialTotal = (targetCR.files || []).length || 1;
    this.activeTasks.set(normCrid, {
      crid: normCrid,
      currentFile: targetFilePath ? targetFilePath.split('/').pop() : (targetCR.files?.[0] || '준비 중...'),
      filePath: targetFilePath || targetCR.filePaths?.[0] || targetCR.files?.[0] || '',
      fileIndex: 0,
      totalFiles: initialTotal,
      updatedAt: Date.now()
    });

    try {
      // Yield to event loop
      await new Promise(res => setTimeout(res, 100));
      await fetchAndCacheCRDiff(targetCR, this.sshConfig, Infinity, false, targetVob, (prog) => {
        if (prog.completed) {
          this.activeTasks.delete(normCrid);
          this.activeTasks.delete(crid);
        } else {
          this.activeTasks.set(normCrid, {
            crid: normCrid,
            currentFile: prog.fileName,
            filePath: prog.filePath,
            fileIndex: prog.fileIndex,
            totalFiles: prog.totalFiles,
            updatedAt: Date.now()
          });
        }
      }, targetFilePath);
      this.processedCount++;
      this.lastProcessedAt = new Date().toISOString();
      this.lastError = null;
      this.completedCrids.add(normCrid);
      this.completedCrids.add(crid);
      this.failedAttempts.delete(normCrid);
      this.failedAttempts.delete(crid);
    } catch (err) {
      this.lastError = `CR #${normCrid}: ${err.message}`;
      console.warn(`[BackgroundDiffIndexer] Error caching #${normCrid}:`, err.message);
      const prevCount = this.failedAttempts.get(normCrid)?.count || this.failedAttempts.get(crid)?.count || 0;
      this.failedAttempts.set(normCrid, { count: prevCount + 1, lastFailedAt: Date.now() });
    } finally {
      this.activeTasks.delete(normCrid);
      this.activeTasks.delete(crid);
      this.activeCrids.delete(normCrid);
      this.activeCrids.delete(crid);
      if (isLarge) {
        this.activeLargeCrids.delete(normCrid);
        this.activeLargeCrids.delete(crid);
      }
      this.activeWorkers = Math.max(0, this.activeWorkers - 1);
      // Essential breathing cooldown (800ms) between CRs so Electron UI and OS stay fluid
      await new Promise(res => setTimeout(res, 800));
    }
  }

  async _runLoop() {
    while (this.isRunning) {
      // If auto-sweep is disabled AND there are no priority items left, pause and sleep
      if (!this.enabled && this.priorityQueue.length === 0) {
        this.status = 'paused';
        await this._sleep(1000);
        continue;
      }

      // How many workers may run right now given recent request traffic —
      // on a single-user install this is 0 whenever anything at all was
      // just requested (same as the old isUserActive() gate below), but on
      // a shared server where requests arrive back-to-back from several
      // people, it scales down instead of to zero so indexing still makes
      // progress rather than starving for as long as the server has ANY
      // traffic (see indexerConcurrencyBudget's own comment in ssh-pool.js).
      const effectiveConcurrency = Math.min(this.concurrency, sshPool.indexerConcurrencyBudget(this.concurrency));
      if (effectiveConcurrency === 0) {
        await this._sleep(1000);
        continue;
      }

      const servers = Array.isArray(this.sshConfig)
        ? this.sshConfig
        : (this.sshConfig?.servers || (this.sshConfig?.host ? [this.sshConfig] : []));
      const hasValidServer = servers.some(s => s && s.host && s.enabled !== false);
      if (!hasValidServer) {
        this.status = 'waiting_ssh';
        await this._sleep(2500);
        continue;
      }

      const allCrs = typeof this.allCrsProvider === 'function' ? this.allCrsProvider() : [];
      if (!allCrs || allCrs.length === 0) {
        this.status = 'idle';
        await this._sleep(3000);
        continue;
      }

      // Dispatch parallel workers up to the (possibly traffic-reduced) concurrency limit
      while (this.isRunning && this.enabled && this.activeWorkers < effectiveConcurrency) {
        const targetCR = this._pickNextCR(allCrs);
        if (!targetCR) {
          break; // No eligible CRs to dispatch at this moment
        }
        // Launch worker in background (unawaited) so other workers can start concurrently
        this._processCRWorker(targetCR);
        // Throttle dispatch bursts (500ms) so the Node event loop and Electron UI stay ultra responsive
        await new Promise(res => setTimeout(res, 500));
      }

      if (this.activeWorkers === 0) {
        const anyRemaining = allCrs.some(cr => {
          if (!cr.files || cr.files.length === 0) return false;
          if (this.completedCrids.has(cr.crid)) return false;
          const failure = this.failedAttempts.get(cr.crid);
          if (failure && failure.count >= 3) return false;
          const safeId = String(cr.crid).trim().replace(/[^a-zA-Z0-9_\-]/g, '');
          const meta = cacheIndex.get(safeId);
          if (!meta) return true;
          if (meta.isComplete) return false;
          if (typeof meta.fileCount === 'number' && meta.fileCount <= 10 && cr.files.length > 15) return true;
          return false;
        });

        if (!anyRemaining && this.priorityQueue.length === 0) {
          this.status = 'completed';
          // All CRs 100% cached: sleep 30 seconds (wakes immediately on priorityQueue/queueUpdates/resume)
          await this._sleep(30000);
          continue;
        } else {
          this.status = 'idle';
          // Idle with no eligible targets: sleep 3 seconds
          await this._sleep(3000);
          continue;
        }
      } else {
        this.status = 'running';
        await this._sleep(1000);
      }
    }
  }
}

export const backgroundDiffIndexer = new BackgroundDiffIndexer();
