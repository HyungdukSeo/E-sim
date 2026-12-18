import { Client } from 'ssh2';
import * as diff from 'diff';
import iconv from 'iconv-lite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { sshPool, createRawSSHClient } from './ssh-pool.js';
import { isBinaryFile } from './binary-utils.js';

/**
 * Clean and sanitize host string
 */
function sanitizeHost(host) {
  if (!host) return '127.0.0.1';
  return host
    .replace(/^https?:\/\//i, '')
    .replace(/:.*$/, '')
    .trim();
}

/**
 * In-Memory Fast LRU Cache for Committed ClearCase Diffs (0ms response on repeat)
 */
const diffCache = new Map();
const MAX_CACHE_ENTRIES = 40; // Lean LRU cache (saves ~400MB RAM compared to 300 entries)

function getCacheKey(host, filePath, prevVer, currVer) {
  return `${host}:${filePath}:${prevVer}:${currVer}`;
}

/**
 * VOB-to-Server Affinity Cache (0ms Instant Routing for Known VOBs)
 * Remembers which server hosts which VOB to bypass probing non-existent servers
 */
const vobServerAffinity = new Map(); // vobKey -> host
const serverMissingVobCache = new Map(); // `${host}:${vobKey}` -> timestamp (TTL: 10 mins)
const MISSING_VOB_TTL_MS = 10 * 60 * 1000;
const startedViewsOnHost = new Set(); // `${host}:${view}` -> active in current session

export function extractVobKey(filePath) {
  if (!filePath) return '';
  const clean = filePath.replace(/(_|@@)\/.*$/, '');
  const match2 = clean.match(/\/vobs\/([^\/]+\/[^\/]+)/);
  if (match2) return match2[1];
  const match1 = clean.match(/\/vobs\/([^\/]+)/);
  if (match1) return match1[1];
  return '';
}

export function getVobTags(filePath) {
  if (!filePath) return ['/vobs'];
  const clean = filePath.replace(/(_|@@)\/.*$/, '');
  const parts = clean.split('/').filter(Boolean);
  const vobIdx = parts.indexOf('vobs');
  if (vobIdx === -1) return ['/vobs'];

  const tags = [];
  // 2-level VOB tag: e.g. /vobs/REL/SSW_SKBC4_70A
  if (parts[vobIdx + 1] && parts[vobIdx + 2]) {
    tags.push(`/vobs/${parts[vobIdx + 1]}/${parts[vobIdx + 2]}`);
  }
  // 1-level VOB tag: e.g. /vobs/REL or /vobs/esm_kt
  if (parts[vobIdx + 1]) {
    tags.push(`/vobs/${parts[vobIdx + 1]}`);
  }
  return tags;
}

// Same two patterns diff-cache.js's extractViewTagFromLine applies to
// checkinLog lines, duplicated here (rather than imported) because
// diff-cache.js already imports from this module — importing back would be
// circular. Keep both copies in sync if the view-tag format ever changes.
const VIEW_IN_PATH_RE = /\/view\/([a-zA-Z0-9_\-\.]+)\/vobs/;
const VIEW_FIELD_RE = /,([a-zA-Z0-9_\-\.]+_view),/i;
const VIEW_COMMENT_RE = /\/view\/([a-zA-Z0-9_\-\.]+)/; // lshistory %c comments say "By /view/<tag>", not ",/view/<tag>,"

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

/**
 * Accurately finds the corresponding checkinLog line for a filePath.
 * Prevents false matches where a common base filename (e.g. Makefile, UEnc.c)
 * from another VOB earlier in the log was picked, and selects the latest version
 * if the file was checked in multiple times in the same CR.
 */
export function findCheckinLogEntry(checkinLog, filePath) {
  if (!checkinLog) return null;
  const lines = checkinLog.split(/\r?\n/);
  const baseFileName = filePath.split('/').pop() || filePath;
  const cleanReqPath = filePath.replace(/(_|@@)\/.*$/, '');
  // Strip a "/view/<tag>" prefix before building the exact-match regex below
  // — the SAME file's checkins land in checkinLog with the view prefix
  // present on some lines and absent on others (confirmed: filemanager.c's
  // own history has both "/vobs/.../filemanager.c_/main/21,..." and
  // "/view/hyungduk_view/vobs/.../filemanager.c_/main/10,..." lines for the
  // literal same element). Requiring filePath's own view prefix (when it
  // had one) meant only the handful of lines that happened to carry that
  // exact prefix ever scored as an "exact" match; every other, often NEWER,
  // version of the same file fell to the lower-priority VOB-key fallback
  // below and could never win once a higher-scoring match had been seen —
  // this is what made findCheckinLogEntry return version 10 as "latest" for
  // a file whose checkinLog actually went up to version 21.
  const normalizedReqPath = cleanReqPath.replace(/^\/view\/[a-zA-Z0-9_\-\.]+(?=\/vobs\/)/, '');
  const reqVobKey = extractVobKey(filePath);
  // A checkin line for exactly cleanReqPath always has it immediately
  // followed by its element-suffix marker ("_" or "@@"), e.g.
  // ".../UEnc_/main/4,...". A PLAIN l.includes(cleanReqPath) also matches
  // every line for a file INSIDE that path (e.g. ".../UEnc/UEncTool/
  // filemanager.c_/main/1,...", since cleanReqPath is a string prefix of
  // that line too) — confirmed: this silently made a directory element's
  // own checkin line lose out to some unrelated file nested under it,
  // which then got mistaken for the directory's content entirely (VOB
  // 비교 showed a C source file's text where a directory ("UEnc") was
  // expected). Anchoring the match to the suffix marker rejects those
  // nested-file lines while still matching the real line for this exact path.
  // An optional "/view/<any tag>" prefix on the LINE side (not just the
  // request side) lets either shape of the same element's own lines match.
  const exactPathRe = new RegExp(`(?:/view/[a-zA-Z0-9_\\-\\.]+)?${normalizedReqPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(_|@@)/`);

  let bestMatch = null;
  let bestScore = -1; // 3: exact full path, 2: same VOB key + baseFileName, 1: baseFileName only (if relative)

  for (const l of lines) {
    if (!l.trim()) continue;
    let score = -1;
    if (exactPathRe.test(l)) {
      score = 3;
    } else if (reqVobKey && l.includes(reqVobKey) && l.includes(baseFileName)) {
      score = 2;
    } else if (!cleanReqPath.startsWith('/vobs/') && l.includes(baseFileName)) {
      score = 1;
    }

    if (score >= 2 || (score === 1 && bestScore < 1)) {
      const pathMatch = l.match(/(\/vobs\/[a-zA-Z0-9_\-\.\/]+)/);
      const vMatch = l.match(/(_|@@)(\/[a-zA-Z0-9_\-\.\/]+)\/(\d+)/);
      if (pathMatch && vMatch) {
        const extracted = pathMatch[1].replace(/(_|@@)\/.*$/, '');
        const branchPath = vMatch[2];
        const verNum = parseInt(vMatch[3], 10);
        if (score > bestScore || (score === bestScore && (!bestMatch || verNum >= bestMatch.verNum))) {
          bestScore = score;
          bestMatch = {
            exactVobPath: extracted,
            branchPath,
            verNum,
            line: l
          };
        }
      }
    }
  }
  return bestMatch;
}

function markVobServerAffinity(vobKey, host) {
  if (vobKey && host) {
    vobServerAffinity.set(vobKey, host);
    serverMissingVobCache.delete(`${host}:${vobKey}`);
  }
}

// Read-only lookup for the frontend's VOB-stale-data warning: "this VOB was
// last successfully fetched from host X" — cross-referenced by the caller
// against sshServerHealth's UP/DOWN state to decide whether to warn.
// Deliberately NOT exposing the full map or the serverMissingVobCache here:
// those are internal search-order-optimization state with different
// semantics (see the comment on SSHServerHealthMonitor in ssh-pool.js) and
// shouldn't leak into a public-facing API's contract.
//
// vobServerAffinity is keyed by extractVobKey's compound "parentDir/vobName"
// form (e.g. "REL/SSW_KTC4_50A"), but the VOB-centric views only have the
// bare VOB name (e.g. "SSW_KTC4_50A" — see diff-cache.js's extractVobFromPath,
// a different, coarser extraction used throughout getVobHistory/getVobList).
// Matching by key-ends-with-"/"+vobName (or equals it, for the rare
// single-segment key) bridges the two without needing every call site to
// agree on one path-parsing convention.
export function getVobServerAffinityByName(vobName) {
  if (!vobName) return [];
  const hosts = new Set();
  for (const [key, host] of vobServerAffinity.entries()) {
    if (key === vobName || key.endsWith(`/${vobName}`)) hosts.add(host);
  }
  return Array.from(hosts);
}

function markServerMissingVob(host, vobKey) {
  if (vobKey && host) {
    serverMissingVobCache.set(`${host}:${vobKey}`, Date.now());
  }
}

/**
 * Smart decode buffer with EUC-KR / UTF-8 fallback
 */
function smartDecode(buf) {
  if (!buf || buf.length === 0) return '';
  
  // Try EUC-KR (CP949) first for Korean telecom switch/Linux C files
  try {
    const eucKrText = iconv.decode(buf, 'euc-kr');
    if (!eucKrText.includes('\ufffd')) {
      return eucKrText;
    }
  } catch (e) {}

  // Fallback to UTF-8
  const utf8Text = buf.toString('utf-8');
  return utf8Text;
}

/**
 * Execute command over SSH and capture raw Binary Buffer
 */
export function execSSHBuffer(conn, command, timeoutMs = 6000, streamRef) {
  return new Promise((resolve, reject) => {
    let timer;
    let stream;
    let isSettled = false;

    function cleanup() {
      if (timer) clearTimeout(timer);
      if (stream) {
        stream.removeAllListeners();
        if (!stream.destroyed) {
          try { stream.close(); } catch (e) {}
        }
      }
    }

    function settle(fn) {
      if (!isSettled) {
        isSettled = true;
        cleanup();
        fn();
      }
    }

    timer = setTimeout(() => {
      settle(() => reject(new Error(`명령어 실행 시간 초과 (${timeoutMs / 1000}초)`)));
    }, timeoutMs);

    conn.exec(command, (err, s) => {
      if (err) return settle(() => reject(err));
      stream = s;
      if (streamRef) streamRef.stream = s;

      const chunks = [];
      let totalBytes = 0;
      const MAX_STREAM_BYTES = 25 * 1024 * 1024; // 25MB ceiling to protect against runaway buffer memory
      stream.on('data', (data) => {
        totalBytes += data.length;
        if (totalBytes > MAX_STREAM_BYTES) {
          try { stream.destroy(); } catch (e) {}
          settle(() => reject(new Error('명령어 출력 크기 초과 (최대 25MB) - 메모리 보호를 위해 중단됨')));
          return;
        }
        chunks.push(data);
      });
      stream.stderr.on('data', () => {}); // Ignore stderr
      stream.on('close', () => {
        const buffer = Buffer.concat(chunks);
        settle(() => resolve({ buffer }));
      });
      stream.on('error', (e) => settle(() => reject(e)));
    });
  });
}

/**
 * Connect to SSH server with guaranteed timeout & legacy algorithm support
 * Delegated to high-performance ssh-pool
 */
function createSSHClient(config) {
  return createRawSSHClient(config);
}

/**
 * Test SSH Connection (Lightweight, pure connection verification with VIP priority)
 */
export async function testSSHConnection(config, options = {}) {
  if (!config.host || !config.username) {
    throw new Error('서버 IP와 계정(Username)을 입력해주세요.');
  }

  const HARD_TIMEOUT_MS = 12000;
  let hardTimer;
  const deadline = new Promise((_, reject) => {
    hardTimer = setTimeout(() =>
      reject(new Error(`SSH 연결 테스트 시간 초과 (${HARD_TIMEOUT_MS / 1000}초) - 서버(${sanitizeHost(config.host)})에 도달할 수 없습니다.`)),
      HARD_TIMEOUT_MS
    );
  });

  let handle;
  try {
    return await Promise.race([deadline, (async () => {
      // testSSHConnection always gets VIP priority to jump ahead of background workers
      handle = await sshPool.acquire(config, { priority: 'vip', timeout: 10000 });
      const { buffer } = await execSSHBuffer(handle.conn, 'uname -a || hostname || echo ok', 4000);
      return { ok: true, message: `SSH 연결 성공 (${buffer.toString('utf-8').trim() || 'OK'})` };
    })()]);
  } catch (err) {
    throw new Error(err.message);
  } finally {
    clearTimeout(hardTimer);
    if (handle) {
      handle.release();
    }
  }
}

/**
 * Helper to fetch a single version of a file directly as raw Buffer
 * Phase 1: Fast direct path check (/view/v/... and /vobs/...)
 * Phase 2: Fallback cleartool setview -exec on primary view only
 */
async function fetchOneVersion(conn, vobSubPath, versionSuffix, candidateViews) {
  const filePath = `${vobSubPath}${versionSuffix}`;
  const envPrefix = 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:/usr/local/bin:/usr/bin:/bin:$PATH;';

  // Phase 1: Fast direct /view paths and direct /vobs path (instant)
  // Supports both regular files (via cat / cleartool cat) and versioned ClearCase directories
  // (via ls -1 "$P/") so directory version changes can be inspected without error.
  const directAttempts = [];
  for (const v of candidateViews) {
    if (v) {
      directAttempts.push({
        cmd: `/bin/sh -c '${envPrefix} P="/view/${v}${filePath}"; if [ -d "$P" ] || [ -d "$P/" ]; then echo "[DIRECTORY: ${vobSubPath}]"; ls -1 "$P/" 2>/dev/null; else cat "$P" 2>/dev/null || cleartool cat "$P" 2>/dev/null; fi'`,
        view: v
      });
    }
  }
  directAttempts.push({
    cmd: `/bin/sh -c '${envPrefix} P="${filePath}"; if [ -d "$P" ] || [ -d "$P/" ]; then echo "[DIRECTORY: ${vobSubPath}]"; ls -1 "$P/" 2>/dev/null; else cat "$P" 2>/dev/null || cleartool cat "$P" 2>/dev/null; fi'`,
    view: candidateViews[0] || 'default'
  });

  const streamRefs1 = directAttempts.map(() => ({ stream: undefined }));
  try {
    const result = await Promise.any(
      directAttempts.map(({ cmd, view }, i) =>
        execSSHBuffer(conn, cmd, 3500, streamRefs1[i]).then((res) => {
          if (res.buffer && res.buffer.length > 0) {
            console.log(`[SSH Diff] Read ${res.buffer.length} bytes via view=${view} path=${filePath}`);
            return { buffer: res.buffer, view };
          }
          throw new Error('empty');
        })
      )
    );
    return result;
  } catch {
    // Phase 1 failed to find file, try fallback Phase 2
  } finally {
    for (const ref of streamRefs1) {
      if (ref.stream && !ref.stream.destroyed) {
        try { ref.stream.close(); } catch (e) {}
      }
    }
  }

  // Phase 2: cleartool setview -exec and csh environment on candidate views
  const fallbackViews = candidateViews.slice(0, 2);
  const fallbackAttempts = [];
  for (const v of fallbackViews) {
    fallbackAttempts.push({
      cmd: `/bin/sh -c '${envPrefix} cleartool setview -exec "if [ -d \\"${filePath}\\" ] || [ -d \\"${filePath}/\\" ]; then echo \\"[DIRECTORY: ${vobSubPath}]\\"; ls -1 \\"${filePath}/\\" 2>/dev/null; else cat \\"${filePath}\\" 2>/dev/null; fi" "${v}" 2>/dev/null'`,
      view: v
    });
    fallbackAttempts.push({
      cmd: `csh -c "setenv DEVCSHRC ~/.cshrc.hyungduk; [ -f ~/.cshrc.hyungduk ] && source ~/.cshrc.hyungduk 2>/dev/null; if ( -d \\"/view/${v}${filePath}\\" ) then; echo \\"[DIRECTORY: ${vobSubPath}]\\"; ls -1 \\"/view/${v}${filePath}/\\"; else; cat \\"/view/${v}${filePath}\\" 2>/dev/null || cat \\"${filePath}\\" 2>/dev/null; endif"`,
      view: v
    });
  }

  const streamRefs2 = fallbackAttempts.map(() => ({ stream: undefined }));
  try {
    const result = await Promise.any(
      fallbackAttempts.map(({ cmd, view }, i) =>
        execSSHBuffer(conn, cmd, 4000, streamRefs2[i]).then((res) => {
          if (res.buffer && res.buffer.length > 0) {
            console.log(`[SSH Diff] Read ${res.buffer.length} bytes via setview=${view} path=${filePath}`);
            return { buffer: res.buffer, view };
          }
          throw new Error('empty');
        })
      )
    );
    return result;
  } catch {
    return { buffer: Buffer.alloc(0), view: candidateViews[0] || 'default' };
  } finally {
    for (const ref of streamRefs2) {
      if (ref.stream && !ref.stream.destroyed) {
        try { ref.stream.close(); } catch (e) {}
      }
    }
  }
}

/**
 * Normalize a configOrServers argument (single config, {servers}, or array) into
 * a filtered, enabled server list. Shared by fetchFileDiffSSH and the new
 * multi-version helpers below so they all accept the same calling conventions.
 */
function normalizeServerList(configOrServers) {
  let servers = [];
  if (Array.isArray(configOrServers)) {
    servers = configOrServers;
  } else if (configOrServers && Array.isArray(configOrServers.servers)) {
    servers = configOrServers.servers;
  } else if (configOrServers && configOrServers.host) {
    servers = [configOrServers, ...(configOrServers.fallbackServers || [])];
  }
  return servers.filter(s => s && s.host && s.enabled !== false);
}

/**
 * Resolve a raw filePath (possibly /view/<tag>/vobs/... or already @@-suffixed)
 * down to its bare vobSubPath (e.g. /vobs/REL/SSW_KTC4_41A/.../UEnc.h) plus the
 * ClearCase branch path (e.g. /main), mirroring the normalization logic embedded
 * in _fetchFileDiffSSHImpl so the version-history/multi-version helpers agree
 * with the existing single-diff path on exactly what "the file" refers to.
 */
function resolveVobSubPath(filePath, checkinLog, config) {
  let branchPath = '/main';
  let detectedViewTag = '';
  let exactVobPathFromLog = '';
  const baseFileName = filePath.split('/').pop() || filePath;

  if (checkinLog) {
    const viewMatch = checkinLog.match(/\/view\/([a-zA-Z0-9_\-\.]+)\/vobs/);
    if (viewMatch) {
      detectedViewTag = viewMatch[1];
    } else {
      const fieldMatch = checkinLog.match(/,([a-zA-Z0-9_\-\.]+_view),/i);
      if (fieldMatch) detectedViewTag = fieldMatch[1];
    }

    const logEntry = findCheckinLogEntry(checkinLog, filePath);
    if (logEntry) {
      exactVobPathFromLog = logEntry.exactVobPath;
      branchPath = logEntry.branchPath;
    }
  }

  let cleanFilePath = exactVobPathFromLog || filePath.replace(/(_|@@)\/.*$/, '');
  let vobSubPath = cleanFilePath;
  if (vobSubPath.startsWith('/view/')) {
    const parts = vobSubPath.split('/');
    if (parts.length >= 4 && parts[3] === 'vobs') {
      if (!detectedViewTag) detectedViewTag = parts[2];
      vobSubPath = '/' + parts.slice(3).join('/');
    }
  } else if (!vobSubPath.startsWith('/vobs/')) {
    vobSubPath = '/vobs/' + vobSubPath.replace(/^\/+/, '');
  }

  // hyungduk_view 로만 시도하도록 단일화하여 불필요한 다중 View 순회 및 수집 지연 방지
  const targetView = (config && config.view) ? config.view : 'hyungduk_view';
  const candidateViews = [targetView];
  const uniqueViews = [targetView];

  return { vobSubPath, branchPath, uniqueViews };
}

/**
 * Same pre-flight view-detection probe used by _fetchFileDiffSSHImpl, factored
 * out so the version-history/multi-version helpers get identical view discovery
 * without duplicating the shell probe script itself.
 */
async function probeEffectiveViews(conn, vobSubPath, uniqueViews) {
  const vobTags = getVobTags(vobSubPath);
  const primaryVobTag = vobTags[0] || '/vobs';
  const parentDir = path.posix.dirname(vobSubPath);

  const startViewParts = uniqueViews.map(v => `cleartool startview "${v}" 2>/dev/null || true`).join('; ');
  const checkViewParts = uniqueViews.map(v => `if [ -e "/view/${v}${vobSubPath}" ] || [ -f "/view/${v}${vobSubPath}" ]; then echo "FOUND_VIEW:${v}"; exit 0; elif [ -d "/view/${v}${parentDir}" ] || [ -d "/view/${v}${primaryVobTag}" ]; then echo "FOUND_VIEW_DIR:${v}"; exit 0; fi`).join('; ');
  const lsvobParts = vobTags.map(tag => `if cleartool lsvob "${tag}" 2>/dev/null | grep -q "${tag}"; then cleartool mount "${tag}" 2>/dev/null || true; echo "LSVOB_FOUND:${tag}"; exit 0; fi`).join('; ');

  const probeCmd = `/bin/sh -c 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:$PATH; ${startViewParts}; ${checkViewParts}; if [ -e "${vobSubPath}" ] || [ -f "${vobSubPath}" ]; then echo "FOUND_DIRECT"; exit 0; fi; ${lsvobParts}; echo "NOT_FOUND_ON_SERVER"; exit 2'`;

  let probeOutput = '';
  try {
    const { buffer } = await execSSHBuffer(conn, probeCmd, 2500);
    probeOutput = buffer.toString('utf8').trim();
  } catch (e) {}

  if (probeOutput.includes('NOT_FOUND_ON_SERVER')) {
    throw new Error(`VOB(${primaryVobTag}) 또는 파일이 서버에 존재하지 않습니다.`);
  }

  let effectiveViews = [...uniqueViews];
  const matchFoundView = probeOutput.match(/FOUND_VIEW(?:_DIR)?:([a-zA-Z0-9_\-\.]+)/);
  if (matchFoundView && matchFoundView[1]) {
    const preferred = matchFoundView[1];
    effectiveViews = [preferred, ...uniqueViews.filter(v => v !== preferred)];
  }
  return effectiveViews;
}

// cleartool's default %Nd format is "YYYYMMDD.HHMMSS" (no separators at
// all) — reformat to the "YYYY-MM-DD" style every other author/date display
// in this app already uses (CR dateSubmitted, checkinLog-derived dates),
// so a version resolved via this live lookup doesn't stick out as a raw
// ClearCase timestamp next to ones resolved via a CR. Falls back to the raw
// string if it doesn't match the expected shape (a site with a customized
// %Nd format, or no date history at all) rather than silently producing "".
function formatLshistoryDate(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})\.\d{6}$/.exec(raw);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw;
}

