import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  MessageSquareText,
  Plus,
  Loader2,
  AlertCircle,
  ExternalLink,
  ChevronLeft,
  User,
  Clock,
  KeyRound
} from 'lucide-react';
import {
  fetchIssueBoardConfig,
  saveIssueBoardToken,
  fetchIssueBoardIssues,
  createIssueBoardIssue,
  fetchIssueBoardComments,
  IssueBoardItem,
  IssueBoardComment
} from '../services/api';

interface IssueBoardModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// nana (the web deployment) and its relay server sit on an internet-isolated
// internal network with DNS disabled, so they can never reach api.github.com —
// only the Mac app (Electron, running on a developer's own internet-connected
// PC) can use the issue board. Electron's default user agent always includes
// an "Electron/" token, so this is a reliable runtime check without needing a
// preload-exposed API (none is currently wired up).
const isElectronApp = typeof navigator !== 'undefined' && /Electron\//.test(navigator.userAgent);

// Status label -> badge color. Mirrors the 4 labels server/github-issues.js
// recognizes (STATUS_LABELS) — anything else (a label the maintainer hasn't
// set yet, or none at all) falls through to the default slate badge.
function statusBadgeClass(status: string): string {
  switch (status) {
    case 'status:미수정':
      return 'bg-rose-500/15 border-rose-500/30 text-rose-300';
    case 'status:수정완료-미반영':
      return 'bg-amber-500/15 border-amber-500/30 text-amber-300';
    case 'status:수정불가':
      return 'bg-slate-700/40 border-slate-600/50 text-slate-400';
    case 'status:반영완료':
      return 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300';
    default:
      return 'bg-slate-800 border-slate-700 text-slate-400';
  }
}

