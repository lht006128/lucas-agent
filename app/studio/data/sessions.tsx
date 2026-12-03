"use client";

// The session catalog, shared by the sidebar and the home screen. One fetch feeds
// both; a cheap poll keeps the running dots and the pin/archive state honest, and
// the catalog is only re-read when the server says it changed.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSessionUiState, type SessionUiStateApi } from "@/hooks/useSessionUiState";
import type { SessionInfo } from "@/lib/types";

const LIST_URL = "/api/sessions?summary=1";
/** Running state, unread revision and the list version: no disk scan on the server. */
const RUNNING_URL = "/api/agent/running";
const POLL_MS = 3000;

interface SessionsValue {
  rows: SessionInfo[];
  loading: boolean;
  error: string;
  running: ReadonlySet<string>;
  awaiting: ReadonlySet<string>;
  /** Sessions whose file changed after the moment they were last read anywhere. */
  unread: ReadonlySet<string>;
  ui: SessionUiStateApi;
  refresh: (options?: { quiet?: boolean }) => Promise<void>;
}

const SessionsContext = createContext<SessionsValue | null>(null);

function idSet(value: unknown): ReadonlySet<string> {
  return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
}

export function SessionsProvider({ children }: { children: ReactNode }) {
  const [rows, setRows] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
  const [awaiting, setAwaiting] = useState<ReadonlySet<string>>(() => new Set());
  const ui = useSessionUiState();
  // Read through a ref so `refresh` keeps one identity: the polling effect must not
  // restart every time the pin/archive state publishes.
  const uiRef = useRef(ui);
  uiRef.current = ui;
  // Only the newest read may write state: a slow answer must not undo a newer one.
  const ticket = useRef(0);
  const listVersion = useRef<number | null>(null);

  const refresh = useCallback(async (options?: { quiet?: boolean }) => {
    const mine = ++ticket.current;
    if (!options?.quiet) setLoading(true);
    try {
      const res = await fetch(LIST_URL, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as {
        sessions?: SessionInfo[];
        runningSessionIds?: string[];
        awaitingInputSessionIds?: string[];
        sessionListVersion?: number;
        error?: string;
      };
      if (mine !== ticket.current) return;
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setRows(Array.isArray(body.sessions) ? body.sessions : []);
      setRunning(idSet(body.runningSessionIds));
      setAwaiting(idSet(body.awaitingInputSessionIds));
      if (typeof body.sessionListVersion === "number") listVersion.current = body.sessionListVersion;
      setError("");
    } catch (cause) {
      if (mine !== ticket.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mine === ticket.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // One beat covers three things a transcript read would be too expensive for: which
  // sessions run, which wait on an extension, and whether the UI state file moved
  // (another tab pinned something, or a read happened elsewhere).
  useEffect(() => {
    let cancelled = false;
    const beat = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(RUNNING_URL, { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as {
          runningSessionIds?: string[];
          awaitingInputSessionIds?: string[];
          sessionUiStateRevision?: number | null;
          sessionListVersion?: number;
        };
        if (cancelled) return;
        setRunning(idSet(body.runningSessionIds));
        setAwaiting(idSet(body.awaitingInputSessionIds));
        uiRef.current.noteRevision(body.sessionUiStateRevision);
        if (typeof body.sessionListVersion === "number" && listVersion.current !== null && body.sessionListVersion !== listVersion.current) {
          void refresh({ quiet: true });
        }
      } catch {
        /* a missed beat is not an error worth showing */
      }
    };
    const timer = window.setInterval(() => void beat(), POLL_MS);
    const onFocus = () => void beat();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const unread = useMemo(() => {
    const readAt = ui.state.readAt ?? {};
    const set = new Set<string>();
    for (const row of rows) {
      const at = readAt[row.id];
      // No marker means nobody has read it yet; showing every old session as unread
      // would be noise, so only a session read before can become unread again.
      if (typeof at !== "number") continue;
      const modified = Date.parse(row.modified);
      if (Number.isFinite(modified) && modified > at) set.add(row.id);
    }
    return set;
  }, [rows, ui.state.readAt]);

  const value = useMemo<SessionsValue>(
    () => ({ rows, loading, error, running, awaiting, unread, ui, refresh }),
    [rows, loading, error, running, awaiting, unread, ui, refresh],
  );

  return <SessionsContext.Provider value={value}>{children}</SessionsContext.Provider>;
}

export function useSessions(): SessionsValue {
  const value = useContext(SessionsContext);
  if (!value) throw new Error("useSessions must be used inside <SessionsProvider>");
  return value;
}

/** `3m`, `2h`, `昨天`, `3月14日` — the sidebar's right column. */
export function relativeTime(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = now - time;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  const days = Math.floor(diff / 86_400_000);
  if (days === 1) return "昨天";
  if (days < 7) return `${days}d`;
  const date = new Date(time);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** The name a row shows: the user's, else the opening line, else a placeholder. */
export function sessionTitle(row: Pick<SessionInfo, "name" | "firstMessage">): string {
  const name = row.name?.trim();
  if (name) return name;
  const first = row.firstMessage?.trim();
  if (first && first !== "(no messages)") return first.replace(/\s+/g, " ").slice(0, 80);
  return "新会话";
}
