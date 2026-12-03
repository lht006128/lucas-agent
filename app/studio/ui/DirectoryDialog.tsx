"use client";

// The folder picker. Opening a project is the first thing anyone does, so this is a real
// browser rather than a list of children: an editable path, a clickable breadcrumb, the
// drives, the folders this window has used before, and a way to make a new folder.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronIcon, FolderIcon, FolderPlusIcon } from "@/components/SidebarIcons";
import { ArrowLeftIcon, CwdIcon } from "./icons";
import { Button, Spinner } from "./controls";
import { Dialog } from "./overlay";

interface BrowseReply {
  path?: string;
  parentPath?: string | null;
  drives?: string[] | { name: string; path: string }[];
  directories?: { name: string; path: string }[];
  error?: string;
}

function driveList(value: BrowseReply["drives"]): { name: string; path: string }[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => (typeof entry === "string" ? { name: entry, path: entry } : entry));
}

/** The path split into clickable pieces: `C:`, `Users`, `me`, … (UNC included). */
function segments(path: string): { label: string; path: string }[] {
  if (path === "") return [];
  // `\\server\share\dir`: the leading `\\` is part of the root, not a separator.
  const unc = path.startsWith("\\\\");
  const windows = unc || /^[A-Za-z]:/.test(path);
  const separator = windows ? "\\" : "/";
  const parts = path.split(/[\\/]+/).filter((part) => part !== "");
  const out: { label: string; path: string }[] = [];
  if (unc) {
    // The server and the share together are the root: clicking either alone is not a path.
    const [server, share, ...rest] = parts;
    if (server && share) {
      const root = `\\\\${server}\\${share}`;
      out.push({ label: `${server}\\${share}`, path: root });
      let built = root;
      for (const part of rest) {
        built = `${built}\\${part}`;
        out.push({ label: part, path: built });
      }
    }
    return out;
  }
  let built = windows ? "" : "/";
  for (const [index, part] of parts.entries()) {
    if (windows && index === 0) {
      built = `${part}${separator}`;
      out.push({ label: part.toUpperCase(), path: built });
      continue;
    }
    built = built === "" ? part : built.endsWith(separator) ? `${built}${part}` : `${built}${separator}${part}`;
    out.push({ label: part, path: built });
  }
  return out;
}

