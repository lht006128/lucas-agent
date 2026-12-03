"use client";

// The project's commit history, the way a source-control panel shows it: one line per
// commit with its refs, then the files that commit touched, then that commit's patch.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronIcon, RefreshIcon } from "@/components/SidebarIcons";
import { ArrowLeftIcon } from "../ui/icons";
import { Spinner } from "../ui/controls";
import { ConfirmDialog, useToast } from "../ui/overlay";
import { commitGraph } from "@/lib/commit-graph";

interface Commit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  refs: string[];
  parents: string[];
}

interface CommitFile {
  path: string;
  fromPath?: string;
  status: string;
  /** This file's hunks, from the API. */
  patch: string;
  /** No text diff to show (binary or mode-only). */
  binary?: boolean;
}

interface CommitDetail {
  commit: Commit;
  files: CommitFile[];
}

const STATUS_LABEL: Record<string, string> = {
  A: "新增",
  M: "修改",
  D: "删除",
  R: "重命名",
  C: "复制",
  T: "类型",
};

function when(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(time).toLocaleDateString();
}

/** The patch as rows: headers coloured, additions/deletions tinted. */
function DiffRows({ patch }: { patch: string }) {
  const lines = patch.split("\n");
  // Header lines come before the first hunk; after it, `--- a/x` can be content.
  let inHeader = true;
  return (
    <div className="s-git-patch">
      {lines.map((line, index) => {
        if (line.startsWith("@@")) inHeader = false;
        const header = inHeader && /^(---|\+\+\+) ([ab]\/|\/dev\/null)/.test(line);
        const kind = line.startsWith("@@")
          ? "hunk"
          : header || line.startsWith("diff ") || line.startsWith("index ")
            ? "meta"
            : line.startsWith("+")
              ? "add"
              : line.startsWith("-")
                ? "del"
                : "ctx";
        return (
          <div key={index} className="s-git-patch-line" data-kind={kind}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

export function GitHistory({ cwd, nonce }: { cwd: string; /** Bumped to force a re-read. */ nonce?: number }) {
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [error, setError] = useState("");
  /** The folder is simply not a repository: not an error to retry. */
  const [notGit, setNotGit] = useState(false);
  const [open, setOpen] = useState<CommitDetail | null>(null);
  const [openHash, setOpenHash] = useState<string | null>(null);
  const [detailError, setDetailError] = useState("");
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [filePath, setFilePath] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ action: "cherry-pick" | "revert" | "checkout-detached"; hash: string } | null>(null);
  const { push } = useToast();
  /** Only the newest list request may paint. */
  const [loadSeq] = useState(() => ({ current: 0 }));
  const [detailSeq] = useState(() => ({ current: 0 }));
  /** How many commits git has already handed over: the paging cursor, not the row count. */
  const cursor = useRef(0);
  /** The project this render belongs to: a late reply must not paint another one. */
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  /** One working-tree action at a time: two concurrent checkouts would fight. */
  const acting = useRef(false);
  /** A different project is a different history: drop the old one, not just re-read. */
  useEffect(() => {
    setCommits(null);
    setCurrent(null);
    setError("");
    setNotGit(false);
    setHasMore(false);
    setLoadingMore(false);
    setConfirmAction(null);
    setOpenHash(null);
    setOpen(null);
    setDetailError("");
    setExpandedFile(null);
    setFilePath("");
    // An in-flight request for the old project must not paint the new one.
    loadSeq.current += 1;
    detailSeq.current += 1;
  }, [cwd, loadSeq, detailSeq]);

  const load = useCallback(async () => {
    if (cwd === "") return;
    const mine = ++loadSeq.current;
    setError("");
    // A refresh supersedes any page load: its spinner must not outlive it.
    setLoadingMore(false);
    try {
      const res = await fetch(`/api/git/actions?cwd=${encodeURIComponent(cwd)}&action=log&limit=80`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { isGit?: boolean; current?: string | null; commits?: Commit[]; hasMore?: boolean; error?: string };
      if (mine !== loadSeq.current) return;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      if (body.isGit === false) {
        setNotGit(true);
        setCommits([]);
        setHasMore(false);
        return;
      }
      setNotGit(false);
      const first = Array.isArray(body.commits) ? body.commits : [];
      cursor.current = first.length;
      setCommits(first);
      setCurrent(body.current ?? null);
      setHasMore(body.hasMore === true);
    } catch (cause) {
      if (mine === loadSeq.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [cwd, loadSeq]);

  /** The next page of older commits, appended. */
  const loadMore = useCallback(async () => {
    if (cwd === "" || commits === null) return;
    const mine = ++loadSeq.current;
    setLoadingMore(true);
    try {
      const res = await fetch(
        `/api/git/actions?cwd=${encodeURIComponent(cwd)}&action=log&limit=80&skip=${cursor.current}`,
        { cache: "no-store" },
      );
      const body = (await res.json().catch(() => ({}))) as { commits?: Commit[]; hasMore?: boolean; error?: string };
      if (mine !== loadSeq.current) return;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const next = Array.isArray(body.commits) ? body.commits : [];
      if ((body as { isGit?: boolean }).isGit === false) {
        setNotGit(true);
        setCommits([]);
        setHasMore(false);
        return;
      }
      // Advance by what git returned, so a dropped duplicate cannot repeat the window.
      cursor.current += next.length;
      const seen = new Set(commits.map((commit) => commit.hash));
      setCommits([...commits, ...next.filter((commit) => !seen.has(commit.hash))]);
      setHasMore(body.hasMore === true);
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      // The spinner belongs to the request that started it, not to a newer one.
      if (mine === loadSeq.current) setLoadingMore(false);
    }
  }, [commits, cwd, loadSeq, push]);

  /** checkout / cherry-pick / revert from the commit view. */
  const runAction = useCallback(
    async (action: string, hash: string) => {
      // Two checkouts at once would race on the index; the second click is ignored.
      if (acting.current) return;
      acting.current = true;
      const startedAt = cwdRef.current;
      try {
        const res = await fetch("/api/git/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, action, hash }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        push(action === "cherry-pick" ? "已 cherry-pick" : action === "revert" ? "已回滚这次提交" : "已切换到这次提交（detached）");
        setOpenHash(null);
        setOpen(null);
        if (cwdRef.current === startedAt) await load();
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
        // A conflicted cherry-pick/revert leaves HEAD moved: re-read either way.
        if (cwdRef.current === startedAt) await load();
      } finally {
        acting.current = false;
      }
    },
    [cwd, load, push],
  );

  useEffect(() => {
    void load();
  }, [load, nonce]);

  const openCommit = useCallback(
    async (hash: string) => {
      const mine = ++detailSeq.current;
      setOpenHash(hash);
      setOpen(null);
      setDetailError("");
      setExpandedFile(null);
      setFilePath("");
      try {
        const res = await fetch(`/api/git/actions?cwd=${encodeURIComponent(cwd)}&action=show&hash=${encodeURIComponent(hash)}`, {
          cache: "no-store",
        });
        const body = (await res.json().catch(() => ({}))) as Partial<CommitDetail> & { error?: string };
        if (mine !== detailSeq.current) return;
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        if (!body.commit || !Array.isArray(body.files)) throw new Error("提交详情格式不对");
        setOpen({
          commit: { ...body.commit, refs: Array.isArray(body.commit.refs) ? body.commit.refs : [] },
          files: body.files,
        });
      } catch (cause) {
        if (mine === detailSeq.current) setDetailError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [cwd, detailSeq],
  );

  const graph = useMemo(() => commitGraph(commits ?? []), [commits]);

  // Rendered by both branches: the buttons live in the commit detail, which returns
  // early from the list below.
  const confirmDialog = (
    <ConfirmDialog
      open={confirmAction !== null}
      title={
        confirmAction?.action === "cherry-pick"
          ? "把这个提交应用到当前分支？"
          : confirmAction?.action === "revert"
            ? "回滚这次提交？"
            : "切换到这次提交？"
      }
      body={
        confirmAction?.action === "cherry-pick"
          ? "会在当前分支生成一个新提交；有冲突时需要你手动解决。"
          : confirmAction?.action === "revert"
            ? "会生成一个反向提交来撤销它的改动；有冲突时需要你手动解决。"
            : "会进入 detached HEAD（不在任何分支上），看完后用分支菜单切回去。"
      }
      confirmLabel="继续"
      danger={confirmAction?.action !== "checkout-detached"}
      onConfirm={() => {
        const target = confirmAction;
        setConfirmAction(null);
        if (target) void runAction(target.action, target.hash);
      }}
      onClose={() => setConfirmAction(null)}
    />
  );

  if (cwd === "") return <div className="s-hint">先打开一个会话。</div>;
  // An error means nothing to read only when nothing was read before: a failed
  // refresh keeps the list that is still valid.
  if (error !== "" && openHash === null && commits === null) {
    return (
      <div className="s-git-log">
        <div className="s-error-bar">{error}</div>
        <div style={{ padding: "6px 10px" }}>
          <button type="button" className="s-chip-btn" onClick={() => void load()}>
            <RefreshIcon size={12} />
            重试
          </button>
        </div>
      </div>
    );
  }
  if (commits === null && error === "") return <div className="s-tree-note"><Spinner /> 读取提交记录…</div>;
  // A folder outside git is not a failure: say so once, without a retry button.
  if (notGit) return <div className="s-hint">这个目录不是 git 仓库，没有提交记录。</div>;
  if (commits === null) return null;

  if (openHash !== null) {
    return (
      <>
        <div className="s-panel-file-head">
          <button
            type="button"
            className="s-icon-btn"
            aria-label="返回提交列表"
            onClick={() => {
              // Leaving the detail must also drop a request still on its way.
              detailSeq.current += 1;
              setOpenHash(null);
              setOpen(null);
              setDetailError("");
              setExpandedFile(null);
              setFilePath("");
            }}
          >
            <ArrowLeftIcon size={13} />
          </button>
          <span className="s-panel-file-name">{open?.commit.shortHash ?? openHash.slice(0, 7)}</span>
        </div>
        {detailError !== "" && (
          <>
            <div className="s-error-bar">{detailError}</div>
            <div style={{ padding: "6px 10px" }}>
              <button type="button" className="s-chip-btn" onClick={() => void openCommit(openHash)}>
                <RefreshIcon size={12} />
                重试
              </button>
            </div>
          </>
        )}
        {open === null && detailError === "" && <div className="s-tree-note"><Spinner /> 读取这次提交…</div>}
        {open !== null && (
          <div className="s-git-commit">
            <div className="s-git-commit-head">
              <div className="s-git-subject">{open.commit.subject || "（无提交说明）"}</div>
              <div className="s-git-meta">
                {open.commit.author} · {when(open.commit.date)} · {open.commit.shortHash}
              </div>
              {open.commit.refs.length > 0 && (
                <div className="s-git-refs">
                  {open.commit.refs.map((ref) => (
                    <span key={ref} className="s-git-ref">{ref}</span>
                  ))}
                </div>
              )}
              <div className="s-git-actions">
                <button type="button" className="s-chip-btn" data-role="git-cherry-pick" onClick={() => setConfirmAction({ action: "cherry-pick", hash: open.commit.hash })}>
                  cherry-pick 到当前分支
                </button>
                <button type="button" className="s-chip-btn" data-role="git-revert" onClick={() => setConfirmAction({ action: "revert", hash: open.commit.hash })}>
                  回滚这次提交
                </button>
                <button type="button" className="s-chip-btn" data-role="git-checkout-detached" onClick={() => setConfirmAction({ action: "checkout-detached", hash: open.commit.hash })}>
                  切换到这次提交
                </button>
              </div>
            </div>
            <div className="s-git-files">
              {open.files.map((file) => {
                const active = filePath === file.path;
                return (
                  <div key={file.path}>
                    <button
                      type="button"
                      className="s-tree-row"
                      data-active={active ? "true" : undefined}
                      onClick={() => {
                        setFilePath(active ? "" : file.path);
                        setExpandedFile(active ? null : file.path);
                      }}
                    >
                      <span className="s-git-status" data-status={file.status}>
                        {STATUS_LABEL[file.status] ?? file.status}
                      </span>
                      <span className="s-tree-name">
                        {file.fromPath ? `${file.fromPath} → ${file.path}` : file.path}
                      </span>
                      <span className="s-tree-caret" data-open={active ? "true" : "false"}>
                        <ChevronIcon size={10} />
                      </span>
                    </button>
                    {expandedFile === file.path && (
                      file.binary || file.patch.trim() === ""
                        ? <div className="s-hint">这个文件没有文本差异（二进制或仅模式变化）。</div>
                        : <DiffRows patch={file.patch} />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {confirmDialog}
      </>
    );
  }

  return (
    <div className="s-git-log">
      <div className="s-git-log-head">
        <span className="s-git-branch">
          <span className="s-git-dot" />
          {current === null || current === "HEAD" ? "detached" : current}
        </span>
        <span className="s-spacer" style={{ flex: 1 }} />
        <button type="button" className="s-chip-btn" onClick={() => void load()} title="刷新提交记录">
          <RefreshIcon size={12} />
          刷新
        </button>
      </div>
      {error !== "" && <div className="s-error-bar">刷新失败，显示的是上次读到的记录：{error}</div>}
      {commits.length === 0 && <div className="s-hint">这个仓库还没有提交。</div>}
      {graph.map((row, index) => {
        const commit = commits[index];
        return (
          <button
            key={commit.hash}
            type="button"
            className="s-git-commit-row"
            data-role="git-commit-row"
            title={`${commit.hash}\n${commit.author} · ${commit.date}`}
            onClick={() => void openCommit(commit.hash)}
          >
            <GraphCell row={row} />
            <span className="s-git-commit-body">
              <span className="s-git-subject">{commit.subject || "（无提交说明）"}</span>
              <span className="s-git-meta">
                {commit.author} · {when(commit.date)}
              </span>
              {commit.refs.length > 0 && (
                <span className="s-git-refs">
                  {commit.refs.map((ref) => (
                    <span key={ref} className="s-git-ref">{ref}</span>
                  ))}
                </span>
              )}
            </span>
            <span className="s-git-hash">{commit.shortHash}</span>
          </button>
        );
      })}
      {hasMore && (
        <div style={{ padding: "6px 10px 2px" }}>
          <button type="button" className="s-chip-btn" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? <Spinner /> : null}
            {loadingMore ? "加载中…" : "加载更早的提交"}
          </button>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}

/** One row of the commit graph: a node per lane, with the lines that join them. */
function GraphCell({ row }: { row: { lane: number; lanes: number; edges: [number, number][] } }) {
  const width = Math.max(row.lanes, 1) * 12;
  return (
    <span className="s-git-graph" style={{ width }} aria-hidden="true">
      {/* `preserveAspectRatio=non` lets the lanes stretch to the row's real height, so
          the lines meet between rows; the node is a separate dot so it stays round. */}
      <svg width={width} height="100%" viewBox={`0 0 ${width} 22`} preserveAspectRatio="none">
        {/* A lane that neither starts nor ends here runs straight through. */}
        {Array.from({ length: row.lanes }, (_, lane) => lane)
          .filter((lane) => !row.edges.some(([from, to]) => from === lane || to === lane) && lane !== row.lane)
          .map((lane) => (
            <line key={`through:${lane}`} x1={lane * 12 + 6} y1={0} x2={lane * 12 + 6} y2={22} className="s-git-edge" vectorEffect="non-scaling-stroke" />
          ))}
        {row.edges.map(([from, to], index) => (
          <path
            key={`edge:${index}`}
            className="s-git-edge"
            vectorEffect="non-scaling-stroke"
            d={`M ${from * 12 + 6} 0 C ${from * 12 + 6} 11, ${to * 12 + 6} 11, ${to * 12 + 6} 22`}
          />
        ))}
      </svg>
      <span className="s-git-node-dot" style={{ left: row.lane * 12 + 6 }} />
    </span>
  );
}