// Plain ASCII text rather than control-character separators: a prior
// version of this used \x1f/\x1e (ASCII Unit/Record Separator) to delimit
// fields, which is the textbook-correct approach, but the remote shell this
// org's ClearCase hosts actually invoke (a csh-flavored login shell, judging
// by the "stty: standard input: Invalid argument" noise it always emits)
// chokes on raw control bytes embedded in a quoted command string —
// observed failure was the shell reporting "Unmatched '"/"Unmatched \"" and
// the command never running at all. A record marker line plus one field per
// output line survives that shell's quoting untouched, confirmed working
// against the actual ClearCase servers.
// Two forms of the same marker: the SHELL_FORM goes verbatim into the -fmt
// argument text (where "\n" must be the two literal characters backslash-n,
// for cleartool's own format-string parser to turn into a newline — NOT a
// real newline character, which would make this constant inconsistent with
// the %Vn\n%u\n%Nd\n%c literal-backslash-n sequences before it in that same
// argument and apparently confuses cleartool into emitting nothing at all);
// the PARSE_FORM is what that real output actually contains once cleartool
// has expanded its own \n's into real newlines, used to split it back apart.
const LSHISTORY_RECORD_SEP_SHELL = '\\n===RECSEP===\\n';
const LSHISTORY_RECORD_SEP_PARSE = '\n===RECSEP===\n';

