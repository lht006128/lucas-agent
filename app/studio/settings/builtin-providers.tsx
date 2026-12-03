"use client";

// Settings › 供应商 › 内置供应商: the providers pi itself ships. They are not entries in
// `models.json` — the SDK knows them, and only their credential is stored — so this
// list comes from `/api/auth/providers` and writes go through `/api/auth/*`, never
// through the models.json editor above. Without it the studio could only ever show
// providers the user typed in by hand, and Anthropic/OpenAI/DeepSeek… were invisible.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Spinner } from "../ui/controls";
import { Dialog, useToast } from "../ui/overlay";

interface ApiKeyProvider {
  id: string;
  displayName: string;
  configured: boolean;
  source?: string;
  modelCount: number;
  supportsOAuth: boolean;
}

interface OAuthProvider {
  id: string;
  name: string;
  loggedIn: boolean;
  supportsApiKey: boolean;
}

/** One row's worth of provider, whichever way it signs in. */
interface Row {
  id: string;
  name: string;
  configured: boolean;
  oauth: boolean;
  apiKey: boolean;
  modelCount: number;
  /** The credential source pi reported, e.g. `auth.json`. */
  source?: string;
}

/** What the paste box is asking for, per phase of the server's SSE flow. */
type LoginState =
  | { phase: "idle" }
  | { phase: "connecting" }
  | { phase: "waiting"; message: string }
  | { phase: "paste"; message: string; url: string | null; instructions: string | null; token: string }
  | { phase: "device"; userCode: string; verificationUri: string }
  | { phase: "error"; message: string };

