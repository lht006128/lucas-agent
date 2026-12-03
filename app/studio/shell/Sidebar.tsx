"use client";

// The sidebar. The list itself is `buildSessionTree` — the same pure function the old
// screen uses — so pinning, the pinned band, project order, families, archive and
// unread counts behave identically. This file is only the rendering and the writes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArchiveIcon,
  BranchIcon,
  ChevronIcon,
  CloseIcon,
  ForkIcon,
  FolderIcon,
  MoreIcon,
  OpenInNewTabIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RefreshIcon,
  RestoreIcon,
  SearchIcon,
  SpinnerIcon,
  TrashIcon,
} from "@/components/SidebarIcons";
import {
  nextProjectKeysToRecord,
  PINNED_MORE_KEY,
  buildArchiveRows,
  buildSessionTree,
  type SidebarProject,
  type SidebarRow,
  type SessionTreeInput,
} from "@/lib/session-tree";
import { MAX_SESSION_UI_IDS_PER_REQUEST } from "@/lib/session-ui-state-shared";
import { projectRenameRequest } from "@/lib/sidebar-actions";
import type { SessionFamily } from "@/lib/session-family";
import { isHiddenRelation } from "@/lib/session-family";
import type { SessionInfo } from "@/lib/types";
import { GearIcon, MoonIcon, SunIcon } from "../ui/icons";
import { IconButton } from "../ui/controls";
import { ConfirmDialog, Menu, useToast, type MenuItemSpec } from "../ui/overlay";
import { useTheme } from "@/hooks/useTheme";
import type { ThemePreference } from "@/lib/theme";
import { relativeTime, sessionTitle, useSessions } from "../data/sessions";
import { useShell } from "./StudioShell";
import { useProjectPicker } from "./project-picker";

const GROUP_EXPANSION_KEY = "lucas-studio-groups";
const PINNED_COLLAPSED_KEY = "lucas-studio-pinned-collapsed";
const ARCHIVE_COLLAPSED_KEY = "lucas-studio-archive-collapsed";
const LIGHT_THEME_KEY = "lucas-studio-light-theme";
const DARK_THEME_KEY = "lucas-studio-dark-theme";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* a blocked store only costs the preference */
  }
}

/** Every project starts open; a stored `false` is the user's own fold. */
function seedExpansion(stored: Record<string, boolean>, sessions: readonly SessionInfo[]): Record<string, boolean> {
  const next = { ...stored };
  for (const row of sessions) {
    const key = row.projectKey?.trim();
    if (key && !Object.hasOwn(next, key)) next[key] = true;
  }
  return next;
}