/**
 * List every /main/N version ClearCase has recorded for one file, via
 * `cleartool lshistory -fmt "%Vn\n%u\n%Nd\n%c\n===RECSEP===\n"`. Tries each
 * candidate view (same view-detection order as the diff path) until one
 * returns a non-empty result. Used by the "compare N versions side-by-side"
 * feature to offer the user a pickable version list instead of only ever
 * showing N vs N-1, AND by the file-version-chain route to fill in
 * author/view/date for versions that have no attributing CR at all (a
 * checkin with no crdb### in its comment never appears in any CR's
 * checkinLog, so the CR-based attribution path has no way to know it
 * exists) — ClearCase's own history is the only source of truth for those.
 *
 * `%u`/`%Nd` are ClearCase's own checked-in-by user and date; `%c` is the
 * raw comment text, which at this org routinely embeds the ACTUAL
 * ClearCase view tag the checkin ran through (e.g. "dev edited, By
 * /view/ejkwon_view, ...") — more reliable than %u for "who", since %u is
 * often a shared/generic account like "dev" while the view name maps to an
 * individual. viewTag extraction reuses the exact same patterns
 * extractViewTagFromLine in diff-cache.js applies to checkinLog lines, so a
 * version's view comes out identical whether it was resolved via a CR or
 * via this direct history lookup. Each record's first 3 lines are always
 * exactly %Vn/%u/%Nd (none of those can contain a newline); everything from
 * line 4 up to the record marker is treated as the (possibly multi-line)
 * comment, so a comment that itself contains a blank line or wraps can't
 * desync the parser the way a single fixed-field-count split would.
 */
