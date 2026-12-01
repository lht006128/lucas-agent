"use client";

// A front end of its own: none of the Pi Web class names or tokens are used here.
// It talks to the same server (session list, `/api/agent/new`), so the old interface
// stays available at `/` while this one is built out.
//
// Only what the server can actually do is on screen: no placeholders for panels that
// do not exist yet.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ModelPicker } from "./ModelPicker";
import { useModels } from "./use-models";
import "./studio.css";

type SessionRow = {
  id: string;
  name?: string;
  cwd?: string;
  modified?: string;
  projectRoot?: string;
  projectKey?: string;
};

type Group = { key: string; name: string; rows: SessionRow[] };

function groupSessions(rows: SessionRow[]): Group[] {
  const map = new Map<string, Group>();
  for (const row of rows) {
    const root = row.projectRoot?.trim() ?? "";
    // Two projects can end in the same folder name; the server's key keeps them apart.
    const key = row.projectKey?.trim() || root || "~";
    const label = root === "" ? "其他会话" : root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || root;
    const group = map.get(key) ?? { key, name: label, rows: [] };
    group.rows.push(row);
    map.set(key, group);
  }
  return [...map.values()]
    .map((group) => ({ ...group, rows: group.rows.sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? "")) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export default function StudioPage() {
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState("");
  const [defaultCwd, setDefaultCwd] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/sessions?summary=1", { cache: "no-store" });
      if (!res.ok) throw new Error(`session list: HTTP ${res.status}`);
      const body = (await res.json()) as { sessions?: SessionRow[] };
      setRows(Array.isArray(body.sessions) ? body.sessions : []);
      setError("");
    } catch (cause) {
      // An empty list and a broken one look the same otherwise.
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The model list is scoped to a directory, and the picker is useless without one:
  // resolve the default before the first paint of the composer rather than waiting for
  // a send. The server's catalogue endpoint refuses a directory that is not an allowed
  // root, and a fresh default folder is one, so it is authorized the same way the rest
  // of the app authorizes a workspace — before the catalogue is asked for.
  const [defaultReady, setDefaultReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string };
        if (cancelled || !res.ok || !body.cwd) return;
        await fetch("/api/cwd/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: body.cwd }),
        });
        if (cancelled) return;
        setDefaultCwd(body.cwd);
        setDefaultReady(true);
      } catch {
        /* the send path retries and reports */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const groups = useMemo(() => groupSessions(rows), [rows]);
  // The picker needs a directory the server will accept, so the typed path goes
  // through the same validation the rest of the app uses; the catalogue is then read
  // for that directory.
  const [validated, setValidated] = useState("");
  useEffect(() => {
    const typed = cwd.trim();
    if (typed === "") {
      setValidated("");
      return;
    }
    // One request per keystroke would be noise; wait for a pause.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch("/api/cwd/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: typed }),
          });
          const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
          if (!res.ok || body.error) {
            setValidated("");
            return;
          }
          setValidated(body.cwd ?? typed);
        } catch {
          setValidated("");
        }
      })();
    }, 350);
    return () => clearTimeout(timer);
  }, [cwd]);

  const models = useModels(validated || (defaultReady ? defaultCwd : ""), true);

  const start = async () => {
    const text = prompt.trim();
    if (text === "" || sending) return;
    setSending(true);
    setError("");
    try {
      // The server requires a directory; a fetch still in flight must not turn a send
      // into a 400, so resolve it here when it is not known yet.
      let target = validated || (defaultReady ? defaultCwd : "");
      if (target === "") {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `default-cwd: HTTP ${res.status}`);
        target = body.cwd ?? "";
        if (target === "") throw new Error("服务器没有返回默认工作目录，请手动填写");
        setDefaultCwd(target);
      }

      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: target,
          type: "prompt",
          message: text,
          ...(models.choice
            ? { provider: models.choice.provider, modelId: models.choice.modelId, thinkingLevel: models.choice.thinkingLevel }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        sessionId?: string;
        data?: { sessionId?: string };
        error?: string;
      };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const id = body.sessionId ?? body.data?.sessionId;
      if (!id) throw new Error("服务器没有返回会话 id");
      window.location.href = `/studio/session/${encodeURIComponent(id)}`;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="st-root">
      <aside className="st-rail">
        <div className="st-rail-top">
          <button className="st-icon" title="侧栏开关（未接）" disabled>▤</button>
          <button className="st-icon" title="搜索（未接）" disabled>⌕</button>
        </div>

        <button className="st-new" onClick={() => void load()}>
          <span className="st-plus">↻</span>
          <span>刷新列表</span>
          <span className="st-key">⇧</span>
        </button>

        <div className="st-scroll">
          {groups.map((group) => (
            <div key={group.key} className="st-group">
              <button
                className="st-folder"
                onClick={() => setCollapsed((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
              >
                <span className={`st-caret${collapsed[group.key] ? " is-closed" : ""}`}>▸</span>
                <span className="st-folder-name">{group.name}</span>
                <span className="st-count">{group.rows.length}</span>
              </button>
              {!collapsed[group.key] &&
                group.rows.map((row) => (
                  <a key={row.id} className="st-row" href={`/studio/session/${encodeURIComponent(row.id)}`}>
                    {row.name?.trim() || row.id.slice(0, 22)}
                  </a>
                ))}
            </div>
          ))}
          {groups.length === 0 && <div className="st-empty">还没有会话</div>}
        </div>

        <div className="st-rail-foot">
          <span className="st-avatar">L</span>
          <span className="st-user">Lucas</span>
          <button className="st-icon" title="通知（未接）" disabled>◔</button>
        </div>
      </aside>

      <main className="st-main">
        <div className="st-hero">
          <div className="st-mark">✦</div>
          <h1 className="st-greeting">这个代码修完，今天就收工</h1>

          <div className="st-composer">
            <textarea
              className="st-input"
              placeholder="输入 @ 引用插件、子 Agent、文件和文件夹"
              value={prompt}
              rows={2}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void start();
                }
              }}
            />
            <div className="st-bar">
              <button className="st-tool" title="附件（未接）" disabled>＋</button>
              <button className="st-tool" title="工具（未接）" disabled>⌗</button>
              <span className="st-perm">始终授权</span>
              <span className="st-spacer" />
              <ModelPicker
                rows={models.rows}
                choice={models.choice}
                levels={models.levels}
                onModel={models.selectModel}
                onLevel={models.selectLevel}
                disabled={sending}
              />
              <button className="st-tool" title="语音（未接）" disabled>◍</button>
              <button className="st-send" onClick={() => void start()} disabled={sending} title="发送">
                {sending ? "…" : "↑"}
              </button>
            </div>
          </div>

          <div className="st-meta">
            <input
              className="st-cwd"
              placeholder="工作目录（留空用默认）"
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
            />
            <span className="st-chip">本地</span>
          </div>

          {error !== "" && <div className="st-error">{error}</div>}
          {models.error !== "" && <div className="st-error">{models.error}</div>}
        </div>
      </main>
    </div>
  );
}