function statusLabel(status: string): string {
  // Strip the "status:" prefix for display — the prefix only exists so the
  // label sorts/groups together on GitHub's own label list.
  return status.startsWith('status:') ? status.slice('status:'.length) : status;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export const IssueBoardModal: React.FC<IssueBoardModalProps> = ({ isOpen, onClose }) => {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const [issues, setIssues] = useState<IssueBoardItem[] | null>(null);
  const [loadingIssues, setLoadingIssues] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [view, setView] = useState<'list' | 'new' | 'detail'>('list');
  const [selectedIssue, setSelectedIssue] = useState<IssueBoardItem | null>(null);
  const [comments, setComments] = useState<IssueBoardComment[] | null>(null);
  const [loadingComments, setLoadingComments] = useState(false);

  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadIssues = () => {
    setLoadingIssues(true);
    setListError(null);
    fetchIssueBoardIssues()
      .then(res => {
        if (res.ok) setIssues(res.issues);
        else setListError('문제점 목록을 불러오지 못했습니다.');
      })
      .catch(err => setListError(err.response?.data?.error || err.message || '서버 오류'))
      .finally(() => setLoadingIssues(false));
  };

  // Re-check config + reload the list fresh every time the board is opened —
  // this is the "갱신해서 보여주면" part of the request: status changes the
  // maintainer makes on github.com between opens are picked up here, not
  // cached from a previous session.
  useEffect(() => {
    if (!isOpen) return;
    setView('list');
    setSelectedIssue(null);
    if (!isElectronApp) {
      setConfigured(false);
      return;
    }
    fetchIssueBoardConfig()
      .then(res => {
        setConfigured(res.configured);
        if (res.configured) loadIssues();
      })
      .catch(() => setConfigured(false));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const handleSaveToken = async () => {
    if (!tokenInput.trim()) return;
    setSavingToken(true);
    setTokenError(null);
    try {
      const res = await saveIssueBoardToken(tokenInput.trim());
      if (res.ok) {
        setTokenInput('');
        setConfigured(true);
        loadIssues();
      } else {
        setTokenError(res.error || '토큰 저장에 실패했습니다.');
      }
    } catch (err: any) {
      setTokenError(err.response?.data?.error || err.message || '서버 오류');
    } finally {
      setSavingToken(false);
    }
  };

  const openDetail = (issue: IssueBoardItem) => {
    setSelectedIssue(issue);
    setView('detail');
    setComments(null);
    setLoadingComments(true);
    fetchIssueBoardComments(issue.number)
      .then(res => { if (res.ok) setComments(res.comments); })
      .finally(() => setLoadingComments(false));
  };

  const handleSubmit = async () => {
    if (!newTitle.trim()) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await createIssueBoardIssue(newTitle.trim(), newBody);
      if (res.ok) {
        setNewTitle('');
        setNewBody('');
        setView('list');
        loadIssues();
      } else {
        setSubmitError(res.error || '등록에 실패했습니다.');
      }
    } catch (err: any) {
      setSubmitError(err.response?.data?.error || err.message || '서버 오류');
    } finally {
      setSubmitting(false);
    }
  };

  const sortedIssues = useMemo(() => {
    if (!issues) return [];
    // Open items first (still awaiting action), each group newest-first —
    // already the API's own sort order, but open-first keeps settled
    // (closed/반영완료) items from pushing active ones below the fold.
    return [...issues].sort((a, b) => {
      if (a.state !== b.state) return a.state === 'open' ? -1 : 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [issues]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-[85vh] rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {view !== 'list' && (
              <button
                onClick={() => setView('list')}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <MessageSquareText className="w-4.5 h-4.5 text-mantis-400 shrink-0" />
            <span className="text-sm font-bold text-slate-100 truncate">
              {view === 'new' ? '문제점 등록' : view === 'detail' ? `#${selectedIssue?.number} ${selectedIssue?.title}` : '문제점 게시판'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {view === 'list' && configured && (
              <button
                onClick={() => setView('new')}
                className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-mantis-500 hover:bg-mantis-400 text-slate-950 font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />등록
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {configured === null ? (
            <div className="flex-1 flex items-center justify-center h-full text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          ) : !isElectronApp ? (
            <div className="p-6 space-y-3">
              <div className="flex items-start gap-2 text-slate-300 text-sm">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p>
                  문제점 게시판은 GitHub Issues에 직접 연동되는데, 이 웹 서버(nana)는 외부 인터넷이 차단된
                  사내망 전용 환경이라 GitHub에 연결할 수 없습니다.
                </p>
              </div>
              <p className="text-xs text-slate-500">
                문제점 등록 / 확인은 Mac 앱(Electron)에서 이용해주세요.
              </p>
            </div>
          ) : !configured ? (
            <div className="p-6 space-y-4">
              <div className="flex items-start gap-2 text-slate-300 text-sm">
                <KeyRound className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p>
                  문제점 게시판은 이 프로젝트의 GitHub Issues에 직접 연동됩니다 (실제 데이터는 GitHub에 저장되며,
                  이 앱은 그 내용을 그대로 보여주고 등록만 대신 해줍니다). 처음 한 번만 GitHub Personal Access
                  Token을 등록해주세요.
                </p>
              </div>
              <div className="space-y-2">
                <input
                  type="password"
                  value={tokenInput}
                  onChange={e => setTokenInput(e.target.value)}
                  placeholder="github_pat_..."
                  className="w-full px-3 py-2 bg-slate-900 text-slate-200 rounded-xl border border-slate-700 text-xs font-mono outline-none focus:border-mantis-500/50"
                />
                {tokenError && <p className="text-xs text-rose-400">{tokenError}</p>}
                <button
                  onClick={handleSaveToken}
                  disabled={!tokenInput.trim() || savingToken}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-mantis-500 hover:bg-mantis-400 text-slate-950 font-bold text-sm disabled:opacity-40 cursor-pointer"
                >
                  {savingToken ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  토큰 저장
                </button>
              </div>
            </div>
          ) : view === 'new' ? (
            <div className="p-4 space-y-3">
              <input
                type="text"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
                placeholder="제목"
                className="w-full px-3 py-2 bg-slate-900 text-slate-200 rounded-xl border border-slate-700 text-sm outline-none focus:border-mantis-500/50"
              />
              <textarea
                value={newBody}
                onChange={e => setNewBody(e.target.value)}
                placeholder="어떤 문제인지, 재현 방법 등을 적어주세요."
                rows={10}
                className="w-full px-3 py-2 bg-slate-900 text-slate-200 rounded-xl border border-slate-700 text-sm outline-none focus:border-mantis-500/50 resize-none"
              />
              <p className="text-[11px] text-slate-500">
                이미지 첨부(클립보드 붙여넣기/드래그앤드롭)는 준비 중입니다. 지금은 텍스트로만 등록해주세요.
              </p>
              {submitError && <p className="text-xs text-rose-400">{submitError}</p>}
              <button
                onClick={handleSubmit}
                disabled={!newTitle.trim() || submitting}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-mantis-500 hover:bg-mantis-400 text-slate-950 font-bold text-sm disabled:opacity-40 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                등록
              </button>
            </div>
          ) : view === 'detail' && selectedIssue ? (
            <div className="p-4 space-y-4">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-[11px] px-2 py-0.5 rounded-md border font-mono ${statusBadgeClass(selectedIssue.status)}`}>
                  {statusLabel(selectedIssue.status)}
                </span>
                <span className="text-[11px] text-slate-500 flex items-center gap-1">
                  <Clock className="w-3 h-3" />{formatDate(selectedIssue.createdAt)}
                </span>
                <a
                  href={selectedIssue.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto text-[11px] text-slate-500 hover:text-slate-300 flex items-center gap-1"
                >
                  GitHub에서 보기<ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <div className="whitespace-pre-wrap text-sm text-slate-200 bg-slate-900/60 rounded-xl border border-slate-800 p-3">
                {selectedIssue.body || '(내용 없음)'}
              </div>
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-400">답변 / 코멘트</div>
                {loadingComments ? (
                  <div className="flex items-center gap-2 text-slate-500 text-xs p-3">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />불러오는 중...
                  </div>
                ) : !comments || comments.length === 0 ? (
                  <div className="text-xs text-slate-600 p-3">아직 답변이 없습니다.</div>
                ) : (
                  comments.map(c => (
                    <div key={c.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                        <User className="w-3 h-3" />
                        <span className="font-semibold text-slate-300">{c.author}</span>
                        <span className="text-slate-600">·</span>
                        <span>{formatDate(c.createdAt)}</span>
                      </div>
                      <div className="whitespace-pre-wrap text-xs text-slate-300">{c.body}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : loadingIssues ? (
            <div className="flex items-center justify-center h-full text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          ) : listError ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-rose-300 p-8 text-center">
              <AlertCircle className="w-6 h-6" />
              <span className="text-sm">{listError}</span>
            </div>
          ) : sortedIssues.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-500 p-8 text-center">
              <MessageSquareText className="w-8 h-8 text-slate-700" />
              <p className="text-sm">등록된 문제점이 없습니다. 오른쪽 위 "등록" 버튼을 눌러보세요.</p>
            </div>
          ) : (
            <div className="p-3 space-y-2">
              {sortedIssues.map(issue => (
                <button
                  key={issue.number}
                  onClick={() => openDetail(issue)}
                  className="w-full flex flex-col gap-1.5 p-3 rounded-xl border border-slate-800 hover:bg-slate-800/60 hover:border-slate-700 transition-all text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">#{issue.number}</span>
                    <span className="text-sm font-semibold text-slate-200 truncate flex-1">{issue.title}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className={`px-2 py-0.5 rounded-md border font-mono ${statusBadgeClass(issue.status)}`}>
                      {statusLabel(issue.status)}
                    </span>
                    <span className="text-slate-500">{formatDate(issue.createdAt)}</span>
                    {issue.commentCount > 0 && (
                      <span className="ml-auto text-slate-500 flex items-center gap-1">
                        <MessageSquareText className="w-3 h-3" />{issue.commentCount}
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