export async function fetchFileVersionHistorySSH(configOrServers, filePath, checkinLog = '', options = {}) {
  const servers = normalizeServerList(configOrServers);
  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }

  const attemptedErrors = [];
  for (let i = 0; i < servers.length; i++) {
    const server = servers[i];
    const serverLabel = server.name ? `${server.name} (${server.host})` : server.host;
    let handle;
    try {
      const { vobSubPath, uniqueViews } = resolveVobSubPath(filePath, checkinLog, server);
      handle = await sshPool.acquire(server, { priority: options.priority || 'normal', timeout: 15000 });
      const conn = handle.conn;
      const effectiveViews = await probeEffectiveViews(conn, vobSubPath, uniqueViews);

      await execSSHBuffer(conn, `/bin/sh -c 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:$PATH; cleartool startview "${effectiveViews[0]}" 2>/dev/null || true'`, 2500);

      const envPrefix = 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:/usr/local/bin:/usr/bin:/bin:$PATH;';
      const fmt = `%Vn\\n%u\\n%Nd\\n%c${LSHISTORY_RECORD_SEP_SHELL}`;
      let versions = [];
      let detail = new Map(); // version number -> { user, date, comment, viewTag }
      for (const v of effectiveViews.length ? effectiveViews : [null]) {
        const target = v ? `/view/${v}${vobSubPath}` : vobSubPath;
        const cmd = `/bin/sh -c '${envPrefix} cleartool lshistory -fmt "${fmt}" "${target}" 2>/dev/null'`;
        const { buffer } = await execSSHBuffer(conn, cmd, 6000);
        const out = buffer.toString('utf8');
        if (!out.trim()) continue;

        versions = [];
        detail = new Map();
        for (const record of out.split(LSHISTORY_RECORD_SEP_PARSE)) {
          if (!record.trim()) continue;
          const lines = record.split('\n');
          const verField = lines[0];
          const user = lines[1];
          const date = lines[2];
          const comment = lines.slice(3).join('\n');
          const m = verField && verField.trim().match(/(\d+)\s*$/);
          if (!m) continue;
          const verNum = parseInt(m[1], 10);
          versions.push(verNum);
          if (!detail.has(verNum)) {
            detail.set(verNum, {
              user: (user || '').trim(),
              date: formatLshistoryDate((date || '').trim()),
              comment: comment.trim(),
              viewTag: extractViewTagFromLine(comment)
            });
          }
        }
        if (versions.length > 0) break;
      }

      if (versions.length === 0) {
        throw new Error(`버전 이력을 찾을 수 없습니다(${vobSubPath}).`);
      }

      versions = Array.from(new Set(versions)).sort((a, b) => a - b);
      return {
        ok: true,
        filePath: vobSubPath,
        versions,
        latestVersion: versions[versions.length - 1],
        details: Object.fromEntries(detail),
        serverHost: server.host,
        serverName: server.name || server.host,
        // Handed back so a caller fetching this same file's content right
        // after (e.g. compareVobs) can skip fetchFileVersionsSSH's own
        // identical view probe via options.effectiveViews.
        effectiveViews
      };
    } catch (err) {
      attemptedErrors.push(`${serverLabel}: ${err.message}`);
    } finally {
      if (handle) { try { handle.release(); } catch (e) {} }
    }
  }

  throw new Error(
    `등록된 ${servers.length}대 ClearCase 서버에서 파일(${filePath})의 버전 이력을 가져오지 못했습니다:\n` +
    attemptedErrors.map(e => `• ${e}`).join('\n')
  );
}

/**
 * Fetch raw content for an ARBITRARY set of version numbers of one file (not
 * just a consecutive N/N-1 pair), so the caller can render e.g. versions
 * 3,4,7,8 — or an entire 0..latest chain — side-by-side in one screen.
 * Reuses fetchOneVersion exactly as _fetchFileDiffSSHImpl does for its
 * two-version case, fetched in batches sized to the pool's per-host
 * connection limit so a file with many versions doesn't request more
 * connections at once than the pool can ever grant, which would otherwise
 * queue and time out before any connection is freed.
 */