export function BuiltinProvidersSection() {
  const { push } = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [keyFor, setKeyFor] = useState<Row | null>(null);
  const [keyValue, setKeyValue] = useState("");
  const [busy, setBusy] = useState("");
  const [login, setLogin] = useState<{ row: Row; state: LoginState; code: string } | null>(null);
  const stream = useRef<EventSource | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/providers", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as {
        oauthProviders?: OAuthProvider[];
        apiKeyProviders?: ApiKeyProvider[];
        error?: string;
      };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const byId = new Map<string, Row>();
      for (const provider of body.apiKeyProviders ?? []) {
        byId.set(provider.id, {
          id: provider.id,
          name: provider.displayName,
          configured: provider.configured,
          oauth: provider.supportsOAuth,
          apiKey: true,
          modelCount: provider.modelCount,
          ...(provider.source ? { source: provider.source } : {}),
        });
      }
      for (const provider of body.oauthProviders ?? []) {
        const existing = byId.get(provider.id);
        byId.set(provider.id, {
          id: provider.id,
          name: existing?.name ?? provider.name,
          configured: Boolean(existing?.configured) || provider.loggedIn,
          oauth: true,
          apiKey: existing?.apiKey ?? provider.supportsApiKey,
          modelCount: existing?.modelCount ?? 0,
          ...(existing?.source ? { source: existing.source } : {}),
        });
      }
      setRows([...byId.values()].sort((a, b) => a.name.localeCompare(b.name)));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A sign-in stream outlives the dialog unless it is closed with it.
  useEffect(() => {
    return () => {
      stream.current?.close();
      stream.current = null;
    };
  }, []);

  const visible = useMemo(() => {
    if (rows === null) return [];
    const needle = query.trim().toLowerCase();
    if (needle === "") return rows;
    return rows.filter((row) => `${row.name} ${row.id}`.toLowerCase().includes(needle));
  }, [rows, query]);

  const saveKey = async () => {
    if (keyFor === null || keyValue.trim() === "") return;
    setBusy(`key:${keyFor.id}`);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(keyFor.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: keyValue.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push(`已保存 ${keyFor.name} 的密钥`);
      setKeyFor(null);
      setKeyValue("");
      await load();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy("");
    }
  };

  const forget = async (row: Row) => {
    setBusy(`forget:${row.id}`);
    try {
      // OAuth and API-key credentials are stored differently; each endpoint only
      // clears its own kind, so clearing the wrong one answers 409 rather than
      // silently leaving the user signed in.
      const res = row.oauth
        ? await fetch(`/api/auth/logout/${encodeURIComponent(row.id)}`, { method: "POST" })
        : await fetch(`/api/auth/api-key/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push(`已移除 ${row.name} 的凭据`);
      await load();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy("");
    }
  };

  /** Start the server's OAuth flow and follow its SSE events. */
  const startLogin = (row: Row) => {
    stream.current?.close();
    setLogin({ row, state: { phase: "connecting" }, code: "" });
    const events = new EventSource(`/api/auth/login/${encodeURIComponent(row.id)}`);
    stream.current = events;
    events.onmessage = (event) => {
      const data = JSON.parse(event.data) as {
        type: string;
        url?: string;
        instructions?: string | null;
        token?: string;
        message?: string;
        userCode?: string;
        verificationUri?: string;
      };
      if (data.type === "auth") {
        setLogin({
          row,
          state: { phase: "paste", message: data.message ?? "在打开的页面里完成登录，然后把跳转后的地址粘回来。", url: data.url ?? null, instructions: data.instructions ?? null, token: data.token ?? "" },
          code: "",
        });
        if (data.url) window.open(data.url, "_blank", "noopener,noreferrer");
      } else if (data.type === "device_code") {
        setLogin({
          row,
          state: { phase: "device", userCode: data.userCode ?? "", verificationUri: data.verificationUri ?? "" },
          code: "",
        });
      } else if (data.type === "prompt_request") {
        setLogin({
          row,
          state: { phase: "paste", message: data.message ?? "把授权码粘进来。", url: null, instructions: null, token: data.token ?? "" },
          code: "",
        });
      } else if (data.type === "progress" || data.type === "select_request") {
        setLogin({ row, state: { phase: "waiting", message: data.message ?? "登录中…" }, code: "" });
      } else if (data.type === "success") {
        events.close();
        stream.current = null;
        setLogin(null);
        push(`${row.name} 已登录`);
        void load();
      } else if (data.type === "error") {
        events.close();
        stream.current = null;
        setLogin({ row, state: { phase: "error", message: data.message ?? "登录失败" }, code: "" });
      } else if (data.type === "cancelled") {
        events.close();
        stream.current = null;
        setLogin(null);
      }
    };
    events.onerror = () => {
      events.close();
      stream.current = null;
      setLogin((was) => (was === null ? was : { ...was, state: { phase: "error", message: "登录流已断开" } }));
    };
  };

  const submitCode = async () => {
    if (login === null || login.state.phase !== "paste" || login.code.trim() === "") return;
    const { row, state } = login;
    if (state.phase !== "paste") return;
    setLogin({ ...login, state: { phase: "waiting", message: "正在校验…" }, code: login.code });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(row.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: state.token, code: login.code.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      // The stream answers with `success`, which closes the dialog.
    } catch (cause) {
      setLogin({ row, state: { phase: "error", message: cause instanceof Error ? cause.message : String(cause) }, code: login.code });
    }
  };

  if (error !== "") return <div className="s-error-bar">{error}</div>;
  if (rows === null) {
    return (
      <div className="s-settings-loading">
        <Spinner /> 读取内置供应商…
      </div>
    );
  }

  return (
    <>
      <div className="s-settings-group">
        <div className="s-settings-group-head">
          <div className="s-label">内置供应商 · {rows.length}</div>
          <span className="s-hint">pi 自带的接口；这里只存凭据，模型内置</span>
        </div>
        <input
          className="s-input"
          style={{ width: "100%", marginBottom: 6 }}
          data-role="builtin-provider-filter"
          placeholder="搜索供应商"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {visible.length === 0 && <p className="s-hint">没有匹配的供应商。</p>}
        {visible.map((row) => (
          <div key={row.id} className="s-settings-list-row" data-role="builtin-provider-row" data-provider={row.id}>
            <div className="s-setting-text">
              <div className="s-label">
                {row.name}
                <span className="s-hint"> · {row.id}</span>
                {row.configured && <span className="s-hint"> · 已配置</span>}
              </div>
              <div className="s-hint">
                {row.modelCount > 0 ? `${row.modelCount} 个模型` : "无内置模型"}
                {row.oauth ? " · 支持登录" : ""}
                {row.source ? ` · ${row.source}` : ""}
              </div>
            </div>
            <div className="s-settings-list-actions">
              {row.oauth && (
                <button
                  type="button"
                  className="s-chip-btn"
                  data-role="builtin-provider-login"
                  disabled={busy !== ""}
                  onClick={() => startLogin(row)}
                >
                  登录
                </button>
              )}
              {row.apiKey && (
                <button
                  type="button"
                  className="s-chip-btn"
                  data-role="builtin-provider-key"
                  disabled={busy !== ""}
                  onClick={() => {
                    setKeyValue("");
                    setKeyFor(row);
                  }}
                >
                  设置密钥
                </button>
              )}
              {row.configured && (
                <button
                  type="button"
                  className="s-chip-btn"
                  data-role="builtin-provider-forget"
                  disabled={busy !== ""}
                  onClick={() => void forget(row)}
                >
                  移除凭据
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {keyFor !== null && (
        <Dialog
          open
          title={`${keyFor.name} 的密钥`}
          width={460}
          onClose={() => setKeyFor(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setKeyFor(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                data-role="builtin-provider-key-save"
                disabled={keyValue.trim() === "" || busy !== ""}
                onClick={() => void saveKey()}
              >
                保存
              </Button>
            </>
          }
        >
          <div className="s-profile-form">
            <p className="s-hint">密钥存进 pi 的凭据文件，不进 models.json，也不会写进项目。</p>
            <input
              className="s-input"
              style={{ width: "100%" }}
              type="password"
              autoFocus
              value={keyValue}
              placeholder="sk-…"
              onChange={(event) => setKeyValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && keyValue.trim() !== "") void saveKey();
              }}
            />
          </div>
        </Dialog>
      )}

      {login !== null && (
        <Dialog
          open
          title={`登录 ${login.row.name}`}
          width={480}
          onClose={() => {
            stream.current?.close();
            stream.current = null;
            setLogin(null);
          }}
          footer={
            login.state.phase === "paste" ? (
              <>
                <Button variant="ghost" onClick={() => setLogin(null)}>
                  取消
                </Button>
                <Button variant="primary" data-role="builtin-provider-code" disabled={login.code.trim() === ""} onClick={() => void submitCode()}>
                  提交
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setLogin(null)}>
                关闭
              </Button>
            )
          }
        >
          <div className="s-profile-form">
            {login.state.phase === "connecting" && <p className="s-hint">正在连接登录服务…</p>}
            {login.state.phase === "waiting" && <p className="s-hint">{login.state.message}</p>}
            {login.state.phase === "error" && <div className="s-error-bar">{login.state.message}</div>}
            {login.state.phase === "device" && (
              <p className="s-hint">
                在 {login.state.verificationUri} 输入代码 <strong>{login.state.userCode}</strong>，完成后这里会自动继续。
              </p>
            )}
            {login.state.phase === "paste" && (
              <>
                <p className="s-hint">{login.state.message}</p>
                {login.state.instructions && <p className="s-hint">{login.state.instructions}</p>}
                {login.state.url && (
                  <a className="s-hint" href={login.state.url} target="_blank" rel="noopener noreferrer">
                    重新打开登录页面
                  </a>
                )}
                <input
                  className="s-input"
                  style={{ width: "100%" }}
                  autoFocus
                  value={login.code}
                  placeholder="粘贴跳转后的地址或授权码"
                  onChange={(event) => setLogin({ ...login, code: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && login.code.trim() !== "") void submitCode();
                  }}
                />
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}