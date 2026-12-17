import fs from 'fs';
import path from 'path';
import https from 'https';
import { DATA_DIR } from './paths.js';

// GitHub-backed issue board: the app itself stores nothing except this one
// file (the PAT), so "real data lives in GitHub" per the user's request —
// every list/create/comment call below is a live proxy to the GitHub REST
// API, never a local cache of issue content.
const TOKEN_FILE = path.join(DATA_DIR, 'github_issue_board.json');
const REPO_OWNER = 'HyungdukSeo';
const REPO_NAME = 'E-sim';
const API_HOST = 'api.github.com';

// Status labels <-> the 4 states the user asked for. The label is the
// single source of truth (set by the maintainer on github.com); the app
// only ever reads it back, never writes/changes it itself, so there is no
// risk of the app silently overriding a maintainer's status choice.
export const STATUS_LABELS = ['status:미수정', 'status:수정완료-미반영', 'status:수정불가', 'status:반영완료'];
const DEFAULT_STATUS_LABEL = 'status:미수정';

function statusFromLabels(labels) {
  const names = (labels || []).map(l => (typeof l === 'string' ? l : l.name));
  const found = STATUS_LABELS.find(s => names.includes(s));
  return found || '상태 없음';
}

// Strips all whitespace, including embedded/interior newlines a paste can
// leave behind (not just leading/trailing, which .trim() alone would miss) —
// an HTTP header value containing a raw \n triggers Node's
// "Invalid character in header content" error on every API call.
function sanitizeToken(token) {
  return String(token || '').replace(/\s+/g, '');
}

function loadToken() {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const raw = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
      return sanitizeToken(raw.token) || null;
    }
  } catch (e) {
    console.warn('[IssueBoard] Error loading token file:', e.message);
  }
  return null;
}

export function saveIssueBoardToken(token) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token: sanitizeToken(token) }, null, 2), 'utf8');
}

export function hasIssueBoardToken() {
  const t = loadToken();
  return !!(t && t.trim());
}

// Thin wrapper around the GitHub REST API over plain https — avoids adding
// a new dependency (axios is already used elsewhere in server/, but a
// one-off octokit/axios-for-github dependency isn't worth it for ~4 call
// shapes we need: list issues, create issue, list comments, create comment).
function githubRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const token = loadToken();
    if (!token) {
      reject(new Error('GitHub 토큰이 설정되지 않았습니다. 설정에서 먼저 등록해주세요.'));
      return;
    }
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        host: API_HOST,
        path: apiPath,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'mantis-cr-hub-issue-board',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
        },
        timeout: 15000
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (e) {}
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(json);
          } else {
            const msg = json?.message || `GitHub API 오류 (HTTP ${res.statusCode})`;
            reject(new Error(msg));
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); reject(new Error('GitHub API 요청 시간 초과')); });
    req.on('error', err => reject(new Error(`GitHub API 연결 실패: ${err.message}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

export async function listIssues() {
  // state=all so resolved items ("반영완료"/"수정불가", typically closed on
  // GitHub once settled) still show up in the board instead of disappearing.
  const issues = await githubRequest('GET', `/repos/${REPO_OWNER}/${REPO_NAME}/issues?state=all&per_page=100&sort=created&direction=desc`);
  return (issues || [])
    // The issues endpoint also returns pull requests (GitHub's API quirk) —
    // exclude those since this board is issue-only.
    .filter(i => !i.pull_request)
    .map(i => ({
      number: i.number,
      title: i.title,
      body: i.body || '',
      state: i.state,
      status: statusFromLabels(i.labels),
      createdAt: i.created_at,
      updatedAt: i.updated_at,
      commentCount: i.comments,
      htmlUrl: i.html_url
    }));
}

export async function createIssue(title, body) {
  if (!title || !title.trim()) {
    throw new Error('제목을 입력해주세요.');
  }
  const created = await githubRequest('POST', `/repos/${REPO_OWNER}/${REPO_NAME}/issues`, {
    title: title.trim(),
    body: body || '',
    labels: [DEFAULT_STATUS_LABEL]
  });
  return {
    number: created.number,
    title: created.title,
    body: created.body || '',
    state: created.state,
    status: statusFromLabels(created.labels),
    createdAt: created.created_at,
    updatedAt: created.updated_at,
    commentCount: created.comments,
    htmlUrl: created.html_url
  };
}

export async function listComments(issueNumber) {
  const comments = await githubRequest('GET', `/repos/${REPO_OWNER}/${REPO_NAME}/issues/${issueNumber}/comments?per_page=100`);
  return (comments || []).map(c => ({
    id: c.id,
    author: c.user?.login || '알 수 없음',
    authorAvatar: c.user?.avatar_url || null,
    body: c.body || '',
    createdAt: c.created_at
  }));
}