export async function fetchFileVersionsSSH(configOrServers, filePath, checkinLog = '', versionNumbers = [], options = {}) {
  // Extension/filename check only (no I/O) — catches binaries BEFORE any SSH
  // connection or `cat` is attempted, so a large .exe/.so never gets read
  // into memory here regardless of which screen requested it. This is the
  // root-cause fix for the nana OOM crash: a VOB with large same-size-looking
  // but actually-changed binaries (bin/Linux_5.14.0_ICC/*.exe, several MB
  // each) was fully `cat`-ed through this path when a user opened its
  // version-history panel, with no binary check at all before this fix.
  if (isBinaryFile(filePath.split('/').pop(), filePath)) {
    throw new Error(`바이너리 파일은 버전 이력을 비교할 수 없습니다: ${filePath}`);
  }
  const servers = normalizeServerList(configOrServers);
  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }
  const uniqueVersions = Array.from(new Set((versionNumbers || []).map(n => parseInt(n, 10)).filter(n => !isNaN(n)))).sort((a, b) => a - b);
  if (uniqueVersions.length === 0) {
    throw new Error('조회할 버전 번호가 없습니다.');
  }

  const attemptedErrors = [];
  for (let i = 0; i < servers.length; i++) {
    const server = servers[i];
    const serverLabel = server.name ? `${server.name} (${server.host})` : server.host;
    try {
      const { vobSubPath, branchPath, uniqueViews } = resolveVobSubPath(filePath, checkinLog, server);

      // A caller that already probed this exact file/server combo (e.g.
      // compareVobs's fetchAttributedSide, right after calling
      // fetchFileVersionHistorySSH for the same file) can pass its result
      // here to skip this second, identical probe+startview round-trip —
      // the view never changes between the two calls for the same file, so
      // redoing it just doubles SSH round-trips for no new information.
      // Only trusted for the FIRST server tried (i === 0): the passed-in
      // value was resolved against whichever server fetchFileVersionHistorySSH
      // happened to succeed on, which for a healthy primary server is this
      // same one — but if this loop has fallen through to a different
      // (fallback) server, that view may not apply there, so re-probe fresh.
      let effectiveViews = i === 0 ? options.effectiveViews : null;
      if (!effectiveViews) {
        // Probe on its own connection, released immediately — holding it through
        // the version fetches below would burn one of the pool's few slots for
        // no reason and make the queueing math below worse.
        const probeHandle = await sshPool.acquire(server, { priority: options.priority || 'normal', timeout: 15000 });
        try {
          effectiveViews = await probeEffectiveViews(probeHandle.conn, vobSubPath, uniqueViews);
          await execSSHBuffer(probeHandle.conn, `/bin/sh -c 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:$PATH; cleartool startview "${effectiveViews[0]}" 2>/dev/null || true'`, 2500);
        } finally {
          try { probeHandle.release(); } catch (e) {}
        }
      }

      // Fetch versions in batches sized to the pool's actual per-host capacity
      // instead of requesting one connection per version up front — requesting
      // more than maxPerHost at once just queues the excess behind connections
      // that this same call is holding, and can time out well before any of
      // them are freed. Each connection is released as soon as ITS OWN fetch
      // finishes rather than held until the whole batch completes, so later
      // batches (and other concurrent requests) get it back sooner.
      const batchSize = Math.max(1, sshPool.maxPerHost || 3);
      const results = [];
      for (let start = 0; start < uniqueVersions.length; start += batchSize) {
        const batch = uniqueVersions.slice(start, start + batchSize);
        const batchResults = await Promise.all(
          batch.map(async versionNum => {
            const suffix = `@@${branchPath}/${versionNum}`;
            const handle = await sshPool.acquire(server, { priority: options.priority || 'normal', timeout: 15000 });
            try {
              const res = await fetchOneVersion(handle.conn, vobSubPath, suffix, effectiveViews);
              const decoded = smartDecode(res.buffer);
              return {
                version: versionNum,
                versionSuffix: suffix,
                content: decoded,
                base64: res.buffer.toString('base64'),
                byteLength: res.buffer.length,
                isDirectory: decoded.includes('[DIRECTORY:')
              };
            } finally {
              try { handle.release(); } catch (e) {}
            }
          })
        );
        results.push(...batchResults);
      }

      const anyContent = results.some(r => r.byteLength > 0);
      if (!anyContent) {
        throw new Error(`요청한 버전(${uniqueVersions.join(', ')})의 소스를 읽지 못했습니다(${vobSubPath}).`);
      }

      return {
        ok: true,
        filePath: vobSubPath,
        fileName: vobSubPath.split('/').pop() || vobSubPath,
        branchPath,
        results,
        serverHost: server.host,
        serverName: server.name || server.host
      };
    } catch (err) {
      attemptedErrors.push(`${serverLabel}: ${err.message}`);
    }
  }

  throw new Error(
    `등록된 ${servers.length}대 ClearCase 서버에서 파일(${filePath})의 버전(${uniqueVersions.join(', ')})을 가져오지 못했습니다:\n` +
    attemptedErrors.map(e => `• ${e}`).join('\n')
  );
}

/**
 * Fetch Line-by-Line Diff for ClearCase Element with Multi-Server Auto-Fallback
 * (VOB Affinity Learning + Fast Shell Pre-Flight Probe + Dynamic Fast Failover Across Servers)
 */
export async function fetchFileDiffSSH(configOrServers, filePath, checkinLog = '', options = {}) {
  // Same binary short-circuit as fetchFileVersionsSSH — catch it before any
  // server is even contacted.
  if (isBinaryFile(filePath.split('/').pop(), filePath)) {
    throw new Error(`바이너리 파일은 diff를 비교할 수 없습니다: ${filePath}`);
  }
  let servers = [];
  if (Array.isArray(configOrServers)) {
    servers = configOrServers;
  } else if (configOrServers && Array.isArray(configOrServers.servers)) {
    servers = configOrServers.servers;
  } else if (configOrServers && configOrServers.host) {
    servers = [configOrServers, ...(configOrServers.fallbackServers || [])];
  }

  // Filter valid & enabled servers
  servers = servers.filter(s => s && s.host && s.enabled !== false);

  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }

  // Extract VOB key and reorder servers so affinity server is probed first
  const vobKey = extractVobKey(filePath);
  if (vobKey && servers.length > 1) {
    const preferredHost = vobServerAffinity.get(vobKey);
    const now = Date.now();
    servers.sort((a, b) => {
      // 1. Preferred affinity host comes first
      if (preferredHost) {
        if (a.host === preferredHost) return -1;
        if (b.host === preferredHost) return 1;
      }
      // 2. Servers known NOT to have this VOB are pushed to the end
      const aMissing = serverMissingVobCache.has(`${a.host}:${vobKey}`) && (now - serverMissingVobCache.get(`${a.host}:${vobKey}`) < MISSING_VOB_TTL_MS);
      const bMissing = serverMissingVobCache.has(`${b.host}:${vobKey}`) && (now - serverMissingVobCache.get(`${b.host}:${vobKey}`) < MISSING_VOB_TTL_MS);
      if (aMissing && !bMissing) return 1;
      if (!aMissing && bMissing) return -1;
      return 0;
    });
  }

  const attemptedErrors = [];

  for (let i = 0; i < servers.length; i++) {
    const server = servers[i];
    const serverLabel = server.name ? `${server.name} (${server.host})` : server.host;

    try {
      console.log(`[ClearCase Multi-Server] (${i + 1}/${servers.length}) Searching file ${filePath} on ${serverLabel}...`);
      const isSingle = servers.length === 1;
      const result = await _fetchFileDiffFromSingleServer(server, filePath, checkinLog, isSingle, options);
      if (result && result.ok) {
        if (vobKey) {
          markVobServerAffinity(vobKey, server.host);
        }
        if (i > 0) {
          console.log(`[ClearCase Multi-Server] 🎉 Successfully found file ${filePath} on fallback server ${serverLabel}!`);
        }
        return {
          ...result,
          serverHost: server.host,
          serverName: server.name || server.host,
          searchedServersCount: servers.length,
          foundServerIndex: i
        };
      }
    } catch (err) {
      console.warn(`[ClearCase Multi-Server] Server ${serverLabel} attempt failed: ${err.message}`);
      attemptedErrors.push(`${serverLabel}: ${err.message}`);
      if (vobKey) {
        markServerMissingVob(server.host, vobKey);
      }
    }
  }

  // If no server was able to provide the file:
  throw new Error(
    `등록된 ${servers.length}대 ClearCase 서버에서 소스 파일(${filePath})을 찾지 못했습니다:\n` +
    attemptedErrors.map(e => `• ${e}`).join('\n')
  );
}