export function DirectoryDialog({
  open,
  initialPath,
  recent,
  onClose,
  onSelect,
  title = "选择项目目录",
  confirmLabel = "在这里新建项目",
}: {
  open: boolean;
  initialPath?: string;
  /** Folders this window has used: one click to go back to a project. */
  recent?: { name: string; path: string }[];
  onClose: () => void;
  onSelect: (path: string) => void;
  title?: string;
  confirmLabel?: string;
}) {
  const [path, setPath] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [drives, setDrives] = useState<{ name: string; path: string }[]>([]);
  const [dirs, setDirs] = useState<{ name: string; path: string }[]>([]);
  const [typed, setTyped] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState("");
  /** False while the current listing is the result of a failed jump: nothing to confirm. */
  const [confirmable, setConfirmable] = useState(true);
  const list = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  /** Each opening is its own generation: a late landing must not repaint the next one. */
  const opening = useRef(0);
  const [active, setActive] = useState(-1);
  /** Only the newest jump may paint: a slow earlier one must not win. */
  const ticket = useRef(0);

  // The drives are not part of a listing: a jump into C:\ never reports them, so ask once
  // for the bare root and keep the answer. Without this the picker looks C:-only.
  useEffect(() => {
    if (!open) return;
    void (async () => {
      try {
        const res = await fetch("/api/cwd/browse", { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as BrowseReply;
        if (res.ok && !body.error) setDrives(driveList(body.drives));
      } catch {
        /* the breadcrumb and the path field still navigate */
      }
    })();
  }, [open]);

  /** Jump somewhere; resolves to the folder actually shown, or null when it failed. */
  const browse = useCallback(async (target: string): Promise<string | null> => {
    const mine = ++ticket.current;
    setLoading(true);
    setError("");
    setCreateError("");
    try {
      const query = target.trim() === "" ? "" : `?path=${encodeURIComponent(target.trim())}`;
      const res = await fetch(`/api/cwd/browse${query}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as BrowseReply;
      if (mine !== ticket.current) return null;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const resolved = body.path ?? "";
      setPath(resolved);
      setTyped(resolved);
      setParentPath(body.parentPath ?? null);
      // A listing carries only its own children; the drives come from the root call.
      if (Array.isArray(body.drives) && body.drives.length > 0) setDrives(driveList(body.drives));
      setDirs(Array.isArray(body.directories) ? body.directories : []);
      setConfirmable(true);
      setActive(-1);
      // The list is what people scan; put the caret there for arrow keys.
      window.requestAnimationFrame(() => list.current?.focus());
      return resolved;
    } catch (cause) {
      if (mine !== ticket.current) return null;
      // Nothing here belongs to the folder the input named: clear the whole listing
      // rather than leaving a breadcrumb over an empty list that no longer matches it.
      setPath("");
      setParentPath(null);
      // One bad path must not cost the drive row: those are not part of a listing.
      setDirs([]);
      setConfirmable(false);
      setActive(-1);
      setError(cause instanceof Error ? cause.message : String(cause));
      // The field is where the fix has to be typed.
      window.requestAnimationFrame(() => field.current?.focus());
      return null;
    } finally {
      if (mine === ticket.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    // A fresh opening starts clean: the previous browse's form state must not leak in.
    setCreating(false);
    setNewName("");
    setCreateError("");
    const mine = ++opening.current;
    setError("");
    // No stored project yet: land on the home folder rather than on a bare drive list.
    // It is part of the opening only, so a later failed jump keeps its error on screen.
    void (async () => {
      if ((initialPath ?? "") !== "") {
        await browse(initialPath ?? "");
        return;
      }
      try {
        const res = await fetch("/api/home", { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { home?: string };
        if (mine !== opening.current) return;
        await browse(res.ok && body.home ? body.home : "");
      } catch {
        if (mine === opening.current) await browse("");
      }
    })();
  }, [open, initialPath, browse]);

  const crumbs = useMemo(() => segments(path), [path]);

  const rows = useMemo(
    () => [
      ...(parentPath ? [{ name: "上一级", path: parentPath, up: true as const }] : []),
      ...dirs.map((dir) => ({ ...dir, up: false as const })),
    ],
    [parentPath, dirs],
  );

  const create = async () => {
    const name = newName.trim();
    if (name === "" || path === "") return;
    const mine = ++ticket.current;
    // The ticket above cancels an in-flight listing; its `finally` will not run for it.
    setLoading(false);
    setCreateError("");
    try {
      const res = await fetch("/api/cwd/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, name }),
      });
      const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
      // The dialog may have been closed while the folder was being made.
      if (mine !== ticket.current) return;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setNewName("");
      setCreating(false);
      await browse(body.path ?? `${path}`);
    } catch (cause) {
      if (mine !== ticket.current) return;
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const choose = (target: string) => {
    // A listing still on its way must not paint into the next opening of the dialog.
    ticket.current += 1;
    onSelect(target);
    onClose();
  };

  const close = () => {
    // Same reason as `choose`: nothing in flight may land on the next opening.
    ticket.current += 1;
    onClose();
  };

  /** 确定 commits what the field says: a typed folder is walked into and then chosen. */
  const confirm = async () => {
    const asked = typed.trim();
    if (asked !== "" && asked !== path) {
      const resolved = await browse(asked);
      if (resolved !== null) choose(resolved);
      return;
    }
    if (path !== "") choose(path);
  };

  return (
    <Dialog
      open={open}
      title={title}
      width={620}
      onClose={close}
      footer={
        <>
          <span className="s-dir-current" title={path}>
            {path === "" ? "未选择" : path}
          </span>
          <Button variant="ghost" onClick={close}>
            取消
          </Button>
          <Button variant="primary" data-role="dir-choose" disabled={loading || (path === "" && typed.trim() === "")} onClick={() => void confirm()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {/* Editable path: paste or type anything, Enter jumps there. */}
      <div className="s-dir-bar">
        <button
          type="button"
          className="s-icon-btn"
          aria-label="上一级"
          disabled={!parentPath}
          onClick={() => parentPath && void browse(parentPath)}
        >
          <ArrowLeftIcon size={14} />
        </button>
        <input
          ref={field}
          className="s-input s-dir-input"
          value={typed}
          spellCheck={false}
          placeholder="输入或粘贴路径，回车跳转（支持 ~ 和盘符）"
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void browse(typed);
            }
            if (event.key === "Escape") {
              event.stopPropagation();
              close();
            }
          }}
        />
        <button type="button" className="s-icon-btn" aria-label="刷新" onClick={() => void browse(path)}>
          <CwdIcon size={14} />
        </button>
      </div>

      {crumbs.length > 0 && (
        <div className="s-dir-crumbs">
          {crumbs.map((crumb, index) => (
            <span key={`${crumb.path}:${index}`} className="s-dir-crumb">
              {index > 0 && <ChevronIcon size={9} className="s-dir-sep" />}
              <button type="button" onClick={() => void browse(crumb.path)}>
                {crumb.label}
              </button>
            </span>
          ))}
        </div>
      )}

      {recent && recent.length > 0 && (
        <div className="s-dir-recent">
          <span className="s-dir-label">最近</span>
          {recent.slice(0, 6).map((entry) => (
            <button key={entry.path} type="button" className="s-chip-btn" title={entry.path} onClick={() => void browse(entry.path)}>
              {entry.name}
            </button>
          ))}
        </div>
      )}

      {drives.length > 0 && (
        <div className="s-dir-recent">
          <span className="s-dir-label">驱动器</span>
          {drives.map((drive) => (
            <button
              key={drive.path}
              type="button"
              className="s-chip-btn"
              data-role="dir-drive"
              data-active={drive.path === path ? "true" : undefined}
              onClick={() => void browse(drive.path)}
            >
              {drive.name}
            </button>
          ))}
        </div>
      )}

      <div
        className="s-dir-list"
        ref={list}
        tabIndex={0}
        role="listbox"
        aria-label="子目录"
        onKeyDown={(event) => {
          if (rows.length === 0) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(rows.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter" && active >= 0) {
            event.preventDefault();
            void browse(rows[active].path);
          }
        }}
      >
        {loading && (
          <div className="s-dir-note">
            <Spinner /> 读取中…
          </div>
        )}
        {error !== "" && <div className="s-dir-note s-dir-error">{error}</div>}
        {!loading && error === "" && rows.length === 0 && (
          <div className="s-dir-note">{path === "" ? "选择一个位置" : "这个目录下没有子目录"}</div>
        )}
        {!loading &&
          error === "" &&
          rows.map((row, index) => (
            <div key={row.path} className="s-dir-row-wrap">
              <button
                type="button"
                className="s-dir-row"
                role="option"
                aria-selected={index === active}
                data-active={index === active ? "true" : undefined}
                onClick={() => void browse(row.path)}
                // The up-row is navigation: committing it would pick the parent folder.
                onDoubleClick={row.up ? undefined : () => choose(row.path)}
              >
                {row.up ? <ArrowLeftIcon size={13} /> : <FolderIcon size={13} />}
                <span>{row.name}</span>
                {!row.up && <ChevronIcon size={11} />}
              </button>
              {!row.up && (
                <button type="button" className="s-dir-pick" title="直接选这个目录" onClick={() => choose(row.path)}>
                  选它
                </button>
              )}
            </div>
          ))}
      </div>

      {creating ? (
        <div className="s-dir-create">
          <input
            className="s-input"
            autoFocus
            value={newName}
            placeholder="新文件夹名字"
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
              if (event.key === "Escape") {
                event.stopPropagation();
                setCreating(false);
              }
            }}
          />
          <Button size="sm" variant="primary" onClick={() => void create()} disabled={newName.trim() === "" || path === ""}>
            创建
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
            取消
          </Button>
        </div>
      ) : (
        <div className="s-dir-create">
          <button type="button" className="s-chip-btn" disabled={path === "" || !confirmable} onClick={() => setCreating(true)}>
            <FolderPlusIcon size={13} />
            <span>在此处新建文件夹</span>
          </button>
        </div>
      )}
      {createError !== "" && <div className="s-dir-note s-dir-error">{createError}</div>}
    </Dialog>
  );
}
