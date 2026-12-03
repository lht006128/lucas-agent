"use client";

// The right-hand panel: the project's files and a terminal. Both talk to the routes the
// old screen uses, so the same allow-list, the same git status and the same pty back it.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronIcon, CloseIcon, RefreshIcon, SearchIcon } from "@/components/SidebarIcons";
import { FolderIcon, getFileIcon } from "@/components/FileIcons";
import { ArrowLeftIcon } from "../ui/icons";
import { Spinner } from "../ui/controls";
import { encodeFilePathForApi } from "@/lib/file-paths";
import { buildAtMentionText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import { composerBridge } from "../data/composer-bridge";
import { useSessions } from "../data/sessions";
import { FileViewer } from "@/components/FileViewer";
import { SubagentTranscript } from "./SubagentTranscript";
import { GitHistory } from "./GitHistory";

type Entry = { name: string; isDir: boolean; size: number; modified: string; hidden?: string };

/** `lib/git-types.ts`: `code` is the letter; `filePath` is absolute, joined to the cwd. */
interface GitFile {
  filePath: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
  code: "M" | "A" | "D" | "R" | "U" | "C";
  /** `git status --porcelain` columns: " " means nothing on that side. */
  indexStatus: string;
  worktreeStatus: string;
}

/** A path as the file API names it, from a directory and an entry name. */
function joinPath(dir: string, name: string): string {
  if (dir === "" || dir === "/") return `/${name}`;
  return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${name}` : `${dir}/${name}`;
}

/** Windows and POSIX separators name the same file here; compare that way. */
function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.replace(/\\/g, "/") === b.replace(/\\/g, "/");
}

/** A path as the list shows it: under the root, without the root. */
function relativeTo(root: string, path: string): string {
  const normalRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normalPath = path.replace(/\\/g, "/");
  return normalPath.startsWith(`${normalRoot}/`) ? normalPath.slice(normalRoot.length + 1) : path;
}

/* ── file tree ─────────────────────────────────────────────────────────── */

export function FilePanel({
  root,
  onOpen,
  active,
  refreshKey,
}: {
  root: string;
  onOpen: (path: string, asDiff?: boolean) => void;
  active: string | null;
  /** Bumped by the caller to re-read the change list without remounting the tree. */
  refreshKey?: number;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, Entry[] | "loading">>({});
  const [changes, setChanges] = useState<GitFile[] | null>(null);
  const [changesError, setChangesError] = useState("");
  const [error, setError] = useState("");
  // Read through a ref so `list` keeps one identity: a changing `list` would re-run the
  // root effect and drop every folder the user opened.
  const hiddenRef = useRef(showHidden);
  hiddenRef.current = showHidden;

  // Never guard on "a request for this path is in flight": React's double-mount in dev
  // would leave the second request dropped and the folder permanently empty.
  const list = useCallback(async (path: string) => {
    setExpanded((was) => (was[path] === undefined ? { ...was, [path]: "loading" } : was));
    try {
      const params = new URLSearchParams({ type: "list" });
      if (hiddenRef.current) params.set("hidden", "1");
      const res = await fetch(`/api/files/${encodeFilePathForApi(path)}?${params.toString()}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { entries?: Entry[]; error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setExpanded((was) => ({ ...was, [path]: body.entries ?? [] }));
      setError("");
    } catch (cause) {
      setExpanded((was) => {
        const next = { ...was };
        delete next[path];
        return next;
      });
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  // A new root starts a fresh tree; the hidden switch re-reads the folders already open
  // instead of folding them away.
  useEffect(() => {
    setExpanded({});
    setError("");
    // Rows from the previous project must not linger under the new one.
    setChanges(null);
    void list(root);
  }, [root, list]);

  // "查看变更" asks for a fresh read without remounting the tree.
  const seenRefresh = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === undefined || refreshKey === seenRefresh.current) return;
    seenRefresh.current = refreshKey;
    void loadChanges();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the caller's bump re-reads
  }, [refreshKey]);

  useEffect(() => {
    if (Object.keys(expanded).length === 0) return;
    const folders = Object.entries(expanded)
      .filter(([, value]) => value !== "loading")
      .map(([path]) => path);
    if (folders.length === 0) return;
    for (const folder of folders) void list(folder);
    // Only the switch changes what a listing returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `expanded` is the input, not a trigger
  }, [showHidden]);

  const loadChanges = useCallback(async () => {
    setChangesError("");
    try {
      const res = await fetch(`/api/git/status?cwd=${encodeURIComponent(root)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { isGitRepository?: boolean; files?: GitFile[]; error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setChanges(body.isGitRepository ? body.files ?? [] : []);
      if (!body.isGitRepository) setChangesError("这个目录不是 git 仓库");
    } catch (cause) {
      setChangesError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [root]);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  const [staging, setStaging] = useState(false);
  /** Add to, or remove from, the index — then re-read so both lists stay true. */
  const actOnPaths = useCallback(
    async (action: "stage" | "unstage", paths: string[]) => {
      if (paths.length === 0) return;
      setStaging(true);
      try {
        const res = await fetch("/api/git/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: root, action, paths }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        await loadChanges();
      } catch (cause) {
        setChangesError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setStaging(false);
      }
    },
    [root, loadChanges],
  );

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (text === "") return changes;
    return (changes ?? []).filter((file) => file.filePath.toLowerCase().includes(text));
  }, [changes, query]);

  // The index decides what the next commit contains: a file with a staged change and a
  // further edit is, correctly, in both lists.
  const staged = useMemo(() => (filtered ?? []).filter((file) => file.indexStatus !== " " && file.indexStatus !== "?"), [filtered]);
  const unstaged = useMemo(() => (filtered ?? []).filter((file) => file.worktreeStatus !== " " || file.indexStatus === "?"), [filtered]);
  /** "全部暂存" means every unstaged file, not only the ones the filter shows. */
  const unstagedAll = useMemo(
    () => (changes ?? []).filter((file) => file.worktreeStatus !== " " || file.indexStatus === "?"),
    [changes],
  );

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const entries = expanded[dir];
    if (entries === "loading") {
      return (
        <div key={`${dir}:loading`} className="s-tree-note" style={{ paddingLeft: 10 + depth * 12 }}>
          <Spinner />
        </div>
      );
    }
    if (!entries) return null;
    return entries.map((entry) => {
      const path = joinPath(dir, entry.name);
      const open = expanded[path] !== undefined;
      return (
        <div key={path}>
          <button
            type="button"
            className="s-tree-row"
            data-active={samePath(path, active) ? "true" : undefined}
            data-dim={entry.hidden ? "true" : undefined}
            style={{ paddingLeft: 6 + depth * 12 }}
            title={entry.hidden ? `${path}（${entry.hidden}）` : path}
            onClick={() => (entry.isDir ? (open ? setExpanded((was) => {
              const next = { ...was };
              delete next[path];
              return next;
            }) : void list(path)) : onOpen(path))}
          >
            <span className="s-tree-caret" data-open={open ? "true" : "false"}>
              {entry.isDir ? <ChevronIcon size={10} /> : null}
            </span>
            <EntryIcon name={entry.name} isDir={entry.isDir} />
            <span className="s-tree-name">{entry.name}</span>
          </button>
          {entry.isDir && open && renderDir(path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="s-tree">
      <div className="s-search" style={{ margin: "0 0 6px" }}>
        <SearchIcon size={12} />
        <input
          value={query}
          placeholder={changes === null ? "筛选变更" : `筛选变更（${changes.length}）`}
          onChange={(event) => setQuery(event.target.value)}
          spellCheck={false}
        />
      </div>

      <div className="s-tree-actions">
        <button type="button" className="s-chip-btn" data-active={showHidden ? "true" : undefined} onClick={() => setShowHidden((was) => !was)}>
          显示隐藏
        </button>
        <button type="button" className="s-chip-btn" onClick={() => void loadChanges()}>
          <RefreshIcon size={12} />
          <span>刷新变更</span>
        </button>
      </div>

      {error !== "" && <div className="s-error-bar">{error}</div>}

      {filtered !== null && filtered.length > 0 && (
        <div className="s-tree-group">
          {/* Staged and unstaged are two lists because they are two decisions: what the
              next commit contains, and what is still only on disk. */}
          {[
            { key: "staged", label: "已暂存", rows: staged },
            { key: "unstaged", label: "未暂存", rows: unstaged },
          ].map((group) =>
            group.rows.length === 0 ? null : (
              <div key={group.key}>
                <div className="s-menu-title">
                  {group.label} · {group.rows.length}
                  {group.key === "unstaged" && (
                    <button
                      type="button"
                      className="s-chip-btn"
                      style={{ marginLeft: 6 }}
                      data-role="stage-all"
                      disabled={staging}
                      onClick={() => void actOnPaths("stage", unstagedAll.map((file) => relativeTo(root, file.filePath)))}
                    >
                      全部暂存
                    </button>
                  )}
                </div>
                {group.rows.map((file) => {
                  const relative = relativeTo(root, file.filePath);
                  const isStaged = group.key === "staged";
                  return (
                    <div key={`change:${group.key}:${file.filePath}`} className="s-change-row">
                      <button
                        type="button"
                        className="s-tree-row"
                        data-change="true"
                        data-active={samePath(file.filePath, active) ? "true" : undefined}
                        onClick={() => onOpen(file.filePath, true)}
                        title={file.filePath}
                      >
                        <span className="s-change" data-state={file.status}>{file.code}</span>
                        <span className="s-tree-name">{relative}</span>
                      </button>
                      <button
                        type="button"
                        className="s-chip-btn"
                        data-role={isStaged ? "unstage" : "stage"}
                        disabled={staging}
                        title={isStaged ? "从暂存区移除" : "加入暂存区"}
                        onClick={() => void actOnPaths(isStaged ? "unstage" : "stage", [relative])}
                      >
                        {isStaged ? "−" : "+"}
                      </button>
                    </div>
                  );
                })}
              </div>
            ),
          )}
        </div>
      )}
      {changesError !== "" && <div className="s-hint" style={{ padding: "2px 4px 8px" }}>{changesError}</div>}
      {/* A filter that matches nothing must not look like "no changes at all". */}
      {(changes?.length ?? 0) > 0 && filtered !== null && filtered.length === 0 && (
        <div className="s-hint" style={{ padding: "2px 4px 8px" }}>没有匹配的变更</div>
      )}

      <div className="s-tree-group">
        <div className="s-menu-title">文件</div>
        {renderDir(root, 0)}
      </div>
    </div>
  );
}

function EntryIcon({ name, isDir }: { name: string; isDir: boolean }) {
  return <span className="s-tree-icon">{isDir ? <FolderIcon size={13} /> : getFileIcon(name, 13)}</span>;
}

/* ── file viewer ───────────────────────────────────────────────────────── */


export function TerminalView({ cwd }: { cwd: string }) {
  const holder = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [closed, setClosed] = useState(false);
  // The pty and the xterm instance outlive React's renders; both are created once.
  const terminal = useRef<{ dispose: () => void } | null>(null);

  useEffect(() => {
    let disposed = false;
    let source: EventSource | null = null;
    let term: import("@xterm/xterm").Terminal | null = null;
    let fit: import("@xterm/addon-fit").FitAddon | null = null;
    // A new project is a new shell: the old process's state must not describe it.
    setReady(false);
    setClosed(false);
    setError("");

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        if (disposed || !holder.current) return;
        // xterm paints its own background: hand it the theme's colours, or a transparent
        // one renders as black in front of a light page.
        const vars = getComputedStyle(document.documentElement);
        const read = (name: string, fallback: string) => vars.getPropertyValue(name).trim() || fallback;
        term = new Terminal({
          fontFamily: read("--font-mono", "monospace"),
          fontSize: 12,
          cursorBlink: true,
          scrollback: 5000,
          theme: {
            background: read("--bg", "#ffffff"),
            foreground: read("--text", "#1a1a1a"),
            cursor: read("--text", "#1a1a1a"),
            selectionBackground: read("--bg-selected", "#e8e8e8"),
          },
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.open(holder.current);
        fit.fit();

        const res = await fetch("/api/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, cols: term.cols, rows: term.rows }),
        });
        const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
        if (!res.ok || body.error || !body.id) throw new Error(body.error ?? `HTTP ${res.status}`);
        const id = body.id;
        // The effects' cleanup may already have run while this request was in flight; the
        // pty would then outlive its only client.
        if (disposed) {
          void fetch(`/api/terminal/${id}`, { method: "DELETE" }).catch(() => {});
          term?.dispose();
          return;
        }
        setReady(true);

        term.onData((data) => {
          void fetch(`/api/terminal/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "input", data }),
          }).catch(() => {});
        });
        term.onResize(({ cols, rows }) => {
          void fetch(`/api/terminal/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "resize", cols, rows }),
          }).catch(() => {});
        });

        source = new EventSource(`/api/terminal/${id}/events`);
        source.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data) as { type?: string; data?: string; exitCode?: number };
            if (payload.type === "output" && typeof payload.data === "string") term?.write(payload.data);
            if (payload.type === "exit") {
              setClosed(true);
              source?.close();
            }
          } catch {
            /* a malformed frame is not worth a dialog */
          }
        };
        source.onerror = () => {
          // The stream ends when the process does; the terminal stays readable.
          source?.close();
        };

        const onResize = () => fit?.fit();
        window.addEventListener("resize", onResize);
        // The panel itself can be dragged narrower; the pty's column count follows its box.
        const observer = new ResizeObserver(() => fit?.fit());
        if (holder.current) observer.observe(holder.current);
        terminal.current = {
          dispose: () => {
            window.removeEventListener("resize", onResize);
            observer.disconnect();
            source?.close();
            term?.dispose();
            void fetch(`/api/terminal/${id}`, { method: "DELETE" }).catch(() => {});
          },
        };
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();

    return () => {
      disposed = true;
      source?.close();
      terminal.current?.dispose();
      terminal.current = null;
    };
  }, [cwd]);

  return (
    <div className="s-terminal">
      {error !== "" && <div className="s-error-bar">{error}</div>}
      {closed && <div className="s-hint">进程已退出</div>}
      <div ref={holder} className="s-terminal-holder" data-ready={ready ? "true" : undefined} />
    </div>
  );
}

/** The panel's tab strip: the project's files and one terminal, closed with the ×. */
export function RightPanel({ cwd, open, onClose, sessionId, openFileRequest, openSubagentRequest, openHistoryRequest, openChangesRequest }: { cwd: string; open: boolean; onClose: () => void; sessionId?: string; openFileRequest?: { path: string; nonce: number } | null; openSubagentRequest?: { id: string; nonce: number } | null; openHistoryRequest?: { nonce: number } | null; openChangesRequest?: { nonce: number } | null }) {
  const [tab, setTab] = useState<"files" | "terminal" | "agents" | "history">("files");
  /** The subagent run shown inside the agents tab; `null` shows the list. */
  const [agentId, setAgentId] = useState<string | null>(null);
  /** The terminal is started on its first visit, then kept: opening the panel must not
   *  spawn a shell, and switching tabs must not kill one. */
  const [terminalStarted, setTerminalStarted] = useState(false);
  /** The file shown now; `null` returns to the tree. */
  const [file, setFile] = useState<string | null>(null);
  /** True when the file came from the change list: show its diff against HEAD. */
  const [openAsDiff, setOpenAsDiff] = useState(false);
  /** The last file opened, so the list can highlight it once the tree is back. */
  const [lastFile, setLastFile] = useState<string | null>(null);
  const [width, setWidth] = useState(380);
  const widthRef = useRef(380);
  const [dragging, setDragging] = useState(false);

  // A file link in the chat (markdown link or a written-file chip) opens it here.
  useEffect(() => {
    if (!openFileRequest) return;
    setTab("files");
    setLastFile(openFileRequest.path);
    // A chat link opens the file, not a diff left over from the change list.
    setOpenAsDiff(false);
    setFile(openFileRequest.path);
  }, [openFileRequest]);

  // The header's companion menu opens a subagent here, not as a page.
  useEffect(() => {
    if (!openSubagentRequest) return;
    setTab("agents");
    setAgentId(openSubagentRequest.id);
  }, [openSubagentRequest]);

  // The git chip's "提交记录" opens the history tab.
  useEffect(() => {
    if (!openHistoryRequest) return;
    setTab("history");
  }, [openHistoryRequest]);

  // "查看变更" lives in the 文件 tab; select it rather than whatever was last open.
  useEffect(() => {
    if (!openChangesRequest) return;
    setTab("files");
    setFile(null);
  }, [openChangesRequest]);

  useEffect(() => {
    try {
      const stored = Number(localStorage.getItem("lucas-studio-panel-width"));
      if (Number.isFinite(stored) && stored >= 260 && stored <= 720) {
        widthRef.current = stored;
        setWidth(stored);
      }
    } catch {
      /* a blocked store only costs the preference */
    }
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const next = Math.max(260, Math.min(720, window.innerWidth - event.clientX));
      widthRef.current = next;
      setWidth(next);
    };
    const end = () => {
      setDragging(false);
      try {
        localStorage.setItem("lucas-studio-panel-width", String(widthRef.current));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  if (!open) return null;
  return (
    <aside className="s-panel" style={{ width }}>
      <div
        className="s-panel-resize"
        data-dragging={dragging ? "true" : undefined}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整面板宽度"
        onPointerDown={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
          setDragging(true);
        }}
      />
      <div className="s-panel-head">
        <button type="button" className="s-panel-tab" data-active={tab === "files" ? "true" : undefined} onClick={() => setTab("files")}>
          文件
        </button>
        <button
          type="button"
          className="s-panel-tab"
          data-active={tab === "terminal" ? "true" : undefined}
          onClick={() => {
            setTab("terminal");
            setTerminalStarted(true);
          }}
        >
          终端
        </button>
        <button type="button" className="s-panel-tab" data-active={tab === "agents" ? "true" : undefined} onClick={() => setTab("agents")}>
          子 agent
        </button>
        <button
          type="button"
          className="s-panel-tab"
          data-active={tab === "history" ? "true" : undefined}
          data-role="git-history-tab"
          onClick={() => setTab("history")}
        >
          提交
        </button>
        <span className="s-spacer" />
        <button type="button" className="s-icon-btn" aria-label="关闭面板" onClick={onClose}>
          <CloseIcon size={13} />
        </button>
      </div>

      {tab === "files" && (
        <div className="s-panel-body">
          {file !== null && (
            <div className="s-panel-file">
              <div className="s-panel-file-head">
                <button type="button" className="s-icon-btn" aria-label="返回文件列表" onClick={() => setFile(null)}>
                  <ArrowLeftIcon size={13} />
                </button>
                <span className="s-panel-file-name" title={file}>{file}</span>
              </div>
              <div className="s-panel-file-body s-pane">
                {/* The same viewer as the old screen: images, HTML, Word, PDF,
                    Markdown, tables, diff and code. It keeps the studio's line-quote
                    bridge through these two callbacks. */}
                <FileViewer
                  filePath={file}
                  cwd={cwd}
                  sourceSessionId={sessionId ?? null}
                  watchEnabled
                  // Opened from the change list, the useful view is what changed; opened
                  // from the tree, it is the file itself.
                  key={`${file}:${openAsDiff ? "diff" : "file"}`}
                  initialDisplayMode={openAsDiff ? "diff" : undefined}
                  onOpenFile={(path) => {
                    setLastFile(path);
                    // Following a link is "open the file", not "show its diff".
                    setOpenAsDiff(false);
                    setFile(path);
                  }}
                  onAtMention={(relative, isDir) => composerBridge.insert(buildAtMentionText(relative, isDir))}
                  onMentionLines={(relative, start, end) => composerBridge.insert(buildFileLineMentionText(relative, start, end))}
                />
              </div>
            </div>
          )}
          {file === null && (
            <div className="s-panel-tree s-pane">
              <FilePanel
                root={cwd}
                active={lastFile}
                refreshKey={openChangesRequest?.nonce}
                onOpen={(path, asDiff) => {
                  setLastFile(path);
                  setOpenAsDiff(asDiff === true);
                  setFile(path);
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Mounted from its first visit on: `hidden` keeps it in the DOM, so the pty and
          its scrollback survive every other tab. */}
      {terminalStarted && (
        <div hidden={tab !== "terminal"} className="s-panel-hidden">
          <TerminalView cwd={cwd} />
        </div>
      )}

      {tab === "agents" && (
        <div className="s-panel-tree s-pane">
          <AgentPanel sessionId={sessionId} selectedId={agentId} onSelect={setAgentId} />
        </div>
      )}

      {tab === "history" && (
        <div className="s-panel-tree s-pane">
          <GitHistory cwd={cwd} nonce={openHistoryRequest?.nonce} />
        </div>
      )}
    </aside>
  );
}

/* ── subagent runs ─────────────────────────────────────────────────────── */

/** The subagent and side-chat runs of the session on screen: a list, and a read-only
 *  view of the one that is picked. Read-only on purpose — the run belongs to the model,
 *  and a second composer here would be a second owner of the same session. */
function AgentPanel({ sessionId, selectedId, onSelect }: { sessionId?: string; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const router = useRouter();
  const { rows, running } = useSessions();
  const family = useMemo(() => {
    if (!sessionId) return [];
    const self = rows.find((row) => row.id === sessionId);
    // A top-level session has no parent; matching `undefined === undefined` would list
    // every other top-level session as if it were a child. A fork keeps a
    // `parentSessionId` too, but it stays top-level in the sidebar — only subagent and
    // side chats belong to the family shown here.
    const roots = new Set([sessionId, self?.parentSessionId].filter((id): id is string => typeof id === "string" && id !== ""));
    return rows
      .filter((row) => row.id !== sessionId)
      .filter((row) => row.relation?.kind === "subagent" || row.relation?.kind === "side")
      .filter((row) => typeof row.parentSessionId === "string" && roots.has(row.parentSessionId))
      .sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
  }, [rows, sessionId]);

  if (!sessionId) return <div className="s-hint">先打开一个会话。</div>;
  if (selectedId !== null) {
    const picked = (rows ?? []).find((row) => row.id === selectedId);
    const rawProfile = picked?.relation?.kind === "subagent" ? picked.relation.profile : "";
    const title = rawProfile === "review" ? "自动复查" : rawProfile === "audit" ? "结束审计" : rawProfile || picked?.name?.trim() || "子 agent";
    return (
      <>
        <div className="s-panel-file-head">
          <button type="button" className="s-icon-btn" aria-label="返回子 agent 列表" onClick={() => onSelect(null)}>
            <ArrowLeftIcon size={13} />
          </button>
          <span className="s-panel-file-name">{title}</span>
          <span className="s-spacer" style={{ flex: 1 }} />
          <button type="button" className="s-chip-btn" onClick={() => router.push(`/studio/session/${encodeURIComponent(selectedId)}`)}>
            单独打开
          </button>
        </div>
        <SubagentTranscript id={selectedId} onOpenSubagent={(childId) => onSelect(childId)} />
      </>
    );
  }
  if (family.length === 0) {
    return (
      <div className="s-hint">
        这个会话还没有子 agent。模型派发任务后，它们会出现在这里；点一条就能打开它的对话。
      </div>
    );
  }

  return (
    <div className="s-settings-list">
      {family.map((row) => {
        const status = row.relation?.kind === "subagent" ? row.relation.status : row.relation?.kind === "side" ? "侧聊" : "";
        const rawProfile = row.relation?.kind === "subagent" ? row.relation.profile : "";
        // The魔改 pi-web sends two automatic verifiers: `review` after the first edit
        // of a turn and `audit` when the run ends (no turn limit). Name them so they
        // don't read like ordinary delegated sub-tasks.
        const label = rawProfile === "review" ? "自动复查 · review"
          : rawProfile === "audit" ? "结束审计 · audit"
          : rawProfile || row.name?.trim() || row.id.slice(0, 8);
        return (
          <button
            key={row.id}
            type="button"
            className="s-tree-row"
            style={{ height: 34 }}
            data-role="subagent-row"
            onClick={() => onSelect(row.id)}
          >
            <span className="s-change" data-state={running.has(row.id) ? "modified" : "added"}>
              {running.has(row.id) ? "●" : "○"}
            </span>
            <span className="s-tree-name">
              {label}
              {row.relation?.kind === "subagent" && row.relation.description ? ` · ${row.relation.description}` : ""}
            </span>
            <span className="s-change-count">{status}</span>
          </button>
        );
      })}
    </div>
  );
}