async function _fetchFileDiffFromSingleServer(config, filePath, checkinLog = '', isSingleServer = false, options = {}) {
  if (!config.host || !config.username) {
    throw new Error(`ClearCase SSH 서버 설정(IP/계정)이 필요합니다: ${config.host || 'IP미설정'}`);
  }

  // Dynamic deadline: single server gets 15s; multi-server probe gets 7s for fast fallback
  const HARD_TIMEOUT_MS = isSingleServer ? 15000 : 7000;
  let hardTimer;
  const hardDeadline = new Promise((_, reject) => {
    hardTimer = setTimeout(() => {
      reject(new Error(`파일 비교 시간 초과 (${HARD_TIMEOUT_MS / 1000}초) — SSH 서버(${config.host}) 응답 없음 또는 ClearCase view 접근 불가`));
    }, HARD_TIMEOUT_MS);
  });

  try {
    return await Promise.race([hardDeadline, _fetchFileDiffSSHImpl(config, filePath, checkinLog, options)]);
  } finally {
    clearTimeout(hardTimer);
  }
}

async function _fetchFileDiffSSHImpl(config, filePath, checkinLog = '', options = {}) {
  const priority = options.priority || 'normal';

  // 1. Calculate predecessor version and current version
  let currentVersion = '1';
  let predVersion = '0';
  let branchPath = '/main';
  let detectedViewTag = '';
  let exactVobPathFromLog = '';

  const baseFileName = filePath.split('/').pop() || filePath;

  // Parse checkinLog if available
  if (checkinLog) {
    const viewMatch = checkinLog.match(/\/view\/([a-zA-Z0-9_\-\.]+)\/vobs/);
    if (viewMatch) {
      detectedViewTag = viewMatch[1];
    } else {
      const fieldMatch = checkinLog.match(/,([a-zA-Z0-9_\-\.]+_view),/i);
      if (fieldMatch) detectedViewTag = fieldMatch[1];
    }

    const logEntry = findCheckinLogEntry(checkinLog, filePath);
    if (logEntry) {
      exactVobPathFromLog = logEntry.exactVobPath;
      branchPath = logEntry.branchPath;
      currentVersion = String(logEntry.verNum);
      predVersion = String(Math.max(0, logEntry.verNum - 1));
    }
  }

  // Normalize vobSubPath
  let cleanFilePath = exactVobPathFromLog || filePath.replace(/(_|@@)\/.*$/, '');
  let vobSubPath = cleanFilePath;
  if (vobSubPath.startsWith('/view/')) {
    const parts = vobSubPath.split('/');
    if (parts.length >= 4 && parts[3] === 'vobs') {
      if (!detectedViewTag) detectedViewTag = parts[2];
      vobSubPath = '/' + parts.slice(3).join('/');
    }
  } else if (!vobSubPath.startsWith('/vobs/')) {
    vobSubPath = '/vobs/' + vobSubPath.replace(/^\/+/, '');
  }

  const prevSuffix = `@@${branchPath}/${predVersion}`;
  const currSuffix = `@@${branchPath}/${currentVersion}`;

  // Check LRU In-Memory Cache (0ms Instant Return)
  const cacheKey = getCacheKey(config.host, vobSubPath, prevSuffix, currSuffix);
  if (diffCache.has(cacheKey)) {
    console.log(`[SSH Diff Cache HIT] ${cacheKey} (0ms)`);
    // Map iterates in insertion order, so re-insert on hit to mark this
    // entry as most-recently-used — otherwise eviction below is plain
    // FIFO and frequently-viewed diffs get evicted just as fast as one-offs.
    const hit = diffCache.get(cacheKey);
    diffCache.delete(cacheKey);
    diffCache.set(cacheKey, hit);
    return hit;
  }

  // Ordered candidate views: hyungduk_view 로만 시도하여 수집 시간 단축
  const targetView = (config && config.view) ? config.view : 'hyungduk_view';
  const candidateViews = [targetView];
  const uniqueViews = [targetView];

  let handle1;
  try {
    const t0 = Date.now();
    handle1 = await sshPool.acquire(config, { priority, timeout: 15000 });
    const conn = handle1.conn;

    // Fast Pre-Flight Check: Verify if file, directory or VOB is present on this server
    // Once verified in this session, bypass the heavy 2.5s probeCmd and startview to maximize throughput.
    const viewCacheKey = `${config.host}:${targetView}`;
    let effectiveViews = [...uniqueViews];

    if (!startedViewsOnHost.has(viewCacheKey)) {
      const vobTags = getVobTags(vobSubPath);
      const primaryVobTag = vobTags[0] || '/vobs';
      const parentDir = path.posix.dirname(vobSubPath);

      const startViewParts = uniqueViews.map(v => `cleartool startview "${v}" 2>/dev/null || true`).join('; ');
      const checkViewParts = uniqueViews.map(v => `if [ -e "/view/${v}${vobSubPath}" ] || [ -f "/view/${v}${vobSubPath}" ]; then echo "FOUND_VIEW:${v}"; exit 0; elif [ -d "/view/${v}${parentDir}" ] || [ -d "/view/${v}${primaryVobTag}" ]; then echo "FOUND_VIEW_DIR:${v}"; exit 0; fi`).join('; ');
      const lsvobParts = vobTags.map(tag => `if cleartool lsvob "${tag}" 2>/dev/null | grep -q "${tag}"; then cleartool mount "${tag}" 2>/dev/null || true; echo "LSVOB_FOUND:${tag}"; exit 0; fi`).join('; ');

      const probeCmd = `/bin/sh -c 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:$PATH; ${startViewParts}; ${checkViewParts}; if [ -e "${vobSubPath}" ] || [ -f "${vobSubPath}" ]; then echo "FOUND_DIRECT"; exit 0; fi; ${lsvobParts}; echo "NOT_FOUND_ON_SERVER"; exit 2'`;

      let probeOutput = '';
      try {
        const { buffer } = await execSSHBuffer(conn, probeCmd, 2500);
        probeOutput = buffer.toString('utf8').trim();
      } catch (e) {}

      if (probeOutput.includes('NOT_FOUND_ON_SERVER')) {
        throw new Error(`VOB(${primaryVobTag}) 또는 파일이 서버(${config.host})에 존재하지 않습니다.`);
      }

      const matchFoundView = probeOutput.match(/FOUND_VIEW(?:_DIR)?:([a-zA-Z0-9_\-\.]+)/);
      if (matchFoundView && matchFoundView[1]) {
        const preferred = matchFoundView[1];
        effectiveViews = [preferred, ...uniqueViews.filter(v => v !== preferred)];
      }

      // Ensure primary view is started in /bin/sh
      await execSSHBuffer(conn, `/bin/sh -c 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:$PATH; cleartool startview "${effectiveViews[0]}" 2>/dev/null || true'`, 2500);
      startedViewsOnHost.add(viewCacheKey);
    }

    // 2. Fetch current and previous versions in parallel over single multiplexed SSH connection.
    // SSH2 connections natively support multiplexed parallel exec channels over a single socket,
    // requiring strictly 1 pooled connection per worker and eliminating connection pool deadlock.
    const needOld = predVersion !== '0';
    const [newRes, oldRes] = await Promise.all([
      fetchOneVersion(conn, vobSubPath, currSuffix, effectiveViews),
      needOld
        ? fetchOneVersion(conn, vobSubPath, prevSuffix, effectiveViews)
        : Promise.resolve({ buffer: Buffer.alloc(0), view: effectiveViews[0] })
    ]);

    const newBuf = newRes.buffer;
    const oldBuf = oldRes.buffer;
    const foundView = newRes.view || effectiveViews[0] || 'hyungduk_view';

    // 3. Smart decode text
    const oldText = predVersion === '0' ? '' : smartDecode(oldBuf);
    const newText = smartDecode(newBuf);
    const isDirectory = oldText.includes('[DIRECTORY:') || newText.includes('[DIRECTORY:');

    // For background worker indexing, omit base64 encoding to prevent huge V8 memory pressure
    const isBackground = priority === 'background';
    const oldBase64 = isBackground ? '' : oldBuf.toString('base64');
    const newBase64 = isBackground ? '' : newBuf.toString('base64');

    const elapsed = Date.now() - t0;
    console.log(`[SSH Diff] Stream Result (${elapsed}ms): view=${foundView}, old=${oldBuf.length} bytes (${oldText.split('\n').length} lines), new=${newBuf.length} bytes (${newText.split('\n').length} lines)`);

    // 4. Check if file was completely unfound
    if (!oldText && !newText) {
      startedViewsOnHost.delete(`${config.host}:${targetView}`);
      throw new Error(
        `SSH 서버(${config.host}) 연결은 성공했으나, ClearCase 소스 파일(${vobSubPath}${currSuffix})을 읽지 못했습니다.\n` +
        `시도한 View: [${uniqueViews.join(', ')}]\n` +
        `서버 터미널에서 cleartool startview ${foundView} 실행 여부 및 파일 경로를 확인해주세요.`
      );
    }

    // 5. Compute Structured Patch & Unified Diff
    const fileName = vobSubPath.split('/').pop() || vobSubPath;
    const hasChanges = oldText !== newText;
    let patch = null;
    let unifiedDiffText = '';

    if (hasChanges) {
      const MAX_DIFF_BYTES = 512 * 1024; // Protect event loop from quadratic Myers diff on huge files
      if (oldText.length > MAX_DIFF_BYTES || newText.length > MAX_DIFF_BYTES) {
        const maxSizeKb = Math.round(Math.max(oldText.length, newText.length) / 1024);
        unifiedDiffText = `--- ${fileName}${prevSuffix}\n+++ ${fileName}${currSuffix}\n@@ -1,1 +1,1 @@\n... [대용량 파일 (${maxSizeKb}KB): 메모리 및 성능 보호를 위해 diff 계산이 생략되었습니다] ...`;
        if (!isBackground) {
          patch = {
            oldHeader: fileName + prevSuffix,
            newHeader: fileName + currSuffix,
            hunks: []
          };
        }
      } else {
        // Background indexing only needs unifiedDiffText, skip heavy structured patch
        if (!isBackground) {
          patch = diff.structuredPatch(
            fileName,
            fileName,
            oldText,
            newText,
            prevSuffix,
            currSuffix,
            { context: 3 }
          );
        }
        unifiedDiffText = diff.createTwoFilesPatch(
          fileName,
          fileName,
          oldText,
          newText,
          prevSuffix,
          currSuffix,
          { context: 3 }
        );
      }
    }

    // Compute friendly CLI vimdiff command
    const cliOldPath = `${vobSubPath}${prevSuffix}`;
    const cliNewPath = `${vobSubPath}${currSuffix}`;
    const vimdiffCommand = `vimdiff ${cliOldPath} ${cliNewPath}`;

    const finalResult = {
      ok: true,
      filePath: vobSubPath,
      fileName,
      isDirectory,
      prevVersion: prevSuffix,
      currVersion: currSuffix,
      prevVersionPath: cliOldPath,
      currVersionPath: cliNewPath,
      vimdiffCommand,
      oldBase64,
      newBase64,
      oldContent: oldText,
      newContent: newText,
      patch,
      unifiedDiff: unifiedDiffText,
      hasChanges
    };

    // Save to LRU In-Memory Cache for interactive user UI only
    // Background indexing workers save directly to disk JSON; caching in RAM causes severe memory starvation
    if (!isBackground) {
      if (diffCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = diffCache.keys().next().value;
        diffCache.delete(firstKey);
      }
      diffCache.set(cacheKey, finalResult);
    }

    return finalResult;
  } catch (err) {
    console.error('[SSH Diff Error]', err.message);
    throw new Error(err.message);
  } finally {
    // Release connection back to warm pool (0 socket destruction)
    if (handle1) {
      try { handle1.release(); } catch (e) {}
    }
  }
}

