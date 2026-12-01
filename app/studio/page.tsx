"use client";

// A new front end, written from scratch: no class names, tokens or layout from the
// Pi Web UI are used here. It talks to the same server (the session list and
// `/api/agent/new`), so the old interface stays available at `/` while this one is
// built out.
import { useCallback, useEffect, useMemo, useState } from "react";
import "./studio.css";

type SessionRow = {
  id: string;
  name?: string;
  cwd?: string;
  modified?: string;
  projectRoot?: string;
  projectKey?: string;
};

type Group = { name: string; rows: SessionRow[] };

const NAV = [
  { label: "新建任务", icon: "＋" },
  { label: "Mini App", icon: "▦" },
  { label: "插件 · 技能", icon: "✧" },
  { label: "定时", icon: "◷" },
  { label: "资料空间", icon: "▤" },
  { label: "网站", icon: "▣" },
  { label: "远程", icon: "⌁" },
];

const CAPS = [
  { label: "图片生成", badge: "New", tone: "new" },
  { label: "视频生成", badge: "H3", tone: "h3" },
  { label: "编程开发", badge: "", tone: "" },
  { label: "Vibe Coding", badge: "", tone: "" },
  { label: "问问 MCode", badge: "", tone: "" },
];

function groupSessions(rows: SessionRow[]): Group[] {
  const map = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const root = row.projectRoot?.trim() ?? "";
    // A project is its directory: the last segment is the name a person recognises.
    const name = root === "" ? "未分组" : root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || root;
    const list = map.get(name) ?? [];
    list.push(row);
    map.set(name, list);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, rows: list.sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? "")) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export default function StudioPage() {
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/sessions?summary=1", { cache: "no-store" });
      if (!res.ok) throw new Error(`session list: HTTP ${res.status}`);
      const body = (await res.json()) as { sessions?: SessionRow[] };
      setRows(Array.isArray(body.sessions) ? body.sessions : []);
    } catch (cause) {
      // An empty list and a broken one look the same otherwise.
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  const [defaultCwd, setDefaultCwd] = useState("");
  useEffect(() => {
    void fetch("/api/default-cwd", { method: "POST", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { cwd?: string } | null) => setDefaultCwd(body?.cwd ?? ""))
      .catch(() => setDefaultCwd(""));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => groupSessions(rows), [rows]);

  const start = async () => {
    const text = prompt.trim();
    if (text === "" || sending) return;
    setSending(true);
    setError("");
    try {
      // The directory is required by the server; arriving before the mount fetch
      // resolved must not turn a send into a 400.
      let target = cwd.trim() || defaultCwd;
      if (target === "") {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string };
        target = body.cwd ?? "";
        if (target !== "") setDefaultCwd(target);
      }
      if (target === "") throw new Error("无法确定工作目录，请填写一个");
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: target, type: "prompt", message: text }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        sessionId?: string;
        data?: { sessionId?: string };
        error?: string;
      };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      // The id is returned at the top level; `data` is the command's own result.
      const id = body.sessionId ?? body.data?.sessionId;
      // The conversation view is still the old UI; this front end owns the entry point
      // until its own transcript is written.
      if (id) window.location.href = `/?session=${encodeURIComponent(id)}`;
      else setPrompt("");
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
          <button className="st-icon" title="切换侧栏" aria-label="切换侧栏">▤</button>
          <button className="st-icon" title="搜索" aria-label="搜索">⌕</button>
        </div>

        <nav className="st-nav">
          {NAV.map((item) => (
            <button key={item.label} className="st-nav-item">
              <span className="st-nav-icon">{item.icon}</span>
              <span>{item.label}</span>
              {item.label === "新建任务" && <span className="st-nav-hint">⇧</span>}
            </button>
          ))}
        </nav>

        <div className="st-scroll">
          {groups.length > 0 && (
            <div className="st-group-title">
              <span>项目</span>
            </div>
          )}
          {groups.map((group) => (
            <div key={group.name} className="st-group">
              <button
                className="st-folder"
                onClick={() => setCollapsed((prev) => ({ ...prev, [group.name]: !prev[group.name] }))}
              >
                <span className="st-folder-icon">▸</span>
                <span>{group.name}</span>
              </button>
              {!collapsed[group.name] &&
                group.rows.slice(0, 12).map((row) => (
                  <a key={row.id} className="st-row" href={`/?session=${encodeURIComponent(row.id)}`}>
                    {row.name?.trim() || row.id.slice(0, 24)}
                  </a>
                ))}
            </div>
          ))}
        </div>

        <div className="st-rail-foot">
          <span className="st-avatar">L</span>
          <span className="st-user">Lucas</span>
          <button className="st-icon" title="通知" aria-label="通知">◔</button>
        </div>
      </aside>

      <main className="st-main">
        <div className="st-hero">
          <div className="st-mark">◆</div>
          <h1 className="st-greeting">这个代码修完，今天就收工</h1>

          <div className="st-composer">
            <textarea
              className="st-input"
              placeholder="输入 @ 引用插件、子 Agent、文件和文件夹"
              value={prompt}
              rows={2}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void start();
                }
              }}
            />
            <div className="st-bar">
              <button className="st-tool" title="添加">＋</button>
              <button className="st-tool" title="工具">⌗</button>
              <span className="st-perm">◷ 始终授权</span>
              <span className="st-spacer" />
              <span className="st-model">M3.1-Flash <span className="st-dim">max</span> ▾</span>
              <button className="st-tool" title="语音">◍</button>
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
            <span className="st-chip">▤ 本地</span>
          </div>

          {error !== "" && <div className="st-error">{error}</div>}

          <div className="st-caps">
            {CAPS.map((cap) => (
              <button key={cap.label} className="st-cap">
                <span>{cap.label}</span>
                {cap.badge !== "" && <span className={`st-badge st-badge-${cap.tone}`}>{cap.badge}</span>}
              </button>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
