"use client";

// The project's git controls: a branch chip like VS Code's, with a menu for switching
// branches, committing, syncing and opening a worktree. Nothing here runs unless the
// folder is actually a git repository.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BranchIcon, PlusIcon } from "@/components/SidebarIcons";
import { Button } from "../ui/controls";
import { ChevronDownIcon } from "../ui/icons";
import { Dialog, Menu, useToast, type MenuItemSpec } from "../ui/overlay";

interface BranchState {
  isGit: boolean;
  current: string | null;
  branches: string[];
  remotes: string[];
}

const EMPTY: BranchState = { isGit: false, current: null, branches: [], remotes: [] };

async function post(cwd: string, action: string, extra: Record<string, string> = {}): Promise<{ ok?: boolean; error?: string; output?: string }> {
  const res = await fetch("/api/git/actions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, action, ...extra }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; output?: string };
  if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

export function GitControls({
  cwd,
  onBranchChanged,
  onShowChanges,
  onShowHistory,
  disabled,
}: {
  cwd: string;
  /** After a working-tree change (checkout / commit / new worktree): the caller may need to refresh a session's cwd/state. */
  onBranchChanged?: () => void;
  /** Open the changes view (the session page's right-hand panel). */
  onShowChanges?: () => void;
  /** Open the commit history (the session page's right-hand panel). */
  onShowHistory?: () => void;
  disabled?: boolean;
}) {
  const { push } = useToast();
  const anchor = useRef<HTMLButtonElement | null>(null);
  /** Only the probe for the current cwd may paint the chip. */
  const probeTicket = useRef(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [state, setState] = useState<BranchState>(EMPTY);
  const [mode, setMode] = useState<"commit" | "worktree" | null>(null);
  const [message, setMessage] = useState("");
  const [branchInput, setBranchInput] = useState("");
  const [inputError, setInputError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const mine = ++probeTicket.current;
    if (cwd === "") {
      setState(EMPTY);
      return;
    }
    try {
      const res = await fetch(`/api/git/actions?cwd=${encodeURIComponent(cwd)}&action=branches`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as BranchState & { error?: string };
      if (mine !== probeTicket.current) return;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setState({
        isGit: body.isGit === true,
        current: body.current ?? null,
        branches: Array.isArray(body.branches) ? body.branches : [],
        remotes: Array.isArray(body.remotes) ? body.remotes : [],
      });
    } catch {
      // A non-git folder or a failed probe simply has no controls.
      if (mine === probeTicket.current) setState(EMPTY);
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  /** The cwd an action started against; a late refresh must target the current one. */
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  /** A working-tree change is only worth reporting if we are still on that folder. */
  const finishChange = useCallback((startedAt: string, notify: boolean) => {
    if (cwdRef.current !== startedAt) return;
    if (notify) onBranchChanged?.();
    void load();
  }, [load, onBranchChanged]);

  const run = useCallback(
    async (action: string, extra: Record<string, string> = {}, done?: string) => {
      setBusy(true);
      const startedAt = cwdRef.current;
      try {
        const result = await post(startedAt, action, extra);
        if (done) push(done);
        else if (result.output?.trim()) push(result.output.trim().split("\n").slice(-1)[0]);
        // Only a working-tree change needs callers to refresh; fetch and push do not
        // (pull does — it rewrites the working tree).
        finishChange(startedAt, action === "checkout" || action === "commit" || action === "pull");
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      } finally {
        setBusy(false);
      }
    },
    [finishChange, push],
  );

  const switchTo = useCallback(
    (branch: string) => {
      // A local branch name may itself contain a slash; only a remote-tracking ref
      // (`origin/x`, `upstream/x`) becomes a local branch with the remote stripped.
      const local = state.branches.includes(branch) || !branch.includes("/")
        ? branch
        : branch.slice(branch.indexOf("/") + 1);
      void run("checkout", { branch }, `已切换到 ${local}`);
    },
    [run, state.branches],
  );

  const items = useMemo<MenuItemSpec[]>(() => {
    if (busy || disabled) return [{ id: "busy", label: busy ? "处理中…" : "当前不可用", disabled: true }];
    const list: MenuItemSpec[] = [];
    const locals = state.branches.filter((name) => name !== state.current);
    // Any remote works now (checkout creates a local branch from any remote-tracking
    // ref), so list them all rather than only origin's.
    const remotes = state.remotes.filter(
      (name) => !state.branches.includes(name.slice(name.indexOf("/") + 1)),
    );
    if (locals.length > 0 || remotes.length > 0) {
      for (const branch of locals) {
        list.push({ id: `branch:${branch}`, label: branch, icon: <BranchIcon size={12} />, onSelect: () => switchTo(branch) });
      }
      for (const remote of remotes.slice(0, 12)) {
        list.push({ id: `remote:${remote}`, label: remote, icon: <BranchIcon size={12} />, onSelect: () => switchTo(remote) });
      }
    }
    const actions: MenuItemSpec[] = [];
    if (onShowChanges) actions.push({ id: "changes", label: "查看变更…", separatorBefore: true, onSelect: onShowChanges });
    if (onShowHistory) actions.push({ id: "history", label: "提交记录…", separatorBefore: !onShowChanges, onSelect: onShowHistory });
    actions.push(
      { id: "commit", label: "提交…", separatorBefore: !onShowChanges, onSelect: () => { setMessage(""); setInputError(""); setMode("commit"); } },
      { id: "fetch", label: "同步 · 获取", onSelect: () => void run("fetch", {}, "已获取远端更新") },
      { id: "pull", label: "同步 · 拉取", onSelect: () => void run("pull", {}, "已拉取") },
      { id: "push", label: "同步 · 推送", onSelect: () => void run("push", {}, "已推送") },
      { id: "worktree", label: "新建 worktree…", icon: <PlusIcon size={12} />, separatorBefore: true,
        onSelect: () => { setBranchInput(""); setInputError(""); setMode("worktree"); } },
    );
    return [...list, ...actions];
  }, [busy, disabled, state, switchTo, onShowChanges, onShowHistory, run]);

  const submit = async () => {
    if (busy || disabled) return;
    if (mode === "commit") {
      const text = message.trim();
      if (text === "") { setInputError("请输入提交说明"); return; }
      // A commit error belongs in the dialog, not only in a toast; call post directly
      // but go through the same cwd-guarded completion as the menu actions.
      setBusy(true);
      const startedAt = cwdRef.current;
      try {
        await post(startedAt, "commit", { message: text });
        push("已提交");
        setMode(null);
        finishChange(startedAt, true);
      } catch (cause) {
        setInputError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (mode === "worktree") {
      const branch = branchInput.trim();
      if (branch === "") { setInputError("请输入分支名"); return; }
      setBusy(true);
      const startedAt = cwdRef.current;
      try {
        const res = await fetch("/api/worktrees", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: startedAt, branch }),
        });
        const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        push(`已创建 worktree：${body.path ?? branch}`);
        setMode(null);
        finishChange(startedAt, true);
      } catch (cause) {
        setInputError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    }
  };

  if (!state.isGit) return null;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-chip-btn s-git-btn"
        data-role="git-branch"
        title={`Git 分支：${state.current ?? "无（还没有提交）"}`}
        disabled={disabled || busy}
        onClick={() => setMenuOpen((was) => !was)}
      >
        <BranchIcon size={13} />
        <span>{state.current ?? "无分支"}</span>
        <ChevronDownIcon size={11} />
      </button>

      <Menu anchor={anchor} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} width={230} />

      <Dialog
        open={mode !== null}
        title={mode === "commit" ? "提交变更" : "新建 worktree"}
        onClose={() => setMode(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMode(null)}>取消</Button>
            <Button variant="primary" disabled={busy || disabled} onClick={() => void submit()}>{busy ? "处理中…" : "确定"}</Button>
          </>
        }
      >
        <label className="s-label" htmlFor="git-input">{mode === "commit" ? "提交说明" : "分支名"}</label>
        <input
          id="git-input"
          className="s-input"
          autoFocus
          value={mode === "commit" ? message : branchInput}
          placeholder={mode === "commit" ? "描述这次改动" : "例如 feature/login"}
          onChange={(event) => { setInputError(""); if (mode === "commit") setMessage(event.target.value); else setBranchInput(event.target.value); }}
          onKeyDown={(event) => { if (event.key === "Enter" && !busy && !event.nativeEvent.isComposing) void submit(); }}
        />
        {inputError !== "" && <div className="s-error-bar">{inputError}</div>}
        {mode === "commit" && <p className="s-home-sub">会暂存全部改动（git add -A）后提交。</p>}
      </Dialog>
    </>
  );
}