/**
 * Lists every regular file under one VOB with its size + mtime in a SINGLE
 * SSH round-trip, using the OS `find -printf` (not `cleartool find`, which
 * measured about the same wall-clock but adds ClearCase's own metadata
 * lookups per entry for no benefit here — plain `find` walking the MVFS
 * mount is equally complete for a already-mounted/started view). Measured
 * against a real 18.9k-file VOB: ~13-15s for the whole listing, vs. 64s+ for
 * naively running `ls` per file (one process fork per file dominates that
 * approach's cost) — so this is what makes the full-VOB compare ("코드 비교")
 * even feasible: without size+mtime up front, telling apart "actually
 * changed" from "identical" would require fetching full content for every
 * file on both sides.
 *
 * Returned sizes/mtimes are used purely as a cheap pre-filter (see
 * compareVobsFull in diff-cache.js): a size mismatch proves the files
 * differ without ever reading content, and a size+mtime match across two
 * full-VOB scans of the SAME vob is used to skip re-fetching content for
 * files unchanged since the last compare (cached by compareVobsFull).
 */
export async function fetchVobFileListingSSH(configOrServers, vobName, options = {}) {
  const servers = normalizeServerList(configOrServers);
  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }

  const attemptedErrors = [];
  for (let i = 0; i < servers.length; i++) {
    const server = servers[i];
    const serverLabel = server.name ? `${server.name} (${server.host})` : server.host;
    let handle;
    try {
      const targetView = server.view || 'hyungduk_view';
      handle = await sshPool.acquire(server, { priority: options.priority || 'background', timeout: 15000 });
      const conn = handle.conn;

      const envPrefix = 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:/usr/local/bin:/usr/bin:/bin:$PATH;';
      await execSSHBuffer(conn, `/bin/sh -c '${envPrefix} cleartool startview "${targetView}" 2>/dev/null || true'`, 5000);

      // vobName may be either a bare name ("SSW_KTC4_41A") or already a full
      // tag ("/vobs/REL/SSW_KTC4_41A") — resolve it via lsvob's own listing
      // (parsed here in JS, not awk, since `cleartool lsvob`'s field layout —
      // "* /vobs/CAT/NAME /net/.../x.vbs public" — has a variable leading
      // "*"/"." column depending on mount state) rather than guessing the
      // category.
      const lsvobCmd = `/bin/sh -c '${envPrefix} cleartool lsvob 2>/dev/null'`;
      let realVobPath = '';
      try {
        const { buffer } = await execSSHBuffer(conn, lsvobCmd, 8000);
        const lsvobOut = buffer.toString('utf8');
        for (const line of lsvobOut.split('\n')) {
          const m = line.match(/(\/vobs\/[^\s]+)/);
          if (m && (m[1] === `/vobs/${vobName.replace(/^\/vobs\//, '')}` || m[1].endsWith(`/${vobName}`))) {
            realVobPath = m[1];
            break;
          }
        }
      } catch (_) {}

      const vobViewPath = realVobPath
        ? `/view/${targetView}${realVobPath}`
        : `/view/${targetView}/vobs/REL/${vobName}`;

      const listCmd = `/bin/sh -c '${envPrefix} find "${vobViewPath}" -type f -printf "%p|%s|%T@\\n" 2>/dev/null'`;
      const { buffer } = await execSSHBuffer(conn, listCmd, Math.max(60000, options.timeoutMs || 90000));
      const out = buffer.toString('utf8');
      if (!out.trim()) {
        throw new Error(`VOB(${vobName})에서 파일 목록을 가져오지 못했습니다 (경로: ${vobViewPath}).`);
      }

      const files = new Map(); // relativePath (within VOB root) -> { size, mtime, absolutePath }
      for (const line of out.split('\n')) {
        if (!line) continue;
        const idx2 = line.lastIndexOf('|');
        const idx1 = line.lastIndexOf('|', idx2 - 1);
        if (idx1 === -1 || idx2 === -1) continue;
        const absolutePath = line.slice(0, idx1);
        const size = parseInt(line.slice(idx1 + 1, idx2), 10);
        const mtime = parseFloat(line.slice(idx2 + 1));
        if (isNaN(size)) continue;
        // relativePath is everything after /view/<tag>/vobs/<category>/<vobName>/
        const afterVob = absolutePath.startsWith(vobViewPath + '/') ? absolutePath.slice(vobViewPath.length + 1) : null;
        if (!afterVob) continue;
        files.set(afterVob, { size, mtime: isNaN(mtime) ? null : mtime, absolutePath });
      }

      return {
        ok: true,
        vobName,
        vobPath: vobViewPath,
        fileCount: files.size,
        files,
        serverHost: server.host,
        serverName: server.name || server.host
      };
    } catch (err) {
      attemptedErrors.push(`${serverLabel}: ${err.message}`);
    } finally {
      if (handle) { try { handle.release(); } catch (e) {} }
    }
  }

  throw new Error(
    `등록된 ${servers.length}대 ClearCase 서버에서 VOB(${vobName})의 파일 목록을 가져오지 못했습니다:\n` +
    attemptedErrors.map(e => `• ${e}`).join('\n')
  );
}

