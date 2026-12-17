import express from 'express';
import cors from 'cors';
import compression from 'compression';
import fs from 'fs';
import readline from 'readline';
import path from 'path';
import os from 'os';
import axios from 'axios';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';
import { syncMantisData, getLocalDatabase, reloadDatabase, importDatabase, fetchCRPageDetails, isNonCrRecord, DB_FILE, META_FILE, DATA_DIR } from './sync.js';
import { processAiQuery, analyzeSingleCRDiff, compareMultipleCRDiffs, generateCRKnowledge, saveCRKnowledge, batchGenerateKnowledge } from './ai.js';
import { testSSHConnection, fetchFileDiffSSH, fetchFileVersionHistorySSH, fetchFileVersionsSSH, getVobServerAffinityByName } from './ssh.js';
import { getClaudeModels, getAntigravityModels, getCodexModels, getOmniRouteModels, getAIProvidersStatus, checkOmniRouteStatus, findCommandPath } from './cli-models.js';
import { getCRDiffCache, getCRDiffCacheAsync, saveCRDiffCache, deleteCRDiffCache, fetchAndCacheCRDiff, getDiffCacheStats, initCacheIndex, batchIndexDiffs, backgroundDiffIndexer, getVobList, getVobHistory, getViewList, getViewVobList, compareVobs, compareVobsFull, mapFileVersionsToCRs, pruneToCurrentGeneration, isBinaryFile, prewarmDiffCacheWorkers, auditAndCollectVob, loadForcedTextFiles, addForcedTextFile, removeForcedTextFile, isForcedTextFile } from './diff-cache.js';
import { sshPool, sshServerHealth } from './ssh-pool.js';
import { searchCRs } from './search.js';
import { buildVobTree } from './vob-tree.js';
import { saveIssueBoardToken, hasIssueBoardToken, listIssues, createIssue, listComments } from './github-issues.js';

// See the matching comment in server/paths.js for why these aren't named
// __filename/__dirname (the dev/web Babel build targets Node 10 and
// transpiles import.meta.url to a CommonJS equivalent — naming the result
// identically to CommonJS's own __filename/__dirname globals broke that).
const _moduleFilename = fileURLToPath(import.meta.url);
const _moduleDirname = path.dirname(_moduleFilename);
const ROOT_DIR = path.resolve(_moduleDirname, '..');
let DIST_DIR = path.join(ROOT_DIR, 'dist');
if (process.resourcesPath && !fs.existsSync(DIST_DIR)) {
  const unpackedDist = path.join(process.resourcesPath, 'app.asar.unpacked', 'dist');
  const asarDist = path.join(process.resourcesPath, 'app.asar', 'dist');
  if (fs.existsSync(unpackedDist)) {
    DIST_DIR = unpackedDist;
  } else if (fs.existsSync(asarDist)) {
    DIST_DIR = asarDist;
  }
}
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CLI_SETTINGS_DIR = path.join(os.homedir(), '.mantis_cr_hub');
const CLI_SETTINGS_FILE = path.join(CLI_SETTINGS_DIR, 'settings.json');

// In the packaged Electron app there is no visible console — console.error/warn
// normally vanish into nowhere, making server-side failures (like an AI provider
// call failing) impossible for a user to report beyond "it didn't work". Mirror
// them into a plain log file next to the persistent data dir so `server.log` can
// just be asked for and attached, the same way electron/main.cjs already does for
// its own startup errors via logErrorToFile() / app.log.
try {
  const serverLogFile = path.join(DATA_DIR, 'server.log');
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  const MAX_LOG_SIZE = 5 * 1024 * 1024; // 5MB cap
  const appendLog = (level, args) => {
    try {
      const line = args.map(a => {
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === 'object') { try { return JSON.stringify(a); } catch { return String(a); } }
        return String(a);
      }).join(' ');

      // Rotate log if size exceeds 5MB
      try {
        if (fs.existsSync(serverLogFile) && fs.statSync(serverLogFile).size > MAX_LOG_SIZE) {
          const oldLog = path.join(DATA_DIR, 'server.log.old');
          try { if (fs.existsSync(oldLog)) fs.unlinkSync(oldLog); } catch {}
          fs.renameSync(serverLogFile, oldLog);
        }
      } catch {}

      fs.appendFileSync(serverLogFile, `[${new Date().toISOString()}] [${level}] ${line}\n`);
    } catch {}
  };
  console.error = (...args) => { origError(...args); appendLog('ERROR', args); };
  console.warn = (...args) => { origWarn(...args); appendLog('WARN', args); };

  process.on('uncaughtException', (err) => {
    console.error('[Server Uncaught Exception]', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[Server Unhandled Rejection]', reason);
  });
} catch {}

const app = express();
const PORT = process.env.PORT || 3001;

app.use(compression());
app.use(cors());
app.use(express.json({ limit: '100mb' }));

// Prioritize UI requests: flag user activity on any user API call (excluding background worker-status polling)
app.use((req, res, next) => {
  if (!req.path.includes('/worker-status')) {
    sshPool.notifyUserActive();
  }
  next();
});

// 1. Status endpoint
app.get('/api/status', (req, res) => {
  const { meta, crs } = getLocalDatabase();
  res.json({
    ok: true,
    meta,
    totalCount: crs.length,
    dataDir: DATA_DIR,
    dbFilePath: DB_FILE
  });
});

// 1.1 Open persistent data directory in Finder / File Explorer
app.post('/api/open-data-dir', (req, res) => {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const cmd = process.platform === 'darwin' 
      ? `open "${DATA_DIR}"` 
      : (process.platform === 'win32' ? `explorer "${DATA_DIR}"` : `xdg-open "${DATA_DIR}"`);
    exec(cmd);
    res.json({ ok: true, dataDir: DATA_DIR });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Helper to discover and read settings from all known persistent disk locations
function loadDiskSettings() {
  const candidates = [
    SETTINGS_FILE,
    CLI_SETTINGS_FILE,
    path.join(ROOT_DIR, 'data', 'settings.json')
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          if (parsed.ai && (parsed.ai.omnirouteApiKey === 'CHANGEME' || parsed.ai.omnirouteApiKey === 'sk-omniroute')) {
            parsed.ai.omnirouteApiKey = '';
          }
          return { settings: parsed, source: file };
        }
      } catch (e) {}
    }
  }
  return null;
}

// Auto-seed persistent settings on server startup so server info is never lost
function ensurePersistentSettings() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(SETTINGS_FILE)) {
      const found = loadDiskSettings();
      if (found && found.source !== SETTINGS_FILE) {
        console.log(`[Settings] Restoring saved server settings: ${found.source} -> ${SETTINGS_FILE}`);
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(found.settings, null, 2), 'utf8');
      }
    }
  } catch (e) {
    console.warn('[Settings] ensurePersistentSettings error:', e.message);
  }
}

ensurePersistentSettings();

