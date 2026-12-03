"use client";

// Settings › Skills / Plugins / Agents / MCP. Each one reads the route the old screen
// reads and writes through the same action, so nothing here is a copy that can drift.
import { useCallback, useEffect, useState } from "react";
import { Switch } from "../ui/controls";
import { useToast } from "../ui/overlay";
import { useSessions } from "../data/sessions";
import { ProfileEditor, type SubagentProfile } from "./profile-editor";
import { TrustRow, useProjectTrust } from "./trust-row";
import { McpAddForm } from "./mcp-add";

// `pi-web-access` is shipped with the app, not installed through /api/plugins,
// so it is shown separately and has no remove/disable controls. The name is
// duplicated from lib/builtin-web-access.ts on purpose: that module imports Node
// modules and cannot be pulled into the client bundle.
const BUILTIN_PLUGINS: { name: string; description: string }[] = [
  { name: "pi-web-access", description: "网页搜索、抓取、GitHub 仓库、PDF 与视频读取" },
];

export function useProjectCwd(): string {
  const [cwd, setCwd] = useState("");
  const { rows } = useSessions();
  const latestSessionCwd = rows[0]?.cwd?.trim() ?? "";
  useEffect(() => {
    let cancelled = false;
    try {
      const stored = localStorage.getItem("lucas-studio-cwd");
      if (stored) {
        setCwd(stored);
        return;
      }
    } catch {
      /* fall through */
    }
    // No stored project: a recent session's folder is a real project and costs nothing,
    // unlike `POST /api/default-cwd`, which creates today's folder as a side effect.
    if (latestSessionCwd !== "") {
      setCwd(latestSessionCwd);
      return;
    }
    void (async () => {
      try {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string };
        if (cancelled || !body.cwd) return;
        // Only a folder the server accepted is usable: the project-scoped routes answer
        // 403 for anything else, which would turn every section into an error bar.
        const check = await fetch("/api/cwd/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: body.cwd }),
        });
        const valid = (await check.json().catch(() => ({}))) as { cwd?: string; error?: string };
        if (cancelled || !check.ok || valid.error) return;
        setCwd(valid.cwd ?? body.cwd);
      } catch {
        /* the sections stay empty with an explanation */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [latestSessionCwd]);
  return cwd;
}

function useJson<T>(url: string, enabled = true): { data: T | null; error: string; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // A different URL is different data: keeping the old rows under the new heading would
    // show another project's skills.
    setData(null);
    setError("");
    if (!enabled || url === "") return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as T & { error?: string };
        if (cancelled) return;
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        setData(body);
        setError("");
      } catch (cause) {
        if (cancelled) return;
        // The stale rows go with the failure: an error next to another project's data
        // reads as if the error were about them.
        setData(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, enabled, tick]);
  return { data, error, reload: useCallback(() => setTick((was) => was + 1), []) };
}

/* ── skills ───────────────────────────────────────────────────────────── */

interface SkillRow {
  name: string;
  description: string;
  filePath: string;
  disableModelInvocation: boolean;
  sourceInfo?: { source?: string; scope?: string };
}

interface SubagentProfileRow {
  name: string;
  displayName: string;
  description?: string;
  scope: "builtin" | "global" | "workspace" | "project";
  enabled?: boolean;
  model?: unknown;
  filePath?: string;
}

export function SkillsSection() {
  const cwd = useProjectCwd();
  const { push } = useToast();
  const trust = useProjectTrust(cwd);
  const url = cwd === "" ? "" : `/api/skills?cwd=${encodeURIComponent(cwd)}`;
  const { data, error, reload } = useJson<{ skills?: SkillRow[]; diagnostics?: unknown[]; projectResourcesLoaded?: boolean }>(url);
  const [installing, setInstalling] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ package: string; installs: string }[] | null>(null);
  const [searching, setSearching] = useState(false);

  const toggle = async (skill: SkillRow, next: boolean) => {
    await toggleMany([skill.filePath], next);
  };

  /** The route takes a list, so a group toggle is the same request with more paths. */
  const toggleMany = async (filePaths: string[], next: boolean) => {
    if (filePaths.length === 0) return;
    try {
      const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePaths, disableModelInvocation: next }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        results?: { filePath: string; error?: string }[];
      };
      const refused = (body.results ?? []).filter((result) => typeof result.error === "string" && result.error !== "");
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      // A batch answers per file: some may have changed while one was refused.
      if (refused.length > 0) {
        if (filePaths.length === 1) throw new Error(refused[0].error ?? "写入被拒");
        push(`${filePaths.length - refused.length} 个已改，${refused.length} 个被拒：${refused[0].error}`, { kind: "error" });
      } else if (filePaths.length > 1) {
        push(next ? `${filePaths.length} 个技能已移出提示` : `${filePaths.length} 个技能已加入提示`);
      }
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  const install = async (name: string) => {
    setInstalling(name);
    try {
      const res = await fetch("/api/skills/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ package: name, scope: "global", cwd }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push(`已安装 ${name}`);
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setInstalling("");
    }
  };

  const search = async () => {
    const text = query.trim();
    if (text === "") return;
    setSearching(true);
    try {
      const res = await fetch("/api/skills/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: text, limit: 12 }),
      });
      const body = (await res.json().catch(() => ({}))) as { results?: { package: string; installs: string }[]; error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setResults(body.results ?? []);
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setSearching(false);
    }
  };

  const skills = data?.skills ?? [];

  return (
    <>
      <div className="s-settings-list-row">
        <div className="s-setting-text">
          <div className="s-label">搜索并安装技能</div>
          <div className="s-hint">从 skills.sh 搜索，安装到全局技能目录。</div>
        </div>
        <div className="s-settings-list-actions">
          <input
            className="s-input"
            style={{ width: 180 }}
            value={query}
            placeholder="例如 pdf"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void search();
            }}
          />
          <button type="button" className="s-chip-btn" disabled={searching || query.trim() === ""} onClick={() => void search()}>
            {searching ? "搜索中…" : "搜索"}
          </button>
        </div>
      </div>

      {results !== null && (
        <div className="s-settings-list">
          {results.length === 0 && <div className="s-hint">没有找到匹配的技能。</div>}
          {results.map((result) => (
            <div key={result.package} className="s-settings-list-row">
              <div className="s-setting-text">
                <div className="s-label">{result.package}</div>
                <div className="s-hint">{result.installs} 次安装</div>
              </div>
              <button
                type="button"
                className="s-chip-btn"
                disabled={installing !== ""}
                onClick={() => void install(result.package)}
              >
                {installing === result.package ? "安装中…" : "安装"}
              </button>
            </div>
          ))}
        </div>
      )}

      {error !== "" && <div className="s-error-bar">{error}</div>}
      {cwd === "" && <p className="s-hint">先打开一个项目，技能按项目加载。</p>}
      {/* An untrusted project's skills are not loaded at all; saying "none" would be
          wrong information. */}
      <TrustRow
        cwd={cwd}
        status={trust.status}
        error={trust.error}
        onChanged={() => {
          trust.reload();
          reload();
        }}
      />
      {data === null && cwd !== "" && <p className="s-hint">读取技能…</p>}
      {data !== null && data.projectResourcesLoaded === false && (
        <p className="s-hint">
          {trust.status?.requiresTrust === true
            ? "这个项目的技能还没加载：先信任项目。"
            : "这个项目的技能没有加载：上面显示了原因，或它的 .pi 配置读不出来。"}
        </p>
      )}
      {data !== null && data.projectResourcesLoaded !== false && skills.length === 0 && (
        <p className="s-hint">这个项目还没有技能。技能放在 `.pi/skills` 或全局 skills 目录里。</p>
      )}

      {/* Group switches: a scope is the unit people actually work with (everything from
          the project, or everything global). */}
      {skills.length > 0 &&
        [...new Set(skills.map((skill) => skill.sourceInfo?.scope ?? "other"))].map((scope) => {
          const group = skills.filter((skill) => (skill.sourceInfo?.scope ?? "other") === scope);
          const allOn = group.every((skill) => !skill.disableModelInvocation);
          return (
            <div key={`bulk:${scope}`} className="s-settings-group-head" style={{ paddingTop: 6 }}>
              <div className="s-label">
                {scope === "user" || scope === "global" ? "全局" : scope === "project" ? "本项目" : scope}
                <span className="s-hint"> · {group.length} 个</span>
              </div>
              <button
                type="button"
                className="s-chip-btn"
                data-role="skills-bulk"
                onClick={() => void toggleMany(group.map((skill) => skill.filePath), allOn)}
              >
                {allOn ? "全部移出提示" : "全部加入提示"}
              </button>
            </div>
          );
        })}

      <div className="s-settings-list">
        {skills.map((skill) => (
          <div key={skill.filePath} className="s-settings-list-row">
            <div className="s-setting-text">
              <div className="s-label">{skill.name}</div>
              <div className="s-hint">{skill.description || skill.filePath}</div>
            </div>
            <div className="s-settings-list-actions">
              <span className="s-hint">{skill.sourceInfo?.scope ?? ""}</span>
              <Switch
                checked={!skill.disableModelInvocation}
                label={`${skill.name} 是否进模型提示`}
                onChange={(next) => void toggle(skill, !next)}
              />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/* ── plugins ──────────────────────────────────────────────────────────── */

interface PluginRow {
  source: string;
  scope: string;
  disabled: boolean;
  /** The package keeps only some of its resources; the single-source switch would drop that. */
  filtered?: boolean;
  version?: string;
  packageName?: string;
  description?: string;
}

export function PluginsSection() {
  const cwd = useProjectCwd();
  const { push } = useToast();
  const trust = useProjectTrust(cwd);
  const url = cwd === "" ? "" : `/api/plugins?cwd=${encodeURIComponent(cwd)}`;
  const { data, error, reload } = useJson<{ packages?: PluginRow[]; totals?: Record<string, number>; projectResourcesLoaded?: boolean }>(url);
  const [source, setSource] = useState("");
  const [working, setWorking] = useState("");

  const post = async (body: Record<string, unknown>, label: string) => {
    setWorking(label);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, cwd }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error ?? `HTTP ${res.status}`);
      push(`${label}完成`);
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setWorking("");
    }
  };

  const packages = data?.packages ?? [];

  return (
    <>
      <div className="s-settings-list-row">
        <div className="s-setting-text">
          <div className="s-label">安装插件</div>
          <div className="s-hint">npm 包名或 git/npm 地址，装到全局。</div>
        </div>
        <div className="s-settings-list-actions">
          <input
            className="s-input"
            style={{ width: 200 }}
            value={source}
            placeholder="@scope/pi-plugin"
            onChange={(event) => setSource(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && source.trim() !== "" && cwd !== "") {
                void post({ action: "install", source: source.trim(), scope: "global" }, "安装");
                setSource("");
              }
            }}
          />
          <button
            type="button"
            className="s-chip-btn"
            data-role="plugins-update-all"
            disabled={working !== "" || cwd === "" || packages.length === 0}
            onClick={() => void post({ action: "update" }, "全部更新")}
          >
            {working === "全部更新" ? "更新中…" : "全部更新"}
          </button>
          <button
            type="button"
            className="s-chip-btn"
            disabled={working !== "" || source.trim() === "" || cwd === ""}
            onClick={() => {
              void post({ action: "install", source: source.trim(), scope: "global" }, "安装");
              setSource("");
            }}
          >
            {working === "安装" ? "安装中…" : "安装"}
          </button>
        </div>
      </div>

      {error !== "" && <div className="s-error-bar">{error}</div>}
      {cwd === "" && <p className="s-hint">先打开一个项目，插件按项目加载。</p>}
      {/* An untrusted project's plugins are not loaded at all. */}
      <TrustRow
        cwd={cwd}
        status={trust.status}
        error={trust.error}
        onChanged={() => {
          trust.reload();
          reload();
        }}
      />
      {data === null && cwd !== "" && <p className="s-hint">读取插件…</p>}
      {data !== null && data.projectResourcesLoaded === false && (
        <p className="s-hint">
          {trust.status?.requiresTrust === true
            ? "这个项目的插件还没加载：先信任项目。"
            : "这个项目的插件没有加载：上面显示了原因，或它的 .pi 配置读不出来。"}
        </p>
      )}
      {data !== null && data.projectResourcesLoaded !== false && packages.length === 0 && (
        <p className="s-hint">没有安装插件。</p>
      )}

      <div className="s-settings-group">
        <div className="s-settings-group-head">
          <div className="s-label">内置插件</div>
          <span className="s-hint">随安装包提供，不可删除或禁用</span>
        </div>
        {BUILTIN_PLUGINS.map((plugin) => (
          <div key={plugin.name} className="s-settings-list-row" data-role="builtin-plugin-row">
            <div className="s-setting-text">
              <div className="s-label">
                {plugin.name}
                <span className="s-hint"> · 内置</span>
              </div>
              <div className="s-hint">{plugin.description}</div>
            </div>
            <span className="s-hint">始终启用</span>
          </div>
        ))}
      </div>

      <div className="s-settings-list">
        {packages.map((plugin) => (
          <div key={plugin.source} className="s-settings-list-row">
            <div className="s-setting-text">
              <div className="s-label">{plugin.packageName ?? plugin.source}</div>
              <div className="s-hint">{[plugin.version, plugin.scope, plugin.description].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="s-settings-list-actions">
              {plugin.filtered ? (
                <span className="s-hint" title="这个包只启用了一部分资源，单包开关会丢掉这个选择">
                  过滤过的包
                </span>
              ) : (
                <Switch
                  checked={!plugin.disabled}
                  label={`${plugin.packageName ?? plugin.source} 已启用`}
                  onChange={(next) =>
                    void post({ action: next ? "enable" : "disable", source: plugin.source, scope: plugin.scope }, next ? "启用" : "禁用")
                  }
                />
              )}
              <button
                type="button"
                className="s-chip-btn"
                disabled={working !== ""}
                onClick={() => void post({ action: "update", source: plugin.source, scope: plugin.scope }, "更新")}
              >
                更新
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/* ── subagents ────────────────────────────────────────────────────────── */

export function AgentsSection() {
  const { push } = useToast();
  const cwd = useProjectCwd();
  const { data, error, reload } = useJson<{ enabled?: boolean; maxConcurrent?: number }>("/api/subagents/settings");
  const profilesUrl = cwd === "" ? "" : `/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`;
  const profiles = useJson<{ profiles?: SubagentProfile[] }>(profilesUrl);
  const [saving, setSaving] = useState(false);
  /** The profile being created or edited, if the editor is open. */
  const [editing, setEditing] = useState<{ profile: SubagentProfileRow | null } | null>(null);
  /** What the user is typing; null shows the server's value again. */
  const [draftConcurrent, setDraftConcurrent] = useState<number | null>(null);

  const write = async (patch: { enabled?: boolean; maxConcurrent?: number }) => {
    setSaving(true);
    try {
      const res = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setSaving(false);
    }
  };

  /** A profile is switched on or off through the same route, per scope. */
  const toggleProfile = async (profile: SubagentProfileRow, enabled: boolean) => {
    try {
      const res = await fetch("/api/subagents/profiles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: profile.scope, name: profile.name, enabled }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      profiles.reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  const removeProfile = async (profile: SubagentProfileRow) => {
    try {
      const res = await fetch("/api/subagents/profiles", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: profile.scope, name: profile.name }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push(`已删除 ${profile.displayName}`);
      profiles.reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  if (error !== "") return <div className="s-error-bar">{error}</div>;
  if (data === null) return <p className="s-hint">读取子 agent 设置…</p>;

  const rows = profiles.data?.profiles ?? [];

  return (
    <>
      <div className="s-settings-list-row">
        <div className="s-setting-text">
          <div className="s-label">允许子 agent</div>
          <div className="s-hint">关掉后模型不能再派发子 agent；已开的会话照旧。</div>
        </div>
        <Switch
          checked={Boolean(data.enabled)}
          disabled={saving}
          label="允许子 agent"
          onChange={(next) => void write({ enabled: next })}
        />
      </div>
      <div className="s-settings-list-row">
        <div className="s-setting-text">
          <div className="s-label">同时运行上限</div>
          <div className="s-hint">一次最多有几个子 agent 在跑。</div>
        </div>
        <input
          className="s-input"
          style={{ width: 88 }}
          type="number"
          min={1}
          value={draftConcurrent ?? data.maxConcurrent ?? 10}
          disabled={saving}
          onChange={(event) => {
            // An emptied field is `""`, which is 0 — not the same as clearing it.
            const raw = event.target.value.trim();
            setDraftConcurrent(raw === "" ? null : Number(raw));
          }}
          onBlur={() => {
            const next = draftConcurrent;
            setDraftConcurrent(null);
            if (typeof next === "number" && Number.isFinite(next) && next >= 1 && next !== data.maxConcurrent) {
              void write({ maxConcurrent: Math.min(32, Math.round(next)) });
            }
          }}
        />
      </div>

      <div className="s-settings-group">
        <div className="s-settings-group-head">
          <div className="s-label">档案</div>
          <button type="button" className="s-chip-btn" disabled={cwd === ""} onClick={() => setEditing({ profile: null })}>
            新建档案
          </button>
        </div>
        {cwd === "" && <p className="s-hint">先打开一个项目，档案按项目加载。</p>}
        {cwd !== "" && profiles.data === null && <p className="s-hint">读取档案…</p>}
        <div className="s-settings-list">
          {rows.map((profile) => (
            <div key={`${profile.scope}:${profile.name}`} className="s-settings-list-row">
              <div className="s-setting-text">
                <div className="s-label">
                  {profile.displayName}
                  <span className="s-hint"> · {profile.scope === "builtin" ? "内置" : profile.scope}</span>
                </div>
                <div className="s-hint">{profile.description || profile.name}</div>
              </div>
              <div className="s-settings-list-actions">
                {profile.scope !== "builtin" && profile.scope !== "workspace" && (
                  <button type="button" className="s-chip-btn" onClick={() => setEditing({ profile })}>
                    编辑
                  </button>
                )}
                {/* A `workspace` profile lives outside the two writable scopes: it cannot be
                    edited, and the route cannot switch it either. */}
                {profile.scope === "workspace" && <span className="s-hint">只读</span>}
                {profile.scope !== "builtin" && profile.scope !== "workspace" && (
                  <button type="button" className="s-chip-btn" onClick={() => void removeProfile(profile)}>
                    删除
                  </button>
                )}
                {/* A `builtin` profile is switched off in `agents/settings.json`, a `workspace`
                    one lives outside both writable scopes and cannot be switched at all. */}
                {profile.scope !== "workspace" && (
                  <Switch
                    checked={profile.enabled !== false}
                    label={`${profile.displayName} 已启用`}
                    onChange={(next) => void toggleProfile(profile, next)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
        {profiles.error !== "" && <div className="s-error-bar">{profiles.error}</div>}
      </div>

      {editing !== null && (
        <ProfileEditor
          profile={editing.profile as SubagentProfile | null}
          cwd={cwd}
          onClose={() => setEditing(null)}
          onSaved={(message, options) => {
            push(message, options);
            setEditing(null);
            profiles.reload();
          }}
        />
      )}
    </>
  );
}

/* ── MCP ──────────────────────────────────────────────────────────────── */

interface McpServerRow {
  name: string;
  scope: "global" | "project";
  enabled: boolean;
  exposure?: string;
  transport?: string;
  /** `url` for HTTP servers, `command` + `args` for stdio ones. */
  command?: string;
  args?: string[];
  url?: string;
  description?: string;
  invalidError?: string;
  signedIn?: boolean;
  usesOAuth?: boolean;
  toolExposureCount?: number;
}

interface McpOverview {
  mcp?: { available?: boolean };
  files?: { scope: string; path: string; exists: boolean; problems?: string[] }[];
  servers?: McpServerRow[];
}

export function McpSection() {
  const cwd = useProjectCwd();
  const { push } = useToast();
  const url = `/api/mcp${cwd === "" ? "" : `?cwd=${encodeURIComponent(cwd)}`}`;
  const { data, error, reload } = useJson<McpOverview>(url);
  const trust = useProjectTrust(cwd);
  const [busy, setBusy] = useState("");

  const action = async (body: Record<string, unknown>, label: string) => {
    setBusy(label);
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...(cwd === "" ? {} : { cwd }) }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        /** `set-enabled` answers per server, and can refuse one of them. */
        results?: { name?: string; error?: string }[];
      };
      const refused = (payload.results ?? []).find((result) => typeof result.error === "string" && result.error !== "");
      if (!res.ok || payload.error || refused) {
        throw new Error(refused?.error ?? payload.error ?? `HTTP ${res.status}`);
      }
      reload();
      return true;
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      return false;
    } finally {
      setBusy("");
    }
  };

  /** OAuth: open the page, then poll the flow until it ends. */
  const signIn = async (server: McpServerRow) => {
    setBusy(`signin:${server.name}`);
    try {
      const start = await fetch("/api/mcp/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: server.scope, name: server.name, ...(cwd === "" ? {} : { cwd }) }),
      });
      const flow = (await start.json().catch(() => ({}))) as {
        flowId?: string;
        authorizationUrl?: string;
        phase?: string;
        error?: string;
      };
      if (!start.ok || flow.error || !flow.flowId) throw new Error(flow.error ?? `HTTP ${start.status}`);
      let opened = Boolean(flow.authorizationUrl);
      if (flow.authorizationUrl) window.open(flow.authorizationUrl, "_blank", "noopener");
      // A flow lives 300 s on the server (`MCP_SIGN_IN_TTL_MS`); polling for less would
      // report a timeout while the sign-in is still going to succeed.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        const res = await fetch(`/api/mcp/sign-in/${encodeURIComponent(flow.flowId)}`, { cache: "no-store" });
        const state = (await res.json().catch(() => ({}))) as {
          phase?: string;
          error?: string;
          authorizationUrl?: string;
        };
        if (!res.ok) throw new Error(state.error ?? `登录流已结束（HTTP ${res.status}）`);
        if (!opened && state.authorizationUrl) {
          opened = true;
          window.open(state.authorizationUrl, "_blank", "noopener");
          push("已打开登录页面，完成后这里会自动更新");
        }
        if (state.phase === "done") {
          push(`${server.name} 已登录`);
          reload();
          return;
        }
        if (state.phase === "failed" || state.phase === "cancelled" || state.phase === "expired") {
          throw new Error(state.error ?? `登录未完成（${state.phase}）`);
        }
        // `connecting`, `starting`, `authorize`, `finishing`: still working.
      }
      throw new Error("登录超时");
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy("");
    }
  };

  /** Remove a server, offering the route's own undo while it is still valid. */
  const remove = async (server: McpServerRow) => {
    setBusy(`remove:${server.name}`);
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", scope: server.scope, name: server.name, ...(cwd === "" ? {} : { cwd }) }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; undo?: string | { token?: string } };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      reload();
      const token = typeof body.undo === "string" ? body.undo : body.undo?.token;
      if (typeof token === "string" && token !== "") {
        push(`已删除 ${server.name}`, { action: { label: "撤销", onSelect: () => void undo(token) }, ttlMs: 60_000 });
      } else {
        push(`已删除 ${server.name}`);
      }
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy("");
    }
  };

  const undo = async (token: string) => {
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo", token, ...(cwd === "" ? {} : { cwd }) }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push("已撤销");
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  const test = async (server: McpServerRow) => {
    setBusy(`test:${server.name}`);
    try {
      const res = await fetch("/api/mcp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: server.scope, name: server.name, ...(cwd === "" ? {} : { cwd }) }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        result?: { state?: "connected" | "failed" | "needs-auth"; toolCount?: number; error?: string };
      };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const state = body.result?.state;
      if (state === "connected") push(`连接成功 · ${body.result?.toolCount ?? 0} 个工具`);
      else if (state === "needs-auth") push("需要登录才能连接这个服务器", { kind: "error" });
      else push(`连接失败${body.result?.error ? `：${body.result.error}` : ""}`, { kind: "error" });
      reload();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy("");
    }
  };

  if (error !== "") return <div className="s-error-bar">{error}</div>;
  if (data === null) return <p className="s-hint">读取 MCP 配置…</p>;

  const servers = data.servers ?? [];
  const files = data.files ?? [];

  return (
    <>
      {/* A project that declares MCP servers is not connected until the folder is
          trusted; writing into it is refused for the same reason. */}
      <TrustRow
        cwd={cwd}
        status={trust.status}
        error={trust.error}
        onChanged={() => {
          trust.reload();
          reload();
        }}
      />

      <McpAddForm cwd={cwd} onAdded={reload} onBusy={(next) => setBusy(next ? "add" : "")} />

      {servers.length === 0 && (
        <p className="s-hint">
          还没有配置 MCP 服务器。上面的输入框可以直接加（全局文件：
          {files.find((file) => file.scope === "global")?.path ?? "~/.pi/agent/mcp.json"}）。
        </p>
      )}
      <div className="s-settings-list">
        {servers.map((server) => (
          <div key={`${server.scope}:${server.name}`} className="s-settings-list-row">
            <div className="s-setting-text">
              <div className="s-label">
                {server.name}
                <span className="s-hint"> · {server.scope === "global" ? "全局" : "项目"}</span>
              </div>
              <div className="s-hint">
                {[server.transport, server.exposure, server.url ?? [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")]
                  .filter(Boolean)
                  .join(" · ")}
                {server.toolExposureCount ? ` · ${server.toolExposureCount} 个工具单独暴露` : ""}
                {server.usesOAuth ? (server.signedIn ? " · 已登录" : " · 未登录") : ""}
              </div>
              {server.description && <div className="s-hint">{server.description}</div>}
              {server.invalidError && (
                <div className="s-hint" style={{ color: "var(--s-danger)" }}>
                  {server.invalidError}
                </div>
              )}
            </div>
            <div className="s-settings-list-actions">
              {server.usesOAuth && (
                <button
                  type="button"
                  className="s-chip-btn"
                  disabled={busy !== ""}
                  onClick={() => void (server.signedIn ? action({ action: "sign-out", scope: server.scope, name: server.name }, `signout:${server.name}`) : signIn(server))}
                >
                  {busy === `signin:${server.name}` ? "登录中…" : server.signedIn ? "退出登录" : "登录"}
                </button>
              )}
              <button
                type="button"
                className="s-chip-btn"
                disabled={busy !== ""}
                onClick={() => void test(server)}
              >
                {busy === `test:${server.name}` ? "测试中…" : "测试"}
              </button>
              <button
                type="button"
                className="s-chip-btn"
                disabled={busy !== ""}
                onClick={() => void remove(server)}
              >
                删除
              </button>
              <Switch
                checked={server.enabled}
                disabled={busy !== ""}
                label={`${server.name} 已启用`}
                onChange={(next) =>
                  void action(
                    { action: "set-enabled", enabled: next, servers: [{ scope: server.scope, name: server.name }] },
                    `toggle:${server.name}`,
                  )
                }
              />
            </div>
          </div>
        ))}
      </div>

      {files.length > 0 && (
        <div className="s-settings-group">
          <div className="s-label">配置文件</div>
          {files.map((file) => (
            <div key={file.path} className="s-hint" style={{ fontFamily: "var(--s-mono)" }}>
              {file.exists ? "✓" : "—"} {file.path}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