type MenuTarget =
  | { kind: "session"; family: SessionFamily; pinned: boolean; archived: boolean; running: boolean }
  | { kind: "project"; project: SidebarProject; expanded: boolean };

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const { push } = useToast();
  const { railHidden, toggleRail, ensureRailVisible } = useShell();
  const { rows: sessions, running, awaiting, unread, ui, loading, error, refresh } = useSessions();
  const { isDark, preference, setThemePreference } = useTheme();

  const [query, setQuery] = useState("");
  const [contentHits, setContentHits] = useState<{ id: string; snippet: string }[]>([]);
  const [groupExpansion, setGroupExpansion] = useState<Record<string, boolean>>(() => readJson(GROUP_EXPANSION_KEY, {}));
  const [pinnedCollapsed, setPinnedCollapsed] = useState<boolean>(() => readJson(PINNED_COLLAPSED_KEY, false));
  const [archiveCollapsed, setArchiveCollapsed] = useState<string[]>(() => readJson(ARCHIVE_COLLAPSED_KEY, []));
  const [moreShown, setMoreShown] = useState<Record<string, number>>({});
  const [archiveView, setArchiveView] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  /** The id whose rename is already saved/cancelled: one guard per row, not per page. */
  const renameDoneFor = useRef<string | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [projectRename, setProjectRename] = useState<{ key: string; value: string } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);

  const activeId = useMemo(() => {
    const match = /^\/studio\/session\/([^/?#]+)/.exec(pathname ?? "");
    return match ? decodeURIComponent(match[1]) : null;
  }, [pathname]);
  /** The project this window is looking at: the open session's folder, else the last one. */
  const { current: project, open: openPicker } = useProjectPicker();
  const projectPath = project.path;
  const projectName = project.name;

  useEffect(() => writeJson(GROUP_EXPANSION_KEY, groupExpansion), [groupExpansion]);
  useEffect(() => writeJson(PINNED_COLLAPSED_KEY, pinnedCollapsed), [pinnedCollapsed]);
  useEffect(() => writeJson(ARCHIVE_COLLAPSED_KEY, archiveCollapsed), [archiveCollapsed]);

  // ⌘K / Ctrl+K focuses the search box — and shows the rail first when it is hidden, or
  // the caret would land in a field nobody can see.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        // A modal owns the keyboard: moving focus out from under it strands the dialog.
        if (document.querySelector(".s-dialog-backdrop")) return;
        // Every studio shortcut is ignored while a field has focus.
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, [contenteditable='true']")) return;
        event.preventDefault();
        // On a narrow window the rail is an off-canvas drawer: show it, never toggle.
        ensureRailVisible();
        // One frame for the rail to lay out before the field can take focus.
        window.requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [railHidden, toggleRail, ensureRailVisible]);

  // Full-text search runs on the server; the local filter already covers titles.
  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setContentHits([]);
      return;
    }
    let cancelled = false;
    // Old hits belong to the old query: drop them now, not when the new answer lands.
    setContentHits([]);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(`/api/sessions/search?q=${encodeURIComponent(text)}`, { cache: "no-store" });
          if (cancelled) return;
          if (!res.ok) {
            // Old hits belong to the old query: showing them for this one is a lie.
            setContentHits([]);
            return;
          }
          const body = (await res.json()) as {
            results?: { session: SessionInfo; before?: string; match?: string; after?: string }[];
          };
          if (cancelled) return;
          setContentHits(
            (body.results ?? [])
              .filter((hit) => !isHiddenRelation(hit.session.relation))
              .slice(0, 20)
              .map((hit) => ({
                id: hit.session.id,
                snippet: `${hit.before ?? ""}${hit.match ?? ""}${hit.after ?? ""}`.replace(/\s+/g, " ").trim(),
              })),
          );
        } catch {
          /* the local filter still works */
        }
      })();
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const treeInput = useMemo<SessionTreeInput>(
    () => ({
      sessions,
      uiState: ui.state,
      runningIds: running,
      awaitingIds: awaiting,
      unreadIds: unread,
      selectedSessionId: activeId,
      // The window's project, so a freshly picked empty folder still gets its group
      // and `isGroupExpanded`'s "current is open" default applies.
      currentProject: projectPath === "" ? null : { key: projectPath, root: projectPath },
      // A project the user has not folded yet is open: a fresh screen that hides
      // every session behind a caret looks empty.
      groupExpansion: seedExpansion(groupExpansion, sessions),
      moreShown,
      pinnedCollapsed,
      // buildArchiveRows folds a group only when its key is in this set.
      collapsed: new Set(archiveCollapsed),
    }),
    [sessions, ui.state, running, awaiting, unread, activeId, groupExpansion, moreShown, pinnedCollapsed, archiveCollapsed, projectPath],
  );

  const tree = useMemo(() => buildSessionTree(treeInput), [treeInput]);
  const archiveRows = useMemo(() => (archiveView ? buildArchiveRows(treeInput) : []), [archiveView, treeInput]);

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (text === "") return null;
    // A search is still the session list: subagent and side-chat runs belong to their
    // parent's companion chip, not to a row of their own.
    return sessions.filter(
      (row) =>
        !isHiddenRelation(row.relation) &&
        `${row.name ?? ""} ${row.firstMessage ?? ""} ${row.cwd ?? ""}`.toLowerCase().includes(text),
    );
  }, [query, sessions]);

  const apply = useCallback(
    async (request: Parameters<typeof ui.apply>[0], message?: string) => {
      const ok = await ui.apply(request);
      if (!ok) {
        push(ui.error ?? "保存失败", { kind: "error" });
        return false;
      }
      if (message) push(message);
      void refresh({ quiet: true });
      return true;
    },
    [ui, push, refresh],
  );

  /** Save the project rename that is open in the dialog, and close it. */
  const renameProject = useCallback(() => {
    const target = projectRename;
    if (!target) return;
    setProjectRename(null);
    const project = tree.projects.find((candidate) => candidate.key === target.key);
    if (!project) return;
    // The shared helper decides when a name means "no alias" (empty, or the folder's
    // own name) — writing that as a preference would pin a redundant alias.
    const request = projectRenameRequest(project, target.value);
    if (request) void apply(request);
  }, [apply, projectRename, tree.projects]);

  /** Hand the folder to the OS: Explorer, Finder, or the desktop's file manager. */
  const revealInFileManager = useCallback(
    async (path: string) => {
      try {
        const res = await fetch("/api/open-in-explorer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: path }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      } catch (cause) {
        // A browser tab on another machine cannot open a window on the server.
        const message = cause instanceof Error ? cause.message : String(cause);
        push(
          message.includes("remote") ? "浏览器不在这台机器上，无法打开资源管理器" : `打开失败：${message}`,
          { kind: "error" },
        );
      }
    },
    [push],
  );

  const copyProjectPath = useCallback(
    async (path: string) => {
      try {
        await navigator.clipboard.writeText(path);
        push("已复制路径");
      } catch {
        push("复制失败：浏览器拒绝了剪贴板", { kind: "error" });
      }
    },
    [push],
  );

  /** A terminal is a session-owned resource: the session page owns the panel. */

  const renameSession = useCallback(
    async (id: string, name: string) => {
      const trimmed = name.trim();
      if (trimmed === "") return;
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: trimmed }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        push("已重命名");
        void refresh({ quiet: true });
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      }
    },
    [push, refresh],
  );

  const deleteSession = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        push("已删除");
        // The root's DELETE takes its subagents with it: if any descendant is on screen,
        // the page we are leaving no longer exists either. Walk parents, not one level.
        if (activeId !== null) {
          const parentOf = new Map(sessions.map((row) => [row.id, row.parentSessionId]));
          let cursor: string | null | undefined = activeId;
          while (cursor) {
            if (cursor === id) {
              router.push("/studio");
              break;
            }
            cursor = parentOf.get(cursor) ?? null;
          }
        }
        void refresh({ quiet: true });
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      }
    },
    [push, refresh, activeId, router, sessions],
  );

  const forkSession = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/fork`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const body = (await res.json().catch(() => ({}))) as { sessionId?: string; error?: string };
        if (!res.ok || body.error || !body.sessionId) throw new Error(body.error ?? `HTTP ${res.status}`);
        void refresh({ quiet: true });
        router.push(`/studio/session/${encodeURIComponent(body.sessionId)}`);
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      }
    },
    [push, refresh, router],
  );

  const markRead = useCallback((id: string) => void apply({ action: "read", ids: [id] }), [apply]);

  // Projects the sidebar shows that no saved order covers: recording them once is what
  // keeps the group order stable as sessions come and go. Only the bands it owns are
  // recorded, so a project the user never saw is not invented into the order.
  const recorded = useRef<Set<string>>(new Set());
  /** Keys already sent this page: a refused batch is not re-sent on every render. */
  const sentOnce = useRef<Set<string>>(new Set());
  const orderToastShown = useRef(false);
  useEffect(() => {
    if (!ui.synced) return;
    // Send only what one request carries, bottom keys first: a bigger batch is refused
    // outright, and sending everything at once would leave the order unsaved forever.
    const missing = nextProjectKeysToRecord(tree.projectKeysToRecord, recorded.current, MAX_SESSION_UI_IDS_PER_REQUEST);
    if (missing.length === 0) return;
    // One attempt per key per page: `ui` changes identity on every publish, so an
    // unconditional retry would fire (and toast) on every render against a failing write.
    const attempt = missing.filter((key) => !sentOnce.current.has(key));
    if (attempt.length === 0) return;
    for (const key of attempt) sentOnce.current.add(key);
    void (async () => {
      const ok = await ui.apply({ action: "add-projects", keys: attempt });
      if (!ok) {
        // Say it once; the next page load tries again.
        if (!orderToastShown.current) {
          orderToastShown.current = true;
          push(ui.error ?? "项目顺序保存失败", { kind: "error" });
        }
        return;
      }
      for (const key of attempt) recorded.current.add(key);
    })();
  }, [tree.projectKeysToRecord, ui, push]);

  /** The quick toggle keeps one light and one dark choice, so it never discards a palette. */
  const toggleScheme = (event: React.MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const origin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    if (isDark) {
      writeJson(DARK_THEME_KEY, preference);
      setThemePreference(readJson<ThemePreference>(LIGHT_THEME_KEY, "lucas"), origin);
    } else {
      writeJson(LIGHT_THEME_KEY, preference);
      setThemePreference(readJson<ThemePreference>(DARK_THEME_KEY, "slate"), origin);
    }
  };

  const menuItems = useMemo<MenuItemSpec[]>(() => {
    if (!menu) return [];
    if (menu.kind === "project") {
      const { project, expanded } = menu;
      return [
        {
          id: "reveal",
          label: "在资源管理器打开",
          icon: <FolderIcon size={13} />,
          onSelect: () => void revealInFileManager(project.root),
        },
        {
          id: "copy-path",
          label: "复制路径",
          onSelect: () => void copyProjectPath(project.root),
        },
        {
          id: "new-session",
          label: "在此项目新建会话",
          separatorBefore: true,
          onSelect: () => {
            onNavigate?.();
            router.push(`/studio?cwd=${encodeURIComponent(project.root)}&new=1`);
          },
        },
        {
          id: "rename",
          label: "重命名项目…",
          separatorBefore: true,
          icon: <PencilIcon size={13} />,
          onSelect: () => setProjectRename({ key: project.key, value: project.customName ?? project.name }),
        },
        {
          id: "pin",
          label: project.pinned ? "取消置顶项目" : "置顶项目",
          icon: project.pinned ? <PinOffIcon size={13} /> : <PinIcon size={13} />,
          onSelect: () => void apply({ action: "pin-project", projectKey: project.key, root: project.root, pinned: !project.pinned }),
        },
        {
          id: "collapse",
          label: expanded ? "收起该项目" : "展开该项目",
          separatorBefore: true,
          onSelect: () => setGroupExpansion((was) => ({ ...was, [project.key]: !expanded })),
        },
      ];
    }
    const { family, pinned, archived, running: isRunning } = menu;
    const id = family.root.id;
    return [
      {
        id: "pin",
        label: pinned ? "取消置顶" : "置顶",
        keyHint: "P",
        icon: pinned ? <PinOffIcon size={13} /> : <PinIcon size={13} />,
        onSelect: () => void apply({ action: "set", ids: [id], pinned: !pinned }),
      },
      {
        id: "rename",
        label: "重命名…",
        keyHint: "R",
        icon: <PencilIcon size={13} />,
        onSelect: () => {
          renameDoneFor.current = null;
          setRenaming({ id, value: sessionTitle(family.root) });
        },
      },
      { id: "fork", label: "分叉会话", keyHint: "F", icon: <ForkIcon size={13} />, onSelect: () => void forkSession(id) },
      { id: "read", label: "标记为已读", keyHint: "U", icon: <BranchIcon size={13} />, onSelect: () => markRead(id) },
      {
        id: "newtab",
        label: "在新标签页打开",
        keyHint: "T",
        icon: <OpenInNewTabIcon size={13} />,
        onSelect: () => window.open(`/studio/session/${encodeURIComponent(id)}`, "_blank", "noopener"),
      },
      {
        id: "archive",
        label: archived ? "取消归档" : "归档",
        keyHint: "A",
        icon: archived ? <RestoreIcon size={13} /> : <ArchiveIcon size={13} />,
        separatorBefore: true,
        disabled: !archived && isRunning,
        onSelect: () => void apply({ action: "set", ids: [id], archived: !archived }, archived ? "已恢复" : "已归档"),
      },
      {
        id: "delete",
        label: "删除会话…",
        keyHint: "D",
        icon: <TrashIcon size={13} />,
        danger: true,
        disabled: isRunning,
        onSelect: () => setDeleting({ id, title: sessionTitle(family.root) }),
      },
    ];
  }, [menu, apply, forkSession, markRead, revealInFileManager, copyProjectPath, router, onNavigate]);

  const openMenu = (event: React.MouseEvent<HTMLElement>, target: MenuTarget) => {
    event.preventDefault();
    event.stopPropagation();
    // The popover ignores clicks on its own anchor, so a second click has to close it.
    if (menu !== null && menuAnchor.current === event.currentTarget) {
      setMenu(null);
      return;
    }
    menuAnchor.current = event.currentTarget;
    setMenu(target);
  };

  const sessionRowNode = (family: SessionFamily, options: { pinned: boolean; archived: boolean; running: boolean; unread: boolean; selected: boolean }) => {
    const id = family.root.id;
    const title = sessionTitle(family.root);
    const isRenaming = renaming?.id === id;
    /** Enter and the blur that follows it are one rename, not two; an unchanged name
     *  is not a rename at all (clicking away must not PATCH). */
    const commitRename = () => {
      if (renameDoneFor.current === id) return;
      renameDoneFor.current = id;
      const next = (renaming?.value ?? "").trim();
      if (next !== "" && next !== title.trim()) void renameSession(id, next);
      setRenaming(null);
    };
    const slot = options.running ? (
      <SpinnerIcon size={12} label="运行中" />
    ) : options.unread ? (
      <span className="s-row-dot" />
    ) : family.subagents.length > 0 ? (
      <BranchIcon size={11} />
    ) : null;
    const target: MenuTarget = { kind: "session", family, pinned: options.pinned, archived: options.archived, running: options.running };
    return (
      <div
        key={`session:${id}`}
        className="s-row"
        data-active={options.selected ? "true" : undefined}
        data-running={options.running ? "true" : undefined}
        title={family.root.cwd || title}
        onContextMenu={(event) => openMenu(event, target)}
      >
        {/* A button cannot live inside a link: the row is the flex box, the link is its
            navigable part, and 更多 is a real sibling button. */}
        <Link
          href={`/studio/session/${encodeURIComponent(id)}`}
          className="s-row-link"
          onClick={() => {
            markRead(id);
            onNavigate?.();
          }}
        >
          <span className="s-row-slot">{slot}</span>
          {isRenaming ? (
            <input
              className="s-row-input"
              autoFocus
              value={renaming.value}
              onChange={(event) => setRenaming({ id, value: event.target.value })}
              onClick={(event) => {
                // The field lives inside the row's link: clicking it must not navigate
                // (and, on a narrow window, must not close the drawer under the caret).
                event.preventDefault();
                event.stopPropagation();
              }}
              onBlur={() => commitRename()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitRename();
                }
                if (event.key === "Escape") {
                  // Escape cancels: the blur that follows must not save anyway.
                  renameDoneFor.current = id;
                  setRenaming(null);
                }
              }}
            />
          ) : (
            <span className="s-row-name">{title}</span>
          )}
          <span className="s-row-time">{relativeTime(family.root.modified)}</span>
        </Link>
        <IconButton label="更多操作" size="sm" className="s-row-more" onClick={(event) => openMenu(event, target)}>
          <MoreIcon size={13} />
        </IconButton>
      </div>
    );
  };

  const groupHeader = (project: SidebarProject, expanded: boolean, counts: { running: number; awaiting: number; unread: number }) => {
    const summary = [
      counts.running > 0 ? `${counts.running} 运行中` : "",
      counts.awaiting > 0 ? `${counts.awaiting} 等待` : "",
      counts.unread > 0 ? `${counts.unread} 未读` : "",
    ].filter(Boolean);
    return (
      <div className="s-group-head" key={`head:${project.key}`}>
        <button
          type="button"
          className="s-group-toggle"
          onClick={() => setGroupExpansion((was) => ({ ...was, [project.key]: !expanded }))}
          title={project.root}
        >
          <span className="s-group-caret" data-closed={expanded ? "false" : "true"}>
            <ChevronIcon size={11} />
          </span>
          <span className="s-group-name">{project.name}</span>
          {!expanded && summary.length > 0 && <span className="s-group-count">{summary.join(" · ")}</span>}
        </button>
        <div className="s-group-actions">
          <IconButton
            label="在此项目新建会话"
            size="sm"
            onClick={() => {
              onNavigate?.();
              router.push(`/studio?cwd=${encodeURIComponent(project.root)}&new=1`);
            }}
          >
            <PlusIcon size={13} />
          </IconButton>
          <IconButton
            label="项目菜单"
            size="sm"
            onClick={(event) => openMenu(event, { kind: "project", project, expanded })}
          >
            <MoreIcon size={13} />
          </IconButton>
        </div>
      </div>
    );
  };

  const renderRow = (row: SidebarRow) => {
    switch (row.kind) {
      case "spacer":
        return <div key={row.key} className="s-spacer" />;
      case "pinned-header":
        return (
          <div className="s-group-head" key={row.key}>
            <button type="button" className="s-group-toggle" onClick={() => setPinnedCollapsed((was) => !was)}>
              <span className="s-group-caret" data-closed={row.collapsed ? "true" : "false"}>
                <ChevronIcon size={11} />
              </span>
              <span className="s-group-name">置顶</span>
              <span className="s-group-count">{row.count}</span>
            </button>
          </div>
        );
      case "group":
        return (
          <div className="s-group" key={row.key} data-running={row.running > 0 ? "true" : undefined}>
            {groupHeader(row.project, row.expanded, row)}
          </div>
        );
      case "session":
        return sessionRowNode(row.family, {
          pinned: row.context === "pinned",
          archived: row.context === "archive",
          running: row.status.running,
          unread: row.status.unread,
          selected: row.status.selected,
        });
      case "archive-group":
        return (
          <div className="s-group" key={row.key}>
            <div className="s-group-head">
              <button
                type="button"
                className="s-group-toggle"
                onClick={() =>
                  setArchiveCollapsed((was) =>
                    was.includes(row.project.key) ? was.filter((key) => key !== row.project.key) : [...was, row.project.key],
                  )
                }
              >
                <span className="s-group-caret" data-closed={row.expanded ? "false" : "true"}>
                  <ChevronIcon size={11} />
                </span>
                <span className="s-group-name">{row.project.name}</span>
                <span className="s-group-count">{row.count}</span>
              </button>
            </div>
          </div>
        );
      case "group-empty":
        return (
          <div className="s-empty" key={row.key}>
            这个项目还没有会话
          </div>
        );
      case "group-more":
        return (
          <button
            key={row.key}
            type="button"
            className="s-more"
            onClick={() => setMoreShown((was) => ({ ...was, [row.projectKey]: row.nextShown }))}
          >
            显示更多 · {row.hidden}
          </button>
        );
      case "pinned-more":
        return (
          <button
            key={row.key}
            type="button"
            className="s-more"
            onClick={() => setMoreShown((was) => ({ ...was, [PINNED_MORE_KEY]: row.nextShown }))}
          >
            显示更多 · {row.hidden}
          </button>
        );
      default:
        return null;
    }
  };

  const searchRows = filtered !== null;

  return (
    <>
      <div className="s-rail-head">
        <span className="s-brand">
          <span className="s-brand-mark">L</span>
          <span>Lucas</span>
        </span>
        <IconButton label="刷新列表" onClick={() => void refresh()}>
          <RefreshIcon size={14} />
        </IconButton>
      </div>

      <div className="s-rail-body">
        {/* One project switcher, one new-session button: the two things people do here. */}
        <div className="s-project">
          <button
            type="button"
            className="s-project-btn"
            data-role="project-switch"
            title={projectPath === "" ? "选择项目" : projectPath}
            onClick={() => openPicker()}
          >
            <FolderIcon size={13} />
            <span>{projectName === "" ? "选择项目" : projectName}</span>
            <ChevronIcon size={10} />
          </button>
        </div>

        <div className="s-rail-actions">
          <button
            type="button"
            className="s-btn"
            data-role="new-session"
            title="在当前项目里开一个新会话"
            onClick={() => {
              onNavigate?.();
              router.push(projectPath === "" ? "/studio?new=1" : `/studio?new=1&cwd=${encodeURIComponent(projectPath)}`);
            }}
          >
            <PlusIcon size={13} />
            <span>新建会话</span>
            <kbd className="s-kbd">⌃⌥N</kbd>
          </button>
        </div>

        <div className="s-search">
          <SearchIcon size={12} />
          <input
            ref={searchRef}
            value={query}
            placeholder="搜索会话"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
              }
            }}
          />
          {query !== "" && (
            <button type="button" className="s-search-clear" aria-label="清空搜索" onClick={() => setQuery("")}>
              <CloseIcon size={11} />
            </button>
          )}
        </div>

        <nav className="s-scroll" aria-label="会话">
          {error !== "" && <div className="s-error-bar">{error}</div>}

          {searchRows ? (
            <>
              {filtered.length === 0 && contentHits.length === 0 && <div className="s-empty">没有匹配的会话</div>}
              {filtered.map((row) => (
                <Link
                  key={row.id}
                  href={`/studio/session/${encodeURIComponent(row.id)}`}
                  className="s-row"
                  data-active={row.id === activeId ? "true" : undefined}
                  onClick={() => {
                    markRead(row.id);
                    onNavigate?.();
                  }}
                >
                  <span className="s-row-slot" />
                  <span className="s-row-name">{sessionTitle(row)}</span>
                  <span className="s-row-time">{relativeTime(row.modified)}</span>
                </Link>
              ))}
              {contentHits.length > 0 && (
                <>
                  <div className="s-menu-title">内容匹配</div>
                  {contentHits.map((hit) => (
                    <Link
                      key={`hit:${hit.id}`}
                      href={`/studio/session/${encodeURIComponent(hit.id)}`}
                      className="s-row"
                      onClick={() => {
                        markRead(hit.id);
                        onNavigate?.();
                        setQuery("");
                      }}
                    >
                      <span className="s-row-slot" />
                      <span className="s-row-name">{hit.snippet}</span>
                    </Link>
                  ))}
                </>
              )}
            </>
          ) : (
            <>
              {(archiveView ? archiveRows : tree.rows).map(renderRow)}

              {sessions.length === 0 && !loading && (
                <div className="s-empty">
                  还没有会话。
                  <br />
                  在右边输入一句话就能开始。
                </div>
              )}

              <button type="button" className="s-more" onClick={() => setArchiveView((was) => !was)}>
                <ArchiveIcon size={12} />
                {archiveView ? "返回会话列表" : tree.archivedCount > 0 ? `已归档 · ${tree.archivedCount}` : "已归档"}
              </button>
            </>
          )}
        </nav>

        <div className="s-rail-foot">
          <button type="button" className="s-btn" data-variant="ghost" onClick={() => router.push("/studio/settings")}>
            <GearIcon size={14} />
            <span>设置</span>
          </button>
          <IconButton label={isDark ? "切换到亮色主题" : "切换到暗色主题"} onClick={toggleScheme}>
            {isDark ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </IconButton>
        </div>
      </div>

      {menu && (
        <Menu
          anchor={menuAnchor}
          open
          onClose={() => {
            setMenu(null);
            // A stale anchor would make the next click on that row close, not open.
            menuAnchor.current = null;
          }}
          items={menuItems}
          align="end"
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="删除这个会话？"
        body={`「${deleting?.title ?? ""}」和它的子 agent 会话会一起删除，无法撤销。`}
        confirmLabel="删除"
        danger
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void deleteSession(target.id);
        }}
        onClose={() => setDeleting(null)}
      />

      {projectRename && (
        <ConfirmDialog
          open
          title="重命名项目"
          confirmLabel="保存"
          body={
            <input
              className="s-input"
              autoFocus
              value={projectRename.value}
              placeholder="留空则显示文件夹名"
              onChange={(event) => setProjectRename({ ...projectRename, value: event.target.value })}
              onKeyDown={(event) => {
                // The dialog's own button owns the save; Enter must not also fire it.
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          }
          onConfirm={renameProject}
          onClose={() => setProjectRename(null)}
        />
      )}
    </>
  );
}