// 1.5 Get Settings from local disk
app.get('/api/settings', (req, res) => {
  try {
    const found = loadDiskSettings();
    if (found) {
      // Ensure DATA_DIR copy stays in sync
      if (!fs.existsSync(SETTINGS_FILE)) {
        try {
          fs.writeFileSync(SETTINGS_FILE, JSON.stringify(found.settings, null, 2), 'utf8');
        } catch (e) {}
      }
      return res.json({ ok: true, settings: found.settings });
    }
    res.json({ ok: true, settings: null });
  } catch (err) {
    console.error('[Get Settings Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 1.6 Save Settings to local disk (multi-location persistent backup)
app.post('/api/settings', (req, res) => {
  try {
    const newSettings = req.body;
    if (!newSettings || typeof newSettings !== 'object') {
      return res.status(400).json({ ok: false, error: 'Invalid settings object' });
    }

    // Load existing settings on disk to avoid accidental credential or server erasure
    const existing = loadDiskSettings()?.settings || {};

    // Deep merge ssh and ai configurations
    const mergedSettings = {
      ...existing,
      ...newSettings,
      ssh: {
        ...(existing.ssh || {}),
        ...(newSettings.ssh || {})
      },
      ai: {
        ...(existing.ai || {}),
        ...(newSettings.ai || {})
      }
    };

    if (mergedSettings.ai && (mergedSettings.ai.omnirouteApiKey === 'CHANGEME' || mergedSettings.ai.omnirouteApiKey === 'sk-omniroute')) {
      mergedSettings.ai.omnirouteApiKey = '';
    }

    // If newSettings has valid sshServers, update them; otherwise preserve existing sshServers
    if (Array.isArray(newSettings.sshServers) && newSettings.sshServers.length > 0) {
      mergedSettings.sshServers = newSettings.sshServers;
    } else if (Array.isArray(existing.sshServers) && existing.sshServers.length > 0) {
      mergedSettings.sshServers = existing.sshServers;
    }

    // Never erase saved SSH passwords if incoming payload omits or sends empty password
    if (!newSettings.ssh?.password && existing.ssh?.password) {
      mergedSettings.ssh.password = existing.ssh.password;
    }
    if (mergedSettings.sshServers && Array.isArray(mergedSettings.sshServers)) {
      mergedSettings.sshServers = mergedSettings.sshServers.map(srv => {
        const prev = existing.sshServers?.find(e => e.id === srv.id || (e.host === srv.host && e.username === srv.username));
        if (!srv.password && prev?.password) {
          return { ...srv, password: prev.password };
        }
        return srv;
      });
    }

    // 1) Save to persistent user Application Support / AppData directory
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(mergedSettings, null, 2), 'utf8');

    // 2) Save to ~/.mantis_cr_hub/settings.json (User home directory permanent backup)
    try {
      if (!fs.existsSync(CLI_SETTINGS_DIR)) {
        fs.mkdirSync(CLI_SETTINGS_DIR, { recursive: true });
      }
      fs.writeFileSync(CLI_SETTINGS_FILE, JSON.stringify(mergedSettings, null, 2), 'utf8');
    } catch (cliErr) {
      console.warn('[CLI Settings Sync Warning]', cliErr.message);
    }

    // 3) Save to project data/settings.json if writable
    try {
      const projSettingsDir = path.join(ROOT_DIR, 'data');
      if (fs.existsSync(projSettingsDir)) {
        fs.writeFileSync(path.join(projSettingsDir, 'settings.json'), JSON.stringify(mergedSettings, null, 2), 'utf8');
      }
    } catch (projErr) {}

    console.log(`[Settings] Successfully persisted server settings to: ${SETTINGS_FILE}`);
    const activeServers = mergedSettings.sshServers || mergedSettings.ssh?.servers || (mergedSettings.ssh ? [mergedSettings.ssh] : []);
    if (activeServers.length > 0) {
      backgroundDiffIndexer.updateSSHConfig(activeServers);
    } else if (mergedSettings.ssh) {
      backgroundDiffIndexer.updateSSHConfig(mergedSettings.ssh);
    }
    // Re-check health right away on save instead of waiting up to 30s for
    // the next scheduled tick — a server just added/edited/re-enabled
    // should reflect its real status promptly rather than show stale
    // "unknown"/old state until the next poll.
    sshServerHealth.checkAll(activeServers.length > 0 ? activeServers : (mergedSettings.ssh ? [mergedSettings.ssh] : [])).catch(() => {});
    if (mergedSettings.diffConcurrency) {
      backgroundDiffIndexer.setConcurrency(mergedSettings.diffConcurrency);
    }
    res.json({ ok: true, message: 'Settings saved and persisted successfully', settings: mergedSettings });
  } catch (err) {
    console.error('[Save Settings Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Issue board: a user-facing proxy to GitHub Issues on the project's own
// repo — "문제점 등록/반영여부 확인" without anyone needing to leave the app
// or understand git/GitHub. All content (title/body/comments/status) is
// read live from GitHub on each open; nothing about an issue is cached or
// duplicated locally. The one thing stored server-side is the PAT itself,
// kept OUT of settings.json (which the client can read back via GET
// /api/settings) — deliberately a separate file with no read endpoint, so
// the token is never sent back to any client.
app.get('/api/issue-board/config', (req, res) => {
  res.json({ ok: true, configured: hasIssueBoardToken() });
});

app.post('/api/issue-board/config', (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token || !String(token).trim()) {
      return res.status(400).json({ ok: false, error: '토큰을 입력해주세요.' });
    }
    saveIssueBoardToken(String(token).trim());
    res.json({ ok: true });
  } catch (err) {
    console.error('[Issue Board Config Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/issue-board/issues', async (req, res) => {
  try {
    const issues = await listIssues();
    res.json({ ok: true, issues });
  } catch (err) {
    console.error('[Issue Board List Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/issue-board/issues', async (req, res) => {
  try {
    const { title, body } = req.body || {};
    const issue = await createIssue(title, body);
    res.json({ ok: true, issue });
  } catch (err) {
    console.error('[Issue Board Create Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/issue-board/issues/:number/comments', async (req, res) => {
  try {
    const comments = await listComments(req.params.number);
    res.json({ ok: true, comments });
  } catch (err) {
    console.error('[Issue Board Comments Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Presence: this server is shared over the LAN (multiple people point their
// browser/app at the same host:port), so "현재 접속자 수" means distinct
// open browser tabs/windows across everyone hitting this server right now —
// counted by last-heartbeat-seen rather than by open socket, since each
// client is a plain HTTP polling app with no persistent connection to count.
// Tracked in memory only (a restart naturally resets it to 0, which is
// correct — every real client will re-heartbeat within PRESENCE_STALE_MS
// anyway) rather than on disk: this is ephemeral "who's here right now"
// state, not anything that needs to survive a restart.
const presenceSessions = new Map(); // sessionId -> lastSeenAtMs
const PRESENCE_STALE_MS = 30000; // a tab counts as "still here" for 30s after its last heartbeat
const PRESENCE_HEARTBEAT_INTERVAL_MS = 15000; // client sends one this often — see src/hooks/usePresence.ts

app.post('/api/presence/heartbeat', (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId || typeof sessionId !== 'string') {
    return res.status(400).json({ ok: false, error: 'sessionId가 필요합니다.' });
  }
  presenceSessions.set(sessionId, Date.now());
  res.json({ ok: true });
});

app.get('/api/presence/count', (req, res) => {
  const now = Date.now();
  let count = 0;
  for (const [sessionId, lastSeenAt] of presenceSessions.entries()) {
    if (now - lastSeenAt > PRESENCE_STALE_MS) {
      presenceSessions.delete(sessionId); // opportunistic cleanup while we're already iterating
    } else {
      count++;
    }
  }
  res.json({ ok: true, count });
});

// Combined "서버 상태" snapshot: presence count plus enough about current
// load (SSH pool usage, active background indexing, in-flight VOB
// compares) that a user on a shared/busy server can tell FOR THEMSELVES
// whether things feel slow because the server is genuinely under load
// right now, rather than wondering silently. Deliberately one endpoint
// (not presence + worker-status + a pool-status route called separately)
// so the header's polling stays to a single request.
app.get('/api/presence/status', (req, res) => {
  const now = Date.now();
  let onlineCount = 0;
  for (const [sessionId, lastSeenAt] of presenceSessions.entries()) {
    if (now - lastSeenAt > PRESENCE_STALE_MS) {
      presenceSessions.delete(sessionId);
    } else {
      onlineCount++;
    }
  }

  const pool = sshPool.getPoolStatus();
  const indexer = backgroundDiffIndexer.getStatus();

  // Jobs still actively running (not yet finished) — these are what a
  // "someone else is doing a big VOB compare right now" list would show;
  // a finished job sitting in its grace window doesn't count as current load.
  const activeVobCompareJobs = [];
  for (const [requestId, job] of vobCompareJobs.entries()) {
    if (!job.finished) activeVobCompareJobs.push({ requestId, kind: 'quick', done: job.done, total: job.total });
  }
  for (const [requestId, job] of vobCompareFullJobs.entries()) {
    if (!job.finished) activeVobCompareJobs.push({ requestId, kind: 'full', phase: job.phase, done: job.done, total: job.total });
  }

  // A simple 3-level read of "how busy is this right now" for the UI to
  // color a badge with, rather than making every caller re-derive it from
  // the raw numbers above. Pool usage and queued requests are the most
  // direct signal of contention (an actual request is waiting on a
  // connection slot); recent request volume and a throttled-down indexer
  // are secondary signs of a busy shared server.
  const poolUsageRatio = pool.totalCapacity > 0 ? pool.totalInUse / pool.totalCapacity : 0;
  let level = 'idle';
  if (pool.totalQueued > 0 || poolUsageRatio >= 0.9) {
    level = 'busy';
  } else if (poolUsageRatio >= 0.5 || pool.recentRequestCount >= 5 || activeVobCompareJobs.length > 0) {
    level = 'moderate';
  }

  res.json({
    ok: true,
    onlineCount,
    level,
    pool,
    indexer: {
      status: indexer.status,
      concurrency: indexer.concurrency,
      activeWorkers: indexer.activeWorkers,
      percentage: indexer.percentage
    },
    activeVobCompareJobs,
    serverHealth: sshServerHealth.getAllStatuses()
  });
});

// 2. Get All CRs
app.get('/api/crs', (req, res) => {
  const { meta, crs } = getLocalDatabase();
  res.json({
    ok: true,
    meta,
    count: crs.length,
    crs
  });
});

// 2b. Search CRs by text/keyword (PePe Terminal AI Chat MCP 연동용) — crid 숫자면 zero-pad
// 매칭 우선, 그 외엔 요약/파일/체크인로그 키워드 AND 매칭. 목록 카드용 필드 서브셋만 반환.
app.get('/api/search', (req, res) => {
  try {
    const q = String(req.query.q || '');
    const limit = req.query.limit;
    if (!q.trim()) {
      return res.status(400).json({ ok: false, error: 'q is required' });
    }
    const { crs } = getLocalDatabase();
    const results = searchCRs(crs, q, limit);
    res.json({ ok: true, count: results.length, results });
  } catch (err) {
    console.error('[Search CRs Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 3. Trigger Mantis Sync (Incremental Upsert)
app.post('/api/sync', async (req, res) => {
  try {
    const { mantisUrl = 'http://192.168.16.200' } = req.body || {};
    const result = await syncMantisData(mantisUrl);
    // Queue ONLY newly added or updated CRs for priority diff indexing
    const changed = result.changedCrs || [];
    if (changed.length > 0) {
      console.log(`[Sync] Queueing ${changed.length} newly added/updated CRs for background diff indexing`);
      backgroundDiffIndexer.queueUpdates(changed.slice(0, 100));
    }
    res.json({
      ok: true,
      message: 'Sync & Update completed successfully',
      meta: result.meta,
      count: result.crs.length
    });
  } catch (err) {
    console.error('[API Sync Error]', err.message);
    res.status(400).json({
      ok: false,
      error: err.message,
      details: 'Mantis 서버에 연결할 수 없습니다. 사내망(VPN 또는 회사 Wi-Fi) 연결 상태를 확인해주세요.'
    });
  }
});

// 4. Download / Export Portable Database File
// 4. Download / Export Database & Diff Cache Bundle (.zip) or Portable JSON
app.get('/api/database/export', (req, res) => {
  const format = req.query.format;
  // If explicitly requested single JSON format
  if (format === 'json') {
    if (fs.existsSync(DB_FILE)) {
      const filename = `cr_database_${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/json');
      return res.sendFile(DB_FILE);
    }
    return res.status(404).json({ ok: false, error: '데이터베이스 파일이 존재하지 않습니다.' });
  }

  // Default: Export Full DB & Diff Cache Bundle as single .zip package
  try {
    const timestamp = new Date().toISOString().slice(0, 10);
    const filename = `mantis_db_diff_bundle_${timestamp}.zip`;
    const tmpZip = path.join(os.tmpdir(), `bundle_${Date.now()}.zip`);

    console.log(`[Export Bundle] Packaging DB & Diff Cache from ${DATA_DIR} into ${filename}...`);

    // Target files to package: cr_database.json, cr_meta.json, diff_cache/
    const cmd = process.platform === 'win32'
      ? `powershell -Command "Compress-Archive -Path '${path.join(DATA_DIR, 'cr_database.json')}','${path.join(DATA_DIR, 'cr_meta.json')}','${path.join(DATA_DIR, 'diff_cache')}' -DestinationPath '${tmpZip}' -CompressionLevel Fastest -Force"`
      : `cd "${DATA_DIR}" && zip -r -1 "${tmpZip}" cr_database.json cr_meta.json diff_cache/ > /dev/null`;

    exec(cmd, { maxBuffer: 1024 * 1024 * 50 }, (err) => {
      if (err || !fs.existsSync(tmpZip)) {
        console.error('[Export Bundle Error]', err);
        return res.status(500).json({ ok: false, error: `압축 생성 실패: ${err?.message || '알 수 없는 오류'}` });
      }

      const stat = fs.statSync(tmpZip);
      console.log(`[Export Bundle] Bundle created (${(stat.size / (1024 * 1024)).toFixed(2)} MB). Sending file...`);

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/zip');
      res.sendFile(tmpZip, (sendErr) => {
        try {
          if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
        } catch {}
      });
    });
  } catch (err) {
    console.error('[Export Bundle Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 5. Import Database File (JSON)
app.post('/api/database/import', (req, res) => {
  try {
    const { crs } = req.body;
    if (!crs || !Array.isArray(crs)) {
      return res.status(400).json({ ok: false, error: '유효한 CR 목록 데이터가 필요합니다.' });
    }
    const result = importDatabase(crs);
    initCacheIndex(true);
    res.json({
      ok: true,
      message: '데이터베이스 가져오기 및 병합이 완료되었습니다.',
      meta: result.meta,
      totalCount: result.totalCount
    });
  } catch (err) {
    console.error('[DB Import Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 5.1 Import Full Bundle (.zip) or Raw Binary File Stream
app.post('/api/database/import-bundle', (req, res) => {
  const tmpUpload = path.join(os.tmpdir(), `upload_${Date.now()}.tmp`);
  const writeStream = fs.createWriteStream(tmpUpload);

  req.pipe(writeStream);

  writeStream.on('finish', () => {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }

      // Check file magic number (zip starts with PK: 0x50, 0x4B)
      const headerBuf = Buffer.alloc(4);
      const fd = fs.openSync(tmpUpload, 'r');
      fs.readSync(fd, headerBuf, 0, 4, 0);
      fs.closeSync(fd);

      const isZip = headerBuf[0] === 0x50 && headerBuf[1] === 0x4B;

      if (isZip) {
        console.log(`[Import Bundle] Unzipping dataset bundle into ${DATA_DIR}...`);
        const unzipCmd = process.platform === 'win32'
          ? `powershell -Command "Expand-Archive -Path '${tmpUpload}' -DestinationPath '${DATA_DIR}' -Force"`
          : `unzip -o -q "${tmpUpload}" -d "${DATA_DIR}"`;

        exec(unzipCmd, { maxBuffer: 1024 * 1024 * 50 }, (unzipErr) => {
          try { if (fs.existsSync(tmpUpload)) fs.unlinkSync(tmpUpload); } catch {}

          if (unzipErr) {
            console.error('[Import Unzip Error]', unzipErr);
            return res.status(500).json({ ok: false, error: `압축 해제 실패: ${unzipErr.message}` });
          }

          // Reload DB and Cache Index
          const reloaded = reloadDatabase();
          initCacheIndex(true);
          backgroundDiffIndexer.allCrsProvider = () => getLocalDatabase().crs;

          const stats = getDiffCacheStats();
          console.log(`[Import Bundle] Success! Total CRs: ${reloaded.crs.length}, Cached diffs: ${stats.crCount}`);

          res.json({
            ok: true,
            isBundle: true,
            message: 'DB 및 Diff 캐시 번들이 성공적으로 복원되었습니다!',
            totalCount: reloaded.crs.length,
            cachedDiffs: stats.crCount,
            totalSize: stats.totalSizeFormatted
          });
        });
      } else {
        // Fallback: Parse as JSON
        const content = fs.readFileSync(tmpUpload, 'utf8');
        try { if (fs.existsSync(tmpUpload)) fs.unlinkSync(tmpUpload); } catch {}
        const parsed = JSON.parse(content);
        const crs = Array.isArray(parsed) ? parsed : parsed.crs;
        if (!Array.isArray(crs)) {
          return res.status(400).json({ ok: false, error: '유효한 JSON 또는 ZIP 번들 형식이 아닙니다.' });
        }
        const result = importDatabase(crs);
        initCacheIndex(true);
        res.json({
          ok: true,
          isBundle: false,
          message: '데이터베이스 가져오기 및 병합이 완료되었습니다.',
          meta: result.meta,
          totalCount: result.totalCount
        });
      }
    } catch (err) {
      try { if (fs.existsSync(tmpUpload)) fs.unlinkSync(tmpUpload); } catch {}
      console.error('[Import Error]', err);
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  writeStream.on('error', (err) => {
    try { if (fs.existsSync(tmpUpload)) fs.unlinkSync(tmpUpload); } catch {}
    res.status(500).json({ ok: false, error: `업로드 스트림 오류: ${err.message}` });
  });
});

// 6. Get Single CR Detail
app.get('/api/cr/:id', async (req, res) => {
  const { crs } = getLocalDatabase();
  const idStr = String(req.params.id).padStart(7, '0');
  const numericId = parseInt(req.params.id, 10);

  const found = crs.find(c => c.crid === idStr || c.id === numericId);
  if (!found) {
    return res.status(404).json({ ok: false, error: 'CR not found' });
  }

  // If details not fetched yet, attachments not populated, refresh requested, or
  // no check-in files yet (a later check-in may have been added), fetch on-demand from Mantis.
  // Non-CR records (VOB 생성 / Package 제작 / 장애내역) never carry a Check-in Log,
  // so an empty filePaths list is their normal state — re-scraping them on every view is pointless.
  const expectsCheckinFiles = !isNonCrRecord(found);
  if (!found.detailsFetched || !Array.isArray(found.details?.attachments) || req.query.refresh === 'true' || (expectsCheckinFiles && !found.filePaths?.length)) {
    try {
      const { meta } = getLocalDatabase();
      const targetMantisUrl = req.query.mantisUrl || req.headers['x-mantis-url'] || meta?.mantisUrl || 'http://192.168.16.200';
      const details = await fetchCRPageDetails(found.id, targetMantisUrl);
      if (details) {
        found.details = details;
        found.detailsFetched = true;
      }
    } catch (e) {
      console.warn(`[Details Fetch Error for CR ${found.id}]`, e.message);
    }
  }

  // Find similar CRs
  const similar = crs.filter(c => {
    if (c.crid === found.crid) return false;
    let score = 0;
    if (found.module && c.module === found.module) score += 3;
    if (found.customer && c.customer === found.customer) score += 1;
    if (found.vob && c.vob === found.vob) score += 2;
    if (found.files && c.files && found.files.length > 0) {
      const common = found.files.filter(f => c.files.includes(f));
      score += common.length * 4;
    }
    return score >= 3;
  }).slice(0, 8);

  res.json({
    ok: true,
    cr: found,
    similar
  });
});

// 6-1. View / Preview Attachment (Inline stream, no local saving)
app.get('/api/attachment/view/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    let targetMantisUrl = req.query.mantisUrl || req.headers['x-mantis-url'];
    if (!targetMantisUrl) {
      const { meta } = getLocalDatabase();
      targetMantisUrl = meta?.mantisUrl || 'http://192.168.16.200';
    }

    const downloadUrl = `${targetMantisUrl.replace(/\/$/, '')}/file_download.php?file_id=${fileId}&type=bug`;
    const resp = await axios.get(downloadUrl, {
      responseType: 'stream',
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      }
    });

    if (resp.headers['content-type']) {
      res.setHeader('Content-Type', resp.headers['content-type']);
    }
    if (resp.headers['content-length']) {
      res.setHeader('Content-Length', resp.headers['content-length']);
    }
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    resp.data.pipe(res);
  } catch (err) {
    console.error('[Attachment View Error]', err.message);
    res.status(500).json({ ok: false, error: '첨부파일을 불러오지 못했습니다: ' + err.message });
  }
});

// 6-2. Download Attachment (Stream as download, no local saving)
app.get('/api/attachment/download/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    const filename = req.query.filename || `attachment_${fileId}`;
    let targetMantisUrl = req.query.mantisUrl || req.headers['x-mantis-url'];
    if (!targetMantisUrl) {
      const { meta } = getLocalDatabase();
      targetMantisUrl = meta?.mantisUrl || 'http://192.168.16.200';
    }

    const downloadUrl = `${targetMantisUrl.replace(/\/$/, '')}/file_download.php?file_id=${fileId}&type=bug`;
    const resp = await axios.get(downloadUrl, {
      responseType: 'stream',
      timeout: 30000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      }
    });

    if (resp.headers['content-type']) {
      res.setHeader('Content-Type', resp.headers['content-type']);
    }
    if (resp.headers['content-length']) {
      res.setHeader('Content-Length', resp.headers['content-length']);
    }

    const encodedFilename = encodeURIComponent(filename);
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`);

    resp.data.pipe(res);
  } catch (err) {
    console.error('[Attachment Download Error]', err.message);
    res.status(500).json({ ok: false, error: '첨부파일 다운로드에 실패했습니다: ' + err.message });
  }
});

// Delete Single CR from local database and diff cache
app.delete('/api/cr/:id', (req, res) => {
  const { crs } = getLocalDatabase();
  const idStr = String(req.params.id).trim().padStart(7, '0');
  const numericId = parseInt(req.params.id, 10);

  const idx = crs.findIndex(c => c.crid === idStr || c.id === numericId);
  if (idx === -1) {
    return res.status(404).json({ ok: false, error: `CR #${req.params.id}를 찾을 수 없습니다.` });
  }

  const targetCR = crs[idx];
  crs.splice(idx, 1);
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(crs), 'utf-8');
    deleteCRDiffCache(targetCR.crid);
    backgroundDiffIndexer.removeCR(targetCR.crid);
    console.log(`[Manual Delete] Successfully deleted CR #${targetCR.crid} from local DB and diff cache.`);
    res.json({ ok: true, message: `CR #${targetCR.crid}가 정상적으로 삭제되었습니다.` });
  } catch (err) {
    console.error(`[Manual Delete Error for #${req.params.id}]`, err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 7. Aggregated Statistics
app.get('/api/stats', (req, res) => {
  const { crs } = getLocalDatabase();
  
  const byProject = {};
  const byStatus = {};
  const byCustomer = {};
  const byMonth = {};
  const fileCounts = {};
  const byReporter = {};

  crs.forEach(cr => {
    const p = cr.project || '기타';
    byProject[p] = (byProject[p] || 0) + 1;

    const s = cr.status || 'unknown';
    byStatus[s] = (byStatus[s] || 0) + 1;

    const c = cr.customer || '공통/미지정';
    byCustomer[c] = (byCustomer[c] || 0) + 1;

    if (cr.reporter) {
      byReporter[cr.reporter] = (byReporter[cr.reporter] || 0) + 1;
    }

    if (cr.dateSubmitted && cr.dateSubmitted.length >= 7) {
      const ym = cr.dateSubmitted.substring(0, 7);
      byMonth[ym] = (byMonth[ym] || 0) + 1;
    }

    (cr.files || []).forEach(file => {
      fileCounts[file] = (fileCounts[file] || 0) + 1;
    });
  });

  const topFiles = Object.entries(fileCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([file, count]) => ({ file, count }));

  const topReporters = Object.entries(byReporter)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, count]) => ({ name, count }));

  res.json({
    ok: true,
    total: crs.length,
    byProject,
    byStatus,
    byCustomer,
    byMonth,
    topFiles,
    topReporters
  });
});

// 8. AI Natural Language Query
app.post('/api/ai/query', async (req, res) => {
  try {
    const { query, crs = [], config = {} } = req.body;
    const { crs: allCachedCrs } = getLocalDatabase();
    // Default to searching across all 7,734 records in database
    const contextCrs = (crs && crs.length >= 100) ? crs : allCachedCrs;

    const result = await processAiQuery({
      query: query || '',
      contextCrs,
      config
    });

    res.json({ ok: true, result });
  } catch (err) {
    console.error('[AI Query Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8.4 AI Providers Availability & Health Checker
app.get('/api/ai/providers-status', async (req, res) => {
  try {
    const disk = loadDiskSettings()?.settings || {};
    const { forceRefresh, ...queryRest } = req.query || {};
    const aiConfig = { ...(disk.ai || {}), ...queryRest };
    const status = await getAIProvidersStatus(aiConfig, { forceRefresh: forceRefresh === 'true' });
    res.json({ ok: true, status });
  } catch (err) {
    console.error('[AI Providers Status Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8.5 AI Models Fetcher
app.get('/api/ai/models', async (req, res) => {
  const provider = req.query.provider;
  try {
    let models = [];

    if (provider === 'openai') {
      models = await getCodexModels();
    } else if (provider === 'gemini') {
      models = await getAntigravityModels();
    } else if (provider === 'claude') {
      models = await getClaudeModels();
    } else if (provider === 'omniroute') {
      models = await getOmniRouteModels(req.query.baseUrl, req.query.apiKey);
    }

    if (res.writableEnded || req.destroyed) return;
    res.json({ ok: true, models });
  } catch (err) {
    if (res.writableEnded || req.destroyed) return;
    console.error(`[AI Models Error - ${provider}]`, err.message);
    res.status(500).json({ ok: false, error: err.message, models: [] });
  }
});

// 8.6 OmniRoute Daemon Launcher
app.post('/api/ai/omniroute/start', async (req, res) => {
  try {
    const omnirouteBin = await findCommandPath('omniroute');
    if (!omnirouteBin) {
      return res.status(400).json({ ok: false, error: 'omniroute CLI 명령어가 시스템 PATH에 설치되어 있지 않습니다. 터미널에서 npm install -g omniroute 등을 확인해 주세요.' });
    }

    const disk = loadDiskSettings()?.settings || {};
    const aiConfig = disk.ai || {};
    let status = await checkOmniRouteStatus(aiConfig.omnirouteUrl, aiConfig.omnirouteApiKey);

    if (status.alive && status.ready) {
      return res.json({ ok: true, message: 'OmniRoute 서비스가 이미 정상 작동 중입니다.', status });
    }

    // Launch daemon in background
    console.log(`[OmniRoute Start] Spawning daemon via: ${omnirouteBin} serve --daemon --no-open`);
    exec(`"${omnirouteBin}" serve --daemon --no-open`, {
      env: { ...process.env, PATH: process.env.PATH }
    }, (err, stdout, stderr) => {
      if (err) {
        console.warn('[OmniRoute Start Daemon Warn]', err.message);
      }
      if (stdout) console.log('[OmniRoute Daemon stdout]', stdout.trim());
      if (stderr) console.warn('[OmniRoute Daemon stderr]', stderr.trim());
    });

    // Poll for up to 6 seconds for daemon to initialize
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 500));
      status = await checkOmniRouteStatus(aiConfig.omnirouteUrl, aiConfig.omnirouteApiKey);
      if (status.alive) {
        return res.json({ ok: true, message: 'OmniRoute 서비스가 성공적으로 시작되었습니다.', status });
      }
    }

    res.json({ ok: status.alive, status, message: status.alive ? 'OmniRoute 서비스 시작됨' : 'OmniRoute 서비스 기동 대기 중입니다. 잠시 후 새로고침해 주세요.' });
  } catch (err) {
    console.error('[OmniRoute Start Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 9. ClearCase SSH Test Connection
app.post('/api/ssh/test', async (req, res) => {
  try {
    const { sshConfig } = req.body;
    const result = await testSSHConnection(sshConfig || {});
    res.json(result);
  } catch (err) {
    console.error('[SSH Test Error]', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Helper to resolve all configured and requested SSH servers
function resolveAllSSHServers(reqServers, reqSsh) {
  const disk = loadDiskSettings()?.settings || {};
  const diskServers = disk.sshServers || disk.ssh?.servers || (disk.ssh ? [disk.ssh] : []);

  const rawList = [];
  if (Array.isArray(reqServers) && reqServers.length > 0) {
    rawList.push(...reqServers);
  } else if (reqSsh?.servers && Array.isArray(reqSsh.servers)) {
    rawList.push(...reqSsh.servers);
  } else if (reqSsh && reqSsh.host) {
    rawList.push(reqSsh);
  }
  rawList.push(...diskServers);

  const map = new Map();
  for (const s of rawList) {
    if (!s || !s.host || s.enabled === false) continue;
    const hostKey = `${s.host}:${s.port || 22}:${s.username || ''}`;
    if (!map.has(hostKey)) {
      map.set(hostKey, { ...s });
    } else {
      const existing = map.get(hostKey);
      if (!existing.password && s.password) {
        map.set(hostKey, { ...existing, ...s });
      }
    }
  }
  return Array.from(map.values());
}

// Background per-server UP/DOWN health polling — backs the "서버별 접속
// 상태" indicator in the header and the stale-data warning in the VOB
// views. Reads disk-persisted servers only (resolveAllSSHServers(null,
// null) — no per-request overrides) since this runs independently of any
// particular HTTP request.
sshServerHealth.start(() => resolveAllSSHServers(null, null), 30000);

// 10. ClearCase SSH File Diff
app.post('/api/ssh/diff', async (req, res) => {
  try {
    const { sshConfig, sshServers, filePath, checkinLog } = req.body;
    if (!filePath) {
      return res.status(400).json({ ok: false, error: '파일 경로가 필요합니다.' });
    }
    const servers = resolveAllSSHServers(sshServers, sshConfig);
    const result = await fetchFileDiffSSH(servers, filePath, checkinLog || '', { priority: 'vip' });
    res.json(result);
  } catch (err) {
    console.error('[SSH Diff Error]', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// List every ClearCase /main/N version number recorded for one file, so the UI
// can offer a multi-version picker instead of only ever showing N vs N-1.
app.post('/api/ssh/file-version-history', async (req, res) => {
  try {
    const { sshConfig, sshServers, filePath, checkinLog } = req.body;
    if (!filePath) {
      return res.status(400).json({ ok: false, error: '파일 경로가 필요합니다.' });
    }
    const servers = resolveAllSSHServers(sshServers, sshConfig);
    const result = await fetchFileVersionHistorySSH(servers, filePath, checkinLog || '', { priority: 'vip' });
    res.json(result);
  } catch (err) {
    console.error('[SSH Version History Error]', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Fetch raw content for an arbitrary set of version numbers of one file (e.g.
// [3,4,7,8]) so they can be shown side-by-side in one screen instead of just
// one N-vs-(N-1) pair at a time.
app.post('/api/ssh/file-versions', async (req, res) => {
  try {
    const { sshConfig, sshServers, filePath, checkinLog, versions } = req.body;
    if (!filePath) {
      return res.status(400).json({ ok: false, error: '파일 경로가 필요합니다.' });
    }
    if (!Array.isArray(versions) || versions.length === 0) {
      return res.status(400).json({ ok: false, error: '조회할 버전 번호 배열(versions)이 필요합니다.' });
    }
    const servers = resolveAllSSHServers(sshServers, sshConfig);
    const result = await fetchFileVersionsSSH(servers, filePath, checkinLog || '', versions, { priority: 'vip' });
    res.json(result);
  } catch (err) {
    console.error('[SSH File Versions Error]', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 12. Local Diff Dataset & Cache APIs
app.get('/api/diff-cache/stats', (req, res) => {
  try {
    const stats = getDiffCacheStats();
    res.json({ ok: true, stats });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/diff-cache/worker-status', (req, res) => {
  try {
    const status = backgroundDiffIndexer.getStatus();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/diff-cache/worker-control', (req, res) => {
  try {
    const { enabled, concurrency } = req.body;
    if (typeof concurrency === 'number') {
      backgroundDiffIndexer.setConcurrency(concurrency);
    }
    if (typeof enabled === 'boolean') {
      if (enabled) {
        backgroundDiffIndexer.resume();
      } else {
        backgroundDiffIndexer.pause();
      }
    }
    res.json({ ok: true, status: backgroundDiffIndexer.getStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// VOB Lineage Tree: Full hierarchy and lineage relationship (Base VOB -> Child VOBs)
app.get('/api/diff-cache/vobs-tree', async (req, res) => {
  try {
    const { refresh } = req.query;
    const { crs } = getLocalDatabase();
    const tree = await buildVobTree(crs, refresh === 'true');
    res.json({ ok: true, ...tree });
  } catch (err) {
    console.error('[VobTree API Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// VOB-centric change history (independent of any one CR): browse how a VOB's
// source has evolved across every CR that has touched it, based on cached diffs.
// Registered BEFORE the /:crid catch-all route below so "vobs" is never captured
// as a crid path param.
app.get('/api/diff-cache/vobs', (req, res) => {
  try {
    const { crs } = getLocalDatabase();
    const vobs = getVobList(crs);
    res.json({ ok: true, vobs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/diff-cache/vobs/:vob/history', async (req, res) => {
  try {
    const { crs } = getLocalDatabase();
    const viewTag = req.query.viewTag || null;
    const history = await getVobHistory(req.params.vob, crs, viewTag);
    res.json({ ok: true, ...history });
  } catch (err) {
    console.error(`[VobHistory Error: ${req.params.vob}]`, err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Which ClearCase server(s) this VOB was last successfully fetched from, and
// whether any of them currently look down — backs the "이 VOB 서버는 지금
// 연결이 끊어져 있습니다" staleness warning in VobHistoryView/ViewHistoryView/
// VobCompareView/VobLineageTreeView. Best-effort: a VOB this session hasn't
// fetched anything from yet has no affinity recorded, so `servers` comes back
// empty rather than guessing — the caller should treat "no info" differently
// from "confirmed down".
app.get('/api/diff-cache/vobs/:vob/server-status', (req, res) => {
  try {
    const hosts = getVobServerAffinityByName(req.params.vob);
    const allHealth = sshServerHealth.getAllStatuses();
    const servers = hosts.map(host => {
      const health = allHealth.find(h => h.host === host);
      return health || { host, name: host, status: 'unknown', lastCheckedAt: null, lastError: null };
    });
    const anyDown = servers.some(s => s.status === 'down');
    res.json({ ok: true, servers, anyDown });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ClearCase-view-centric change history: list every distinct view tag seen in
// checkinLogs (e.g. "hyungduk_view"), then drill into which VOBs one view has
// touched. Registered before the /:crid catch-all for the same reason as the
// /vobs routes above.
app.get('/api/diff-cache/views', (req, res) => {
  try {
    const { crs } = getLocalDatabase();
    const views = getViewList(crs);
    res.json({ ok: true, views });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/diff-cache/views/:view/vobs', (req, res) => {
  try {
    const { crs } = getLocalDatabase();
    const vobs = getViewVobList(req.params.view, crs);
    res.json({ ok: true, view: req.params.view, vobs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Compare jobs (both /vobs/compare and /vobs/compare-full below) used to
// keep their entire `files` array — lite (content-stripped) while running,
// but EVERY differing file's full metadata, and briefly full content too
// once a user opened it — sitting in a plain in-memory Map for up to their
// whole 10-minute grace window. A full-VOB 코드 비교 can turn up thousands
// of differing files, and the /file route used to mutate a file's content
// directly onto the in-memory object (so it stayed there for the rest of
// the grace window too) — confirmed: this is what was driving the
// unexplained whole-process restarts (OOM, no uncaughtException/
// unhandledRejection logged — the process was killed before JS ever got a
// chance to handle it) users hit repeatedly comparing large VOBs. Moving
// the array to one JSON file per job on disk (read back only for the one
// response that needs it, never held resident) removes the memory
// pressure entirely, at the cost of a disk read per /progress poll and
// per /file lookup — cheap relative to the SSH round-trips those routes
// already do.
const VOB_COMPARE_JOBS_DIR = path.join(DATA_DIR, 'vob_compare_jobs');
if (!fs.existsSync(VOB_COMPARE_JOBS_DIR)) {
  try { fs.mkdirSync(VOB_COMPARE_JOBS_DIR, { recursive: true }); } catch (e) {}
}

function compareJobFilePath(requestId) {
  const safeId = String(requestId).replace(/[^a-zA-Z0-9_\-]/g, '');
  return path.join(VOB_COMPARE_JOBS_DIR, `${safeId}.json`);
}

// Appends only the NEW files from this batch as one JSON-Lines record
// rather than rewriting the whole accumulated file list on every progress
// tick — a full-VOB compare can call this hundreds of times as it finds
// thousands of files, and re-serializing+rewriting everything found so far
// on every single tick would make total disk I/O grow quadratically with
// result size. Append is O(new files) per call, O(total files) overall.
function appendCompareJobFiles(requestId, newFiles) {
  if (!newFiles || newFiles.length === 0) return;
  try {
    const lines = newFiles.map(f => JSON.stringify(f)).join('\n') + '\n';
    fs.appendFileSync(compareJobFilePath(requestId), lines);
  } catch (e) {
    console.warn('[VobCompareJob] Failed to append job file to disk:', e.message);
  }
}

// Replaces the job file with its FINAL state once the compare is done —
// the result's own file order/filtering can differ from the as-found
// append order above (e.g. final sort, filesSkipped only known at the end).
function writeFinalCompareJobFiles(requestId, files, filesSkipped) {
  try {
    const lines = files.map(f => JSON.stringify({ ...f, __skipped: undefined })).join('\n');
    const skippedLine = filesSkipped && filesSkipped.length
      ? '\n' + JSON.stringify({ __skippedList: filesSkipped })
      : '';
    fs.writeFileSync(compareJobFilePath(requestId), lines + skippedLine);
  } catch (e) {
    console.warn('[VobCompareJob] Failed to write final job file to disk:', e.message);
  }
}

// Reads the job file line-by-line via a stream rather than fs.readFileSync
// — a full-VOB compare's accumulated file list (content+base64 for every
// differing file) can land well past 512MB on disk, past what Node's
// readFileSync can even materialize as one string (ERR_STRING_TOO_LONG,
// confirmed against a real 768MB/429-file job: readFileSync threw, and the
// try/catch around it silently returned an EMPTY file list rather than
// surfacing that — which is what made /progress report "0 files" for a
// comparison that very much had results, right before the route started
// 404ing entirely once the job's state in the small in-memory Map outlived
// an unrelated server restart). `mapLine`, when given, transforms (and may
// shrink) each parsed record as it's read — /progress uses it to strip
// content/base64 immediately per-line instead of holding every file's full
// content in memory just to discard it a moment later.
async function readCompareJobFiles(requestId, mapLine) {
  const files = [];
  let filesSkipped = [];
  try {
    const stream = fs.createReadStream(compareJobFilePath(requestId), { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        continue; // a torn/partial last line from a concurrent append — skip it
      }
      if (parsed.__skippedList) {
        filesSkipped = parsed.__skippedList;
      } else {
        files.push(mapLine ? mapLine(parsed) : parsed);
      }
    }
  } catch (e) {
    // File missing/unreadable — same "nothing found yet" result the caller
    // already handles for a job that hasn't produced any files yet.
  }
  return { files, filesSkipped };
}

// Finds exactly one file's record by streaming the job file rather than
// reading (and fully parsing) the whole thing just to throw away everything
// but one entry — matters even more here since the /file route runs for
// EVERY file the user opens, not once per poll like /progress.
async function findCompareJobFile(requestId, filePath) {
  try {
    const stream = fs.createReadStream(compareJobFilePath(requestId), { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (!parsed.__skippedList && parsed.filePath === filePath) {
        rl.close();
        stream.destroy();
        return parsed;
      }
    }
  } catch (e) {}
  return null;
}

function deleteCompareJobFile(requestId) {
  try { fs.unlinkSync(compareJobFilePath(requestId)); } catch (e) {}
}

// Schedules a job's Map entry + disk file for cleanup once, regardless of
// whether /progress ever gets polled again after it finishes. Relying on the
// *next* /progress call to arm this (as the route below still also does, for
// the common case) silently never fires if the client never polls again —
// window closed, tab navigated away, app backgrounded right as the job
// finished — which is exactly how both vobCompareJobs/vobCompareFullJobs and
// their multi-hundred-MB disk files used to accumulate for the life of the
// process. Calling this from the job's own .then()/.catch() guarantees it
// runs even with zero further client interaction.
function scheduleCompareJobCleanup(jobsMap, requestId, job) {
  if (job.cleanupScheduled) return;
  job.cleanupScheduled = true;
  setTimeout(() => {
    jobsMap.delete(requestId);
    deleteCompareJobFile(requestId);
  }, 600000).unref();
}

// Startup sweep: a job file left on disk from a previous run (killed mid-job,
// crashed before this process's own in-memory Map/timers existed) would
// otherwise sit there forever since nothing references its requestId anymore
// to ever schedule its cleanup.
try {
  for (const name of fs.readdirSync(VOB_COMPARE_JOBS_DIR)) {
    try { fs.unlinkSync(path.join(VOB_COMPARE_JOBS_DIR, name)); } catch (e) {}
  }
} catch (e) {}

// Compare two VOBs branched from the same (or any) BASE: fetches each side's
// live current content (over SSH) for every file either side's CR history
// ever touched, and returns only the files that actually differ. One SSH
// round-trip per side per file means this can run long for a VOB pair with
// hundreds of touched files, so this is a fire-and-poll pair of routes
// rather than one blocking request: POST kicks the comparison off in the
// background and returns immediately with a requestId; GET .../progress
// reports how far it's gotten (done/total) plus every differing file found
// SO FAR, so the UI can render results incrementally instead of staring at
// a spinner with zero feedback until the entire comparison finishes.
// vobCompareJobs itself now holds only small per-job STATE (counts, flags,
// servers) — see VOB_COMPARE_JOBS_DIR above for where the actual file list
// lives. Entries are deleted lazily (see the route below) rather than on a
// timer — this is a low-traffic, single-operator-at-a-time tool, so an
// unbounded-but-small Map of recent job STATES (not their file lists) is
// not a real memory concern.
const vobCompareJobs = new Map(); // requestId -> { done, total, filesSkipped: [], finished, error }

app.post('/api/diff-cache/vobs/compare', async (req, res) => {
  try {
    const { vobA, vobB, sshConfig, sshServers } = req.body || {};
    if (!vobA || !vobB) {
      return res.status(400).json({ ok: false, error: 'vobA, vobB 파라미터가 필요합니다.' });
    }
    const servers = resolveAllSSHServers(sshServers, sshConfig);
    const { crs } = getLocalDatabase();

    const requestId = `vobcmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const job = { done: 0, total: 0, finished: false, error: null };
    vobCompareJobs.set(requestId, job);

    compareVobs(vobA, vobB, crs, servers, {
      onProgress: ({ done, total, newFiles }) => {
        job.done = done;
        job.total = total;
        appendCompareJobFiles(requestId, newFiles);
      }
    })
      .then(result => {
        job.done = result.totalCompared;
        job.total = result.totalCompared;
        // final sorted order replaces the as-found append-only accumulation above
        writeFinalCompareJobFiles(requestId, result.files, result.filesSkipped);
        job.finished = true;
        scheduleCompareJobCleanup(vobCompareJobs, requestId, job);
      })
      .catch(err => {
        job.error = err.message;
        job.finished = true;
        scheduleCompareJobCleanup(vobCompareJobs, requestId, job);
      });

    res.json({ ok: true, requestId });
  } catch (err) {
    console.error('[VobCompare Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Strip each file's full content/base64 before sending the list over the
// wire — the UI only ever renders those for whichever single file the user
// has clicked on (see the /file route below), but this /progress route gets
// polled every second for a comparison that can run for minutes and pile up
// hundreds of differing files. Re-serializing every file's full content on
// every single poll made the response (and job.files, which it points at
// without copying) balloon well past V8's string length limit, crashing the
// route with "RangeError: Invalid string length" and, worse, burning enough
// memory retrying that it could take the whole process down with it.
function toLiteCompareFile(f) {
  const stripSide = side => side && ({ ...side, content: undefined, base64: undefined });
  return { ...f, a: stripSide(f.a), b: stripSide(f.b) };
}

app.get('/api/diff-cache/vobs/compare/:requestId/progress', async (req, res) => {
  const job = vobCompareJobs.get(req.params.requestId);
  if (!job) {
    return res.status(404).json({ ok: false, error: '요청을 찾을 수 없습니다(만료되었거나 잘못된 ID).' });
  }
  // toLiteCompareFile passed as mapLine so content/base64 are dropped per
  // line as the file streams in, never held in memory for every file at once.
  const { files, filesSkipped } = await readCompareJobFiles(req.params.requestId, toLiteCompareFile);
  res.json({
    ok: true,
    done: job.done,
    total: job.total,
    files,
    filesSkipped,
    finished: job.finished,
    error: job.error
  });
  // Free finished jobs a while after their terminal state was first observed
  // rather than on this very response — an immediate delete would 404 a
  // legitimate retry of the client's last poll (lost response, a second tab
  // open on the same comparison, etc.). 10 minutes (not the original 30s)
  // because the user browses a long result list and opens files one at a
  // time — a too-short window meant clicking a file well after the compare
  // finished silently returned an empty diff with no indication why (the
  // /file route 404s, which VobCompareView's handleSelectFile swallows into
  // "keep the lite content-less selection"). Safe to keep this long now that
  // the file list lives on disk (see VOB_COMPARE_JOBS_DIR above) rather than
  // sitting in memory for the whole window.
  if (job.finished) {
    scheduleCompareJobCleanup(vobCompareJobs, req.params.requestId, job);
  }
});

// Full content (content + base64) for exactly one already-found differing
// file, fetched on demand when the user opens it in the diff viewer — kept
// out of /progress so that route never has to re-serialize every file's
// full content on every poll (see toLiteCompareFile above).
app.get('/api/diff-cache/vobs/compare/:requestId/file', async (req, res) => {
  const job = vobCompareJobs.get(req.params.requestId);
  if (!job) {
    return res.status(404).json({ ok: false, error: '요청을 찾을 수 없습니다(만료되었거나 잘못된 ID).' });
  }
  const { filePath } = req.query;
  const file = await findCompareJobFile(req.params.requestId, filePath);
  if (!file) {
    return res.status(404).json({ ok: false, error: '해당 파일을 찾을 수 없습니다.' });
  }
  res.json({ ok: true, file });
});

// "코드 비교": full-VOB compare across every file in both VOBs (not just
// CR-attributed ones), fire-and-poll the same way as /vobs/compare above —
// see compareVobsFull's own comment in diff-cache.js for why this can take
// longer but still stays feasible even on VOBs with tens of thousands of
// files.
// Holds only small per-job STATE in memory (phase/counts/flags/servers) —
// the file list itself lives on disk via VOB_COMPARE_JOBS_DIR, same as
// vobCompareJobs above (see that Map's comment for why).
const vobCompareFullJobs = new Map(); // requestId -> { phase, done, total, finished, error, servers }

app.post('/api/diff-cache/vobs/compare-full', async (req, res) => {
  try {
    const { vobA, vobB, sshConfig, sshServers, excludeBinary } = req.body || {};
    if (!vobA || !vobB) {
      return res.status(400).json({ ok: false, error: 'vobA, vobB 파라미터가 필요합니다.' });
    }
    const servers = resolveAllSSHServers(sshServers, sshConfig);

    const requestId = `vobcmpfull_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const job = { phase: 'listing', done: 0, total: 0, finished: false, error: null, servers };
    vobCompareFullJobs.set(requestId, job);

    compareVobsFull(vobA, vobB, servers, {
      excludeBinary: !!excludeBinary,
      onProgress: ({ phase, done, total, newFiles }) => {
        job.phase = phase;
        job.done = done;
        job.total = total;
        if (newFiles) appendCompareJobFiles(requestId, newFiles);
      }
    })
      .then(result => {
        job.phase = 'done';
        job.done = result.totalCompared;
        job.total = result.totalCompared;
        // final sorted order replaces the as-found append-only accumulation above
        writeFinalCompareJobFiles(requestId, result.files, result.filesSkipped);
        job.totalFilesA = result.totalFilesA;
        job.totalFilesB = result.totalFilesB;
        job.finished = true;
        scheduleCompareJobCleanup(vobCompareFullJobs, requestId, job);
      })
      .catch(err => {
        job.error = err.message;
        job.finished = true;
        scheduleCompareJobCleanup(vobCompareFullJobs, requestId, job);
      });

    res.json({ ok: true, requestId });
  } catch (err) {
    console.error('[VobCompareFull Error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/diff-cache/vobs/compare-full/:requestId/progress', async (req, res) => {
  const job = vobCompareFullJobs.get(req.params.requestId);
  if (!job) {
    return res.status(404).json({ ok: false, error: '요청을 찾을 수 없습니다(만료되었거나 잘못된 ID).' });
  }
  // Same content-stripping as /vobs/compare/:id/progress above — a
  // full-VOB compare can accumulate far more differing files, so this
  // matters even more here.
  const { files, filesSkipped } = await readCompareJobFiles(req.params.requestId, toLiteCompareFile);
  res.json({
    ok: true,
    phase: job.phase,
    done: job.done,
    total: job.total,
    totalFilesA: job.totalFilesA,
    totalFilesB: job.totalFilesB,
    files,
    filesSkipped,
    finished: job.finished,
    error: job.error
  });
  // See the matching comment on /vobs/compare/:requestId/progress above —
  // same reasoning, longer window, safe now that the file list lives on
  // disk rather than staying resident in memory for the whole window.
  if (job.finished) {
    scheduleCompareJobCleanup(vobCompareFullJobs, req.params.requestId, job);
  }
});

app.get('/api/diff-cache/vobs/compare-full/:requestId/file', async (req, res) => {
  const job = vobCompareFullJobs.get(req.params.requestId);
  if (!job) {
    return res.status(404).json({ ok: false, error: '요청을 찾을 수 없습니다(만료되었거나 잘못된 ID).' });
  }
  const { filePath } = req.query;
  const file = await findCompareJobFile(req.params.requestId, filePath);
  if (!file) {
    return res.status(404).json({ ok: false, error: '해당 파일을 찾을 수 없습니다.' });
  }
  // compareVobsFull's size/mtime pre-filter deliberately never fetches
  // content for files it can already prove differ by size alone (or treats
  // as "same size, binary, unverified") or that only exist on one side —
  // that's what makes scanning a whole VOB feasible at all (see its comment
  // in diff-cache.js). But the user opening ONE specific file to actually
  // SEE the diff is exactly the moment that shortcut stops being free: this
  // lazily fetches real content for just this file, on demand, rather than
  // handing back the content-less entry and rendering an empty diff.
  // Fetched fresh every time rather than written back to the job file on
  // disk — re-fetching on each click costs one more SSH round-trip, which
  // is cheap next to never letting fetched content accumulate anywhere.
  if ((!file.a.content || !file.b.content) && file.a.absolutePath && file.b.absolutePath && !file.onlyIn) {
    try {
      const { readLiveFileContentSSH } = await import('./ssh.js');
      const [contentA, contentB] = await Promise.all([
        readLiveFileContentSSH(job.servers, file.a.absolutePath),
        readLiveFileContentSSH(job.servers, file.b.absolutePath)
      ]);
      file.a.content = contentA;
      file.b.content = contentB;
    } catch (err) {
      return res.status(500).json({ ok: false, error: `파일 내용을 가져오지 못했습니다: ${err.message}` });
    }
  }
  res.json({ ok: true, file });
});

// Full version chain for one file (0..latest), with each version's producing CR
// (if any, cross-referenced from checkinLog) and whether that version's diff is
// already cached from any CR that touched it. Cache lookup is by-crid, so this
// scans the small set of CRs whose checkinLog actually mentions the file rather
// than the whole diff cache index.
app.post('/api/diff-cache/file-version-chain', async (req, res) => {
  try {
    const { filePath, checkinLog, sshConfig, sshServers } = req.body || {};
    if (!filePath) {
      return res.status(400).json({ ok: false, error: 'filePath가 필요합니다.' });
    }
    if (isBinaryFile(filePath)) {
      return res.json({ ok: true, isBinary: true, chain: [] });
    }
    const { crs } = getLocalDatabase();
    const rawVersionToCr = mapFileVersionsToCRs(filePath, crs);
    // Drop versions belonging to a prior, since-rmelem'd generation of this
    // element — ClearCase restarts version numbering at /main/0 after a
    // delete+recreate, so without this the chain below would otherwise splice
    // two unrelated histories together and render blank/wrong diffs for the
    // stale generation's version numbers.
    const versionToCr = pruneToCurrentGeneration(rawVersionToCr);
    const crVersionNumbers = Array.from(versionToCr.keys()).sort((a, b) => a - b);
    let latestVersion = crVersionNumbers.length ? crVersionNumbers[crVersionNumbers.length - 1] : null;
    let oldestVersion = crVersionNumbers.length ? crVersionNumbers[0] : 0;

    // mapFileVersionsToCRs only ever learns about a version by finding its
    // crdb### in some CR's checkinLog — a checkin with no CR behind it at
    // all (e.g. vobadm running an ad-hoc fix, "created by clearfsimport")
    // is completely invisible to it. That isn't just a missing-detail gap
    // for a version already in range — it can make the chain's own
    // UPPER BOUND wrong: if the real latest version was checked in with no
    // CR, the loop below never even reaches it, no matter how good the
    // per-version detail-filling is. So the live `cleartool lshistory`
    // lookup has to run BEFORE the chain is built (whenever SSH is
    // available), specifically to learn the element's true latest/oldest
    // version — not just to patch holes inside an already-fixed range.
    let liveHistory = null;
    if (sshConfig || sshServers) {
      try {
        const servers = resolveAllSSHServers(sshServers, sshConfig);
        liveHistory = await fetchFileVersionHistorySSH(servers, filePath, checkinLog || '', { priority: 'normal' });
      } catch (err) {
        // SSH down, view not mounted, etc. — fall back to the CR-only range,
        // same as before this lookup existed.
        console.warn(`[FileVersionChain] lshistory range lookup failed for ${filePath}:`, err.message);
      }
    }
    if (liveHistory?.ok && liveHistory.latestVersion !== null && liveHistory.latestVersion !== undefined) {
      latestVersion = latestVersion === null ? liveHistory.latestVersion : Math.max(latestVersion, liveHistory.latestVersion);
      oldestVersion = Math.min(oldestVersion, liveHistory.versions?.[0] ?? oldestVersion);
    }

    // Cache reads are async (getCRDiffCacheAsync) since a version chain can
    // easily touch a large release-style CR whose cache file reaches
    // hundreds of MB — a sync read here would stall the whole server for
    // every other request while this single chain request is served.
    const chain = [];
    for (let v = oldestVersion; v <= (latestVersion ?? -1); v++) {
      const match = versionToCr.get(v);
      let cached = null;
      if (match) {
        const cachedDiff = await getCRDiffCacheAsync(match.crid);
        const fileEntry = cachedDiff?.files?.find(f => f.filePath === filePath);
        if (fileEntry && fileEntry.status === 'success') {
          cached = {
            unifiedDiff: fileEntry.unifiedDiff,
            oldVersion: fileEntry.oldVersion,
            newVersion: fileEntry.newVersion
          };
        }
      }
      const liveDetail = liveHistory?.ok ? liveHistory.details?.[v] : null;
      chain.push({
        version: v,
        crid: match?.crid || null,
        // CR-sourced attribution wins when present (it's already known-good
        // and came from the same request that may have avoided this SSH
        // call entirely); live lshistory detail fills in exactly the
        // versions mapFileVersionsToCRs never saw — no-CR checkins like
        // the vobadm ones that motivated this fix — rather than leaving
        // them permanently blank.
        reporter: match?.reporter || liveDetail?.user || null,
        viewTag: match?.viewTag || liveDetail?.viewTag || null,
        dateSubmitted: match?.dateSubmitted || liveDetail?.date || null,
        lastUpdated: match?.lastUpdated || null,
        cached
      });
    }

    res.json({ ok: true, filePath, latestVersion, chain });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Forced text files (allowlist for scripts named .exe/.so/etc.)
app.get('/api/diff-cache/forced-text-files', (req, res) => {
  try {
    const files = loadForcedTextFiles();
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/diff-cache/forced-text-files', (req, res) => {
  try {
    const { filePath, fileName, crid } = req.body || {};
    if (!filePath && !fileName) {
      return res.status(400).json({ ok: false, error: 'filePath 또는 fileName이 필요합니다.' });
    }
    const files = addForcedTextFile(filePath, fileName, crid);
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/diff-cache/forced-text-files', (req, res) => {
  try {
    const { filePath, fileName } = req.body || {};
    const files = removeForcedTextFile(filePath, fileName);
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Audit candidate CRs in this VOB, recover any missing files in checkinLogs / Mantis,
// reconcile diff caches, and queue uncached files into the priority queue.
app.post('/api/diff-cache/vobs/:vob/collect', (req, res) => {
  try {
    const { vob } = req.params;
    const { crids, targetFilePath } = req.body || {};
    const { meta } = getLocalDatabase();
    const mantisUrl = req.query.mantisUrl || req.headers['x-mantis-url'] || meta?.mantisUrl;

    // Respond immediately with "accepted" — auditAndCollectVob can scrape up
    // to 15 live Mantis pages one request at a time with no timeout, which
    // previously left this route hanging (sometimes indefinitely) whenever
    // the Mantis server/corporate network was slow, making the "우선 수집
    // 요청" button look like it had frozen the whole app. The actual audit
    // (checkinLog re-parse, live Mantis scrape, DB save, cache reconciliation,
    // priority queueing) still happens — just after the response is sent,
    // not before it. The frontend already reloads the VOB history after
    // this call returns, so a quick "queued" response plus a brief further
    // refresh of the view (once the background audit finishes) covers the
    // same UX without blocking on Mantis's response time.
    res.json({ ok: true, accepted: true, vob, requestedCount: (crids || []).length });

    auditAndCollectVob(vob, crids || [], mantisUrl, targetFilePath).catch(err => {
      console.warn(`[VOB Audit] Background audit failed for ${vob}:`, err.message);
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/diff-cache/:crid', async (req, res) => {
  try {
    const { crid } = req.params;
    const cached = await getCRDiffCacheAsync(crid);
    if (cached) {
      return res.json({ ok: true, cached: true, data: cached });
    }
    return res.json({ ok: true, cached: false, data: null });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/diff-cache/fetch', async (req, res) => {
  try {
    const { cr, crid, sshConfig, sshServers, forceRefresh } = req.body;
    const targetCrid = cr?.crid || crid;
    if (!targetCrid) {
      return res.status(400).json({ ok: false, error: 'CR 정보 또는 crid가 필요합니다.' });
    }

    let targetCR = cr;
    if (!targetCR || !targetCR.files) {
      const { crs } = getLocalDatabase();
      targetCR = crs.find(c => c.crid === targetCrid || String(c.id) === String(targetCrid));
    }

    // Check cache first (skip only if fully collected, no errors, and not forced) —
    // "has some cache" is not the same as "has everything this CR actually
    // has": a cache saved back when per-CR file collection was capped can sit
    // here with far fewer files than the CR, and short-circuiting on it here
    // would return that stale, incomplete data forever instead of ever
    // reaching fetchAndCacheCRDiff's own (now incremental) missing-file fetch.
    const cached = await getCRDiffCacheAsync(targetCrid);
    const hasErrorInCache = cached?.files?.some(f => f.status === 'error');
    const crFileCount = targetCR ? (targetCR.files || []).length : 0;
    const isFullyCached = cached && cached.files && cached.files.length > 0 &&
      (crFileCount === 0 || crFileCount <= cached.files.length);
    const isMantisStale = targetCR?.lastUpdated && cached?.cachedAt &&
      new Date(targetCR.lastUpdated).getTime() > new Date(cached.cachedAt).getTime();
    if (!forceRefresh && !hasErrorInCache && isFullyCached && !isMantisStale) {
      return res.json({ ok: true, cached: true, data: cached });
    }

    if (!targetCR) {
      return res.status(404).json({ ok: false, error: `CR #${targetCrid}를 찾을 수 없습니다.` });
    }

    const servers = resolveAllSSHServers(sshServers, sshConfig);
    // forceRefresh here only forwards the caller's explicit request (e.g. the
    // "다시 시도" retry button); a routine fetch that merely found a partial
    // cache should NOT force a full re-fetch — fetchAndCacheCRDiff already
    // reuses already-successful files and only fetches what's missing.
    const fetched = await fetchAndCacheCRDiff(targetCR, servers, Infinity, !!forceRefresh);
    res.json({ ok: true, cached: false, data: fetched });
  } catch (err) {
    console.error('[Diff Cache Fetch Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/diff-cache/batch', async (req, res) => {
  try {
    const { crids = [], maxFilesPerCR = Infinity, sshConfig, sshServers } = req.body;
    const { crs } = getLocalDatabase();
    const targetCRs = crids.length > 0 
      ? crs.filter(c => crids.includes(c.crid))
      : crs.slice(0, 50);

    const servers = resolveAllSSHServers(sshServers, sshConfig);
    const result = await batchIndexDiffs(targetCRs, servers, { maxFilesPerCR });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 13. AI Deep Diff Analysis APIs
app.post('/api/ai/analyze-cr-diff', async (req, res) => {
  try {
    const { cr, crid, sshConfig, sshServers, config = {} } = req.body;
    const targetCrid = cr?.crid || crid;
    
    let targetCR = cr;
    if (!targetCR) {
      const { crs } = getLocalDatabase();
      targetCR = crs.find(c => c.crid === targetCrid || String(c.id) === String(targetCrid));
    }
    if (!targetCR) {
      return res.status(404).json({ ok: false, error: `CR #${targetCrid}를 찾을 수 없습니다.` });
    }

    // Get diffs (from cache or SSH)
    let diffPayload = await getCRDiffCacheAsync(targetCrid);
    if (!diffPayload) {
      const servers = resolveAllSSHServers(sshServers, sshConfig);
      if (servers.length > 0) {
        diffPayload = await fetchAndCacheCRDiff(targetCR, servers);
      }
    }

    const result = await analyzeSingleCRDiff({
      cr: targetCR,
      diffPayload,
      config
    });

    res.json({ ok: true, ...result, cached: !!(await getCRDiffCacheAsync(targetCrid)) });
  } catch (err) {
    console.error('[AI Analyze CR Diff Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Single CR AI Knowledge Extraction & Persistence
app.post('/api/ai/knowledge/generate', async (req, res) => {
  try {
    const { crid, config = {} } = req.body;
    if (!crid) {
      return res.status(400).json({ ok: false, error: 'CRID가 필요합니다.' });
    }
    const { crs } = getLocalDatabase();
    const targetCR = crs.find(c => c.crid === crid || String(c.id) === String(crid));
    if (!targetCR) {
      return res.status(404).json({ ok: false, error: `CR #${crid}를 찾을 수 없습니다.` });
    }
    const diffPayload = await getCRDiffCacheAsync(crid);
    const knowledge = await generateCRKnowledge({ cr: targetCR, diffPayload, config });
    await saveCRKnowledge(crid, knowledge);
    res.json({ ok: true, knowledge });
  } catch (err) {
    console.error('[AI Generate Knowledge Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Batch AI Knowledge Extraction for Multiple CRs
app.post('/api/ai/knowledge/batch', async (req, res) => {
  try {
    const { crids = [], limit = 50, config = {} } = req.body;
    const { crs } = getLocalDatabase();
    let targetList = [];
    if (Array.isArray(crids) && crids.length > 0) {
      targetList = crs.filter(c => crids.includes(c.crid));
    } else {
      // Pick most recently updated CRs that have diffs
      targetList = crs.slice(0, limit);
    }
    const results = await batchGenerateKnowledge({ crList: targetList, config });
    res.json({ ok: true, count: results.length, results });
  } catch (err) {
    console.error('[AI Batch Knowledge Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/ai/compare-crs', async (req, res) => {
  try {
    const { crids = [], crs: providedCRs = [], sshConfig, sshServers, config = {} } = req.body;
    const { crs: allCachedCrs } = getLocalDatabase();

    const targetCRs = providedCRs.length > 0 
      ? providedCRs 
      : allCachedCrs.filter(c => crids.includes(c.crid));

    if (targetCRs.length < 2) {
      return res.status(400).json({ ok: false, error: '비교를 위해 최소 2개 이상의 CR이 필요합니다.' });
    }

    const servers = resolveAllSSHServers(sshServers, sshConfig);

    // Collect diffs for all selected CRs
    const diffMap = {};
    for (const cr of targetCRs) {
      let diffData = await getCRDiffCacheAsync(cr.crid);
      if (!diffData && servers.length > 0) {
        try {
          diffData = await fetchAndCacheCRDiff(cr, servers, 5);
        } catch (e) {
          console.warn(`[Compare CRs] Failed to fetch diff for ${cr.crid}:`, e.message);
        }
      }
      diffMap[cr.crid] = diffData;
    }

    const result = await compareMultipleCRDiffs({
      crs: targetCRs,
      diffMap,
      config
    });

    res.json({ ok: true, ...result, diffMap });
  } catch (err) {
    console.error('[AI Compare CRs Error]', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Serve static frontend in production
console.log(`[Backend] Checking frontend distribution in: ${DIST_DIR}`);
if (fs.existsSync(DIST_DIR)) {
  console.log(`[Backend] Serving static frontend from: ${DIST_DIR}`);
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    const indexPath = path.join(DIST_DIR, 'index.html');
    try {
      // Use fs.readFileSync directly to bypass Electron asar temp file extraction issues
      const html = fs.readFileSync(indexPath, 'utf8');
      res.type('html').send(html);
    } catch (err) {
      console.error('[Backend Static Error] Failed to read index.html:', err.message);
      res.status(500).send(`Frontend index.html 로드 실패: ${err.message}`);
    }
  });
} else {
  console.warn(`[Backend] Warning: Frontend dist directory not found at ${DIST_DIR}`);
}

let serverInstance = null;
let currentBoundPort = PORT;

export function getActivePort() {
  return currentBoundPort;
}

export function startServer(defaultPort = PORT) {
  if (serverInstance) return Promise.resolve({ server: serverInstance, port: currentBoundPort });

  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 10;

    function tryListen(p) {
      const server = app.listen(p, async () => {
        serverInstance = server;
        currentBoundPort = p;
        process.env.ACTIVE_PORT = String(p);
        console.log(`[Backend] Mantis CR API Server running on http://localhost:${p}`);
        console.log(`[Backend] Portable DB file location: ${DB_FILE}`);

        // Start these worker threads now rather than on first use — spawning
        // a worker_thread has its own multi-second startup cost, and paying
        // that during boot (while the user is still looking at a splash
        // screen) is far better than the first request that happens to hit
        // a large cached CR eating it on top of its own work.
        prewarmDiffCacheWorkers();

        const { crs } = getLocalDatabase();
        if (crs.length === 0) {
          console.log('[Backend] DB is empty. Performing initial fetch from Mantis...');
          try {
            await syncMantisData('http://192.168.16.200');
          } catch (e) {
            console.warn('[Backend] Initial sync failed (will retry or manual sync):', e.message);
          }
        } else {
          console.log(`[Backend] Loaded ${crs.length} CRs from independent DB file.`);
        }

        // Initialize background diff indexer
        let initialSettings = null;
        if (fs.existsSync(SETTINGS_FILE)) {
          try {
            initialSettings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
          } catch(e) {}
        } else if (fs.existsSync(CLI_SETTINGS_FILE)) {
          try {
            initialSettings = JSON.parse(fs.readFileSync(CLI_SETTINGS_FILE, 'utf8'));
          } catch(e) {}
        }
        const initServers = initialSettings?.sshServers || initialSettings?.ssh?.servers || (initialSettings?.ssh ? [initialSettings.ssh] : []);
        backgroundDiffIndexer.init(
          () => getLocalDatabase().crs, 
          initServers.length > 0 ? initServers : initialSettings?.ssh,
          initialSettings?.diffConcurrency
        );

        resolve({ server, port: p });
      });

      server.on('error', (err) => {
        if (err.code === 'EADDRINUSE' && attempts < maxAttempts) {
          attempts++;
          const nextPort = p + 1;
          console.warn(`[Backend] Port ${p} is in use (EADDRINUSE). Retrying on port ${nextPort}...`);
          tryListen(nextPort);
        } else {
          console.error('[Backend Server Error]', err);
          serverInstance = null;
          reject(err);
        }
      });
    }

    tryListen(defaultPort);
  });
}

export function stopServer() {
  return new Promise((resolve) => {
    try { backgroundDiffIndexer.pause(); } catch (e) {}
    try { sshPool.destroyAll(); } catch (e) {}
    if (!serverInstance) return resolve();
    serverInstance.close(() => {
      console.log('[Backend] Server stopped successfully.');
      serverInstance = null;
      resolve();
    });
  });
}

// Auto-start only when run directly (e.g., `node server/index.js`)
// When imported by Electron via `import('../server/index.js')`, Electron calls startServer() manually.
// process.argv[1] points to the entry file; compare using file URL to be platform-safe (handles Windows backslashes too).
const _isDirectRun = (() => {
  try {
    const entryUrl = new URL('file://' + process.argv[1].replace(/\\/g, '/')).href;
    return import.meta.url === entryUrl;
  } catch {
    return false;
  }
})();

if (_isDirectRun) {
  startServer(PORT).catch((err) => {
    console.warn('[Backend] Direct-run auto-start note:', err.message);
  });
}