/**
 * Reads one file's current LIVE content (whatever is checked out in the
 * view right now — no @@/branch/N version suffix) given the exact absolute
 * view path that fetchVobFileListingSSH already resolved. Used by
 * compareVobsFull, which already has that absolute path per file from the
 * listing step and has no checkinLog to resolve a version suffix from
 * (unlike compareVobs, which always has a CR behind every file it looks at).
 *
 * preferredHost, when given, is tried FIRST — compareVobsFull passes the
 * host that fetchVobFileListingSSH's own listing for this VOB actually
 * succeeded on, since that's already proof this VOB (and so this file) is
 * mounted there. Without this, every file would probe servers in the
 * caller's default order and hit "not a registered VOB tag" on every host
 * that doesn't carry this particular VOB before ever reaching the one that
 * does — confirmed: SSW_KTC4_50A exists only on ATLAS (192.168.191.11), not
 * ARENA (172.16.70.5), so trying ARENA first for every one of its ~18k
 * files silently read back empty content and made every file look
 * "different" even when truly identical.
 */
export async function readLiveFileContentSSH(configOrServers, absolutePath, preferredHost = null) {
  let servers = normalizeServerList(configOrServers);
  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }
  if (preferredHost) {
    servers = [...servers].sort((a, b) => (a.host === preferredHost ? -1 : 0) - (b.host === preferredHost ? -1 : 0));
  }

  const envPrefix = 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:/usr/local/bin:/usr/bin:/bin:$PATH;';
  const attemptedErrors = [];
  for (const server of servers) {
    let handle;
    try {
      handle = await sshPool.acquire(server, { priority: 'normal', timeout: 15000 });
      const cmd = `/bin/sh -c '${envPrefix} cat "${absolutePath}" 2>&1'`;
      const { buffer } = await execSSHBuffer(handle.conn, cmd, 10000);
      const text = smartDecode(buffer);
      // cat's own error text ("No such file or directory", "not a registered
      // VOB tag") lands in this same stdout+stderr buffer — treat it as a
      // miss on this server and fall through to the next one rather than
      // returning it as if it were real file content.
      if (text.includes('No such file or directory') || text.includes('not a registered VOB tag')) {
        attemptedErrors.push(`${server.host}: ${text.trim().slice(0, 200)}`);
        continue;
      }
      return text;
    } catch (err) {
      attemptedErrors.push(`${server.host}: ${err.message}`);
    } finally {
      if (handle) { try { handle.release(); } catch (e) {} }
    }
  }
  throw new Error(`파일(${absolutePath})을 어느 서버에서도 읽지 못했습니다:\n` + attemptedErrors.map(e => `• ${e}`).join('\n'));
}

/**
 * Reads many files' current LIVE content in ONE SSH round-trip per server,
 * instead of readLiveFileContentSSH's one-exec-per-file. compareVobsFull can
 * end up calling readLiveFileContentSSH for thousands of same-size files
 * across a large VOB pair, and even with the connection pool reusing TCP/SSH
 * sessions, each file still pays for its own exec channel open + command
 * dispatch + stream teardown — that per-file fixed cost is what this
 * collapses into a single exec that base64-encodes every file in the batch
 * back-to-back, each wrapped in BEGIN/END markers carrying its index, so the
 * output can be split back apart losslessly (base64 has no raw delimiter
 * collision risk, unlike concatenating raw file bytes with a text marker).
 *
 * Returns a Map<absolutePath, string|null> — null for any path that failed
 * ("No such file" or VOB-not-mounted-here), exactly like
 * readLiveFileContentSSH's per-file failure handling, so a batch member
 * missing on this host can fall through to retry on the next preferredHost
 * without aborting the whole batch's other members.
 */
export async function readLiveFileContentsBatchSSH(configOrServers, absolutePaths, preferredHost = null) {
  const result = new Map();
  if (absolutePaths.length === 0) return result;

  let servers = normalizeServerList(configOrServers);
  if (servers.length === 0) {
    throw new Error('설정된 유효한 ClearCase SSH 서버가 없습니다.');
  }
  if (preferredHost) {
    servers = [...servers].sort((a, b) => (a.host === preferredHost ? -1 : 0) - (b.host === preferredHost ? -1 : 0));
  }

  const envPrefix = 'export PATH=/usr/atria/bin:/opt/rational/clearcase/bin:/usr/local/bin:/usr/bin:/bin:$PATH;';
  let remaining = absolutePaths.slice();
  const attemptedErrors = [];

  for (const server of servers) {
    if (remaining.length === 0) break;
    let handle;
    try {
      handle = await sshPool.acquire(server, { priority: 'normal', timeout: 15000 });
      // Each file prints a BEGIN marker with its own index, its base64 body
      // (independent of whether cat/base64 succeeded — a missing file just
      // yields an error line instead of base64), then an END marker. The END
      // marker matters: a legitimately empty file (0 bytes — real data seen
      // in this VOB) produces an EMPTY base64 body, and without an explicit
      // terminator that's indistinguishable from "the BEGIN marker for the
      // next file was never reached" (a true miss) — both would otherwise
      // just look like "nothing between this marker and the next one."
      const script = remaining
        .map((p, i) => `echo "===BEGIN:${i}==="; base64 "${p}" 2>&1; echo "===END:${i}==="`)
        .join('; ');
      const cmd = `/bin/sh -c '${envPrefix} ${script}'`;
      const { buffer } = await execSSHBuffer(handle.conn, cmd, Math.max(20000, remaining.length * 400));
      const out = buffer.toString('utf8');

      const stillMissing = [];
      for (let idx = 0; idx < remaining.length; idx++) {
        const absolutePath = remaining[idx];
        const beginTag = `===BEGIN:${idx}===`;
        const endTag = `===END:${idx}===`;
        const beginPos = out.indexOf(beginTag);
        const endPos = beginPos === -1 ? -1 : out.indexOf(endTag, beginPos + beginTag.length);
        if (beginPos === -1 || endPos === -1) {
          // Marker pair never completed for this index — the exec likely
          // errored/timed out partway through the batch, not a per-file miss.
          stillMissing.push(absolutePath);
          continue;
        }
        const body = out.slice(beginPos + beginTag.length, endPos).replace(/^\n+|\n+$/g, '');
        if (/No such file or directory|not a registered VOB tag/.test(body)) {
          stillMissing.push(absolutePath);
          continue;
        }
        if (body === '') {
          // Real empty file (0 bytes) — not a miss.
          result.set(absolutePath, '');
          continue;
        }
        try {
          result.set(absolutePath, smartDecode(Buffer.from(body, 'base64')));
        } catch (e) {
          stillMissing.push(absolutePath);
        }
      }
      remaining = stillMissing;
    } catch (err) {
      attemptedErrors.push(`${server.host}: ${err.message}`);
    } finally {
      if (handle) { try { handle.release(); } catch (e) {} }
    }
  }

  // Anything never resolved on any server is reported as a miss (null) —
  // same contract as a thrown/caught per-file failure in the non-batch path,
  // left to the caller (compareVobsFull) to record under filesSkipped.
  for (const p of remaining) result.set(p, null);
  return result;
}
