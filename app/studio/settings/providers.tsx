"use client";

// Settings › 供应商: where a model endpoint is actually added. `models.json` is the only
// place pi reads a provider from, so this pane is a small editor for it: one entry per
// provider (id, API flavour, base URL, key) plus the models that endpoint serves.
//
// Two endpoints do the network work, and both are the server's: `discover` asks the
// provider for its model list (that also proves the URL and key work), and
// `models/refresh` makes pi re-read the file so the picker sees the change.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, SettingRow, Spinner, Switch } from "../ui/controls";
import { ConfirmDialog, Dialog, useToast } from "../ui/overlay";

/** The API flavours pi can talk to; the label is what the picker shows. */
const API_OPTIONS: { value: string; label: string; hint: string }[] = [
  { value: "openai-completions", label: "OpenAI 兼容（chat/completions）", hint: "Ollama、LM Studio、vLLM、多数中转站" },
  { value: "openai-responses", label: "OpenAI Responses", hint: "/v1/responses 的网关" },
  { value: "azure-openai-responses", label: "Azure OpenAI", hint: "Azure 的 deployment 端点" },
  { value: "anthropic-messages", label: "Anthropic Messages", hint: "Claude 直连或兼容代理" },
  { value: "google-generative-ai", label: "Google Generative AI", hint: "Gemini" },
];

interface ProviderModel {
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}

interface ProviderEntry {
  name?: string;
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  models?: ProviderModel[];
  headers?: Record<string, string>;
  oauth?: unknown;
  compat?: unknown;
  [key: string]: unknown;
}

type ModelsConfig = { providers?: Record<string, ProviderEntry>; [key: string]: unknown };

interface Discovered {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: string[];
}

function maskKey(key: string | undefined): string {
  if (typeof key !== "string" || key.trim() === "") return "未设置";
  const trimmed = key.trim();
  if (trimmed.length <= 8) return "已设置";
  return `已设置 · …${trimmed.slice(-4)}`;
}

function providerLabel(id: string, entry: ProviderEntry): string {
  const name = typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : id;
  return name;
}

export function ProvidersSection() {
  const { push } = useToast();
  const [config, setConfig] = useState<ModelsConfig | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<{ id: string; entry: ProviderEntry; isNew: boolean } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/models-config", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as ModelsConfig & { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setConfig(body);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Writing the whole file is the API's contract: read, change one entry, put it back. */
  const write = useCallback(
    async (next: ModelsConfig, label: string) => {
      setBusy(label);
      try {
        const res = await fetch("/api/models-config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        // The model picker reads a catalogue built from this file.
        await fetch("/api/models/refresh", { method: "POST" }).catch(() => {});
        await load();
        push("已保存 models.json");
        return true;
      } catch (cause) {
        push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
        return false;
      } finally {
        setBusy("");
      }
    },
    [load, push],
  );

  const providers = useMemo(() => Object.entries(config?.providers ?? {}), [config]);

  if (error !== "") return <div className="s-error-bar">{error}</div>;
  if (config === null) {
    return (
      <div className="s-settings-loading">
        <Spinner /> 读取 models.json…
      </div>
    );
  }

  return (
    <>
      <div className="s-settings-list-row">
        <div className="s-setting-text">
          <div className="s-label">添加供应商</div>
          <div className="s-hint">
            一个供应商就是 models.json 里的一段：接口地址、密钥、以及这个地址提供的模型。密钥也可以写成{" "}
            <code>${"{VAR}"}</code>，由 pi 在请求时从环境变量读。
          </div>
        </div>
        <Button
          variant="primary"
          size="sm"
          data-role="provider-add"
          onClick={() => setEditing({ id: "", entry: { api: "openai-completions", models: [] }, isNew: true })}
        >
          添加供应商
        </Button>
      </div>

      {providers.length === 0 && <p className="s-hint">还没有配置供应商。上面的按钮加一个，模型选择器才有东西可选。</p>}

      <div className="s-settings-list">
        {providers.map(([id, entry]) => (
          <div key={id} className="s-settings-list-row" data-role="provider-row">
            <div className="s-setting-text">
              <div className="s-label">
                {providerLabel(id, entry)}
                <span className="s-hint"> · {id}</span>
              </div>
              <div className="s-hint">
                {API_OPTIONS.find((option) => option.value === entry.api)?.value ?? entry.api ?? "未指定接口"}
                {entry.baseUrl ? ` · ${entry.baseUrl}` : ""}
                {` · ${Array.isArray(entry.models) ? entry.models.length : 0} 个模型`}
                {` · 密钥 ${maskKey(entry.apiKey)}`}
              </div>
            </div>
            <div className="s-settings-list-actions">
              <button
                type="button"
                className="s-chip-btn"
                data-role="provider-edit"
                disabled={busy !== ""}
                onClick={() => setEditing({ id, entry, isNew: false })}
              >
                编辑
              </button>
              <button type="button" className="s-chip-btn" disabled={busy !== ""} onClick={() => setRemoving(id)}>
                删除
              </button>
            </div>
          </div>
        ))}
      </div>

      {editing !== null && (
        <ProviderEditor
          key={`${editing.id}:${String(editing.isNew)}`}
          state={editing}
          cwdProviders={config.providers ?? {}}
          busy={busy !== ""}
          onClose={() => setEditing(null)}
          onSave={async (id, entry) => {
            const next: ModelsConfig = { ...config, providers: { ...(config.providers ?? {}) } };
            next.providers![id] = entry;
            const saved = await write(next, `save:${id}`);
            if (saved) setEditing(null);
          }}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        title="删除这个供应商？"
        body={`「${removing ?? ""}」会从 models.json 里移除，用它的会话需要重新选模型。`}
        confirmLabel="删除"
        danger
        onConfirm={() => {
          if (removing === null) return;
          const next: ModelsConfig = { ...config, providers: { ...(config.providers ?? {}) } };
          delete next.providers![removing];
          void write(next, `delete:${removing}`);
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

function ProviderEditor({
  state,
  cwdProviders,
  busy,
  onClose,
  onSave,
}: {
  state: { id: string; entry: ProviderEntry; isNew: boolean };
  cwdProviders: Record<string, ProviderEntry>;
  busy: boolean;
  onClose: () => void;
  onSave: (id: string, entry: ProviderEntry) => Promise<void>;
}) {
  const { push } = useToast();
  const [id, setId] = useState(state.id);
  const [api, setApi] = useState(state.entry.api ?? "openai-completions");
  const [baseUrl, setBaseUrl] = useState(state.entry.baseUrl ?? "");
  const [apiKey, setApiKey] = useState(state.entry.apiKey ?? "");
  const [models, setModels] = useState<ProviderModel[]>(Array.isArray(state.entry.models) ? state.entry.models : []);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<Discovered[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  /** Filters the upstream list by id or display name; a provider can serve hundreds. */
  const [filter, setFilter] = useState("");

  // What the filter leaves visible, and whether all of it is already picked. Both
  // bulk actions work on this set, never on the hidden rows: "select all" while a
  // search is typed must not add models the user cannot see.
  const visibleDiscovered = useMemo(() => {
    if (discovered === null) return [];
    const needle = filter.trim().toLowerCase();
    if (needle === "") return discovered;
    return discovered.filter((model) =>
      `${model.id} ${model.name ?? ""}`.toLowerCase().includes(needle),
    );
  }, [discovered, filter]);
  const visiblePicked = visibleDiscovered.filter((model) => picked[model.id]).length;
  const allVisiblePicked = visibleDiscovered.length > 0 && visiblePicked === visibleDiscovered.length;

  const toggleAllVisible = () => {
    const next = !allVisiblePicked;
    setPicked((was) => {
      const merged = { ...was };
      for (const model of visibleDiscovered) merged[model.id] = next;
      return merged;
    });
  };

  const trimmedId = id.trim();
  const validId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmedId);
  const idTaken = validId && trimmedId !== state.id && Object.hasOwn(cwdProviders, trimmedId);
  const canSave = validId && !idTaken && (baseUrl.trim() !== "" || models.length > 0);

  /** Ask the endpoint what it serves; that also proves the URL and the key. */
  const discover = async () => {
    setDiscovering(true);
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerName: trimmedId || "provider",
          provider: {
            ...state.entry,
            api,
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim(),
          },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { models?: Discovered[]; endpoint?: string; error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const list = Array.isArray(body.models) ? body.models : [];
      setDiscovered(list);
      setFilter("");
      // Everything not already configured starts selected: that is the common case.
      const already = new Set(models.map((model) => model.id));
      setPicked(Object.fromEntries(list.filter((model) => !already.has(model.id)).map((model) => [model.id, true])));
      push(`上游返回 ${list.length} 个模型${body.endpoint ? `（${body.endpoint}）` : ""}`);
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setDiscovering(false);
    }
  };

  const addPicked = () => {
    if (!discovered) return;
    const chosen = discovered.filter((model) => picked[model.id]);
    if (chosen.length === 0) {
      // Nothing picked is not a reason to throw away the rest of the form.
      setDiscovered(null);
      setPicked({});
      setFilter("");
      return;
    }
    setModels((was) => {
      const byId = new Map(was.map((model) => [model.id, model]));
      for (const model of chosen) {
        byId.set(model.id, {
          id: model.id,
          name: model.name ?? byId.get(model.id)?.name ?? model.id,
          ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
          ...(model.input ? { input: model.input } : {}),
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
        });
      }
      return [...byId.values()];
    });
    setDiscovered(null);
    setPicked({});
    setFilter("");
  };

  return (
    <Dialog
      open
      title={state.isNew ? "添加供应商" : `编辑 ${state.id}`}
      width={560}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            data-role="provider-save"
            disabled={!canSave || busy}
            onClick={() =>
              void onSave(trimmedId, {
                ...state.entry,
                api,
                baseUrl: baseUrl.trim(),
                // An emptied field removes the key rather than leaving the old one behind.
                ...(apiKey.trim() === "" ? { apiKey: undefined } : { apiKey: apiKey.trim() }),
                models,
              })
            }
          >
            {busy ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="s-profile-form">
        <SettingRow title="标识" hint="models.json 里的键名，模型 id 会以它为前缀；字母数字与 . _ -">
          <input
            className="s-input"
            style={{ width: 200 }}
            value={id}
            placeholder="myprovider"
            disabled={!state.isNew}
            onChange={(event) => setId(event.target.value)}
          />
        </SettingRow>
        {idTaken && <div className="s-hint" style={{ color: "var(--s-danger)" }}>这个标识已经存在。</div>}

        <SettingRow title="接口类型" hint={API_OPTIONS.find((option) => option.value === api)?.hint ?? ""}>
          <select className="s-input" style={{ width: 260 }} value={api} onChange={(event) => setApi(event.target.value)}>
            {API_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </SettingRow>

        <SettingRow title="接口地址" hint="含 /v1，例如 http://127.0.0.1:7863/v1">
          <input
            className="s-input"
            style={{ width: 280 }}
            value={baseUrl}
            placeholder="https://api.example.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </SettingRow>

        <SettingRow title="密钥" hint="直接填，或写成 ${VAR} 由 pi 从环境变量读；Ollama 之类可填任意占位。">
          <input
            className="s-input"
            style={{ width: 220 }}
            type="password"
            value={apiKey}
            placeholder="sk-…"
            onChange={(event) => setApiKey(event.target.value)}
          />
        </SettingRow>

        <div className="s-settings-group">
          <div className="s-settings-group-head">
            <div className="s-label">模型 · {models.length}</div>
            <button type="button" className="s-chip-btn" data-role="provider-discover" disabled={discovering || baseUrl.trim() === ""} onClick={() => void discover()}>
              {discovering ? "读取中…" : "从接口读取模型"}
            </button>
          </div>
          {models.length === 0 && <p className="s-hint">这个供应商还没有模型。读取之后勾选要加进来的。</p>}
          {models.map((model) => (
            <div key={model.id} className="s-settings-list-row" style={{ padding: "6px 0" }}>
              <div className="s-setting-text">
                <div className="s-label">{model.name ?? model.id}</div>
                <div className="s-hint">
                  {model.id}
                  {model.contextWindow ? ` · ${Math.round(model.contextWindow / 1000)}k 上下文` : ""}
                  {model.reasoning ? " · 支持思考" : ""}
                </div>
              </div>
              <button
                type="button"
                className="s-chip-btn"
                onClick={() => setModels((was) => was.filter((entry) => entry.id !== model.id))}
              >
                移除
              </button>
            </div>
          ))}
        </div>

        {discovered !== null && (
          <div className="s-settings-group">
            <div className="s-settings-group-head">
              <div className="s-label">
                上游有 {discovered.length} 个模型
                {visibleDiscovered.length !== discovered.length && ` · 匹配 ${visibleDiscovered.length}`}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button
                  type="button"
                  className="s-chip-btn"
                  data-role="provider-select-all"
                  disabled={visibleDiscovered.length === 0}
                  onClick={toggleAllVisible}
                >
                  {allVisiblePicked ? "取消全选" : "全选"}
                </button>
                <button type="button" className="s-chip-btn" data-role="provider-add-models" onClick={addPicked}>
                  加入选中的 {Object.values(picked).filter(Boolean).length}
                </button>
              </div>
            </div>
            <input
              className="s-input"
              style={{ width: "100%", marginBottom: 6 }}
              data-role="provider-model-filter"
              placeholder="搜索模型 id 或名称"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <div style={{ maxHeight: 220, overflowY: "auto", display: "flex", flexDirection: "column" }}>
              {visibleDiscovered.length === 0 && <p className="s-hint">没有匹配的模型。</p>}
              {visibleDiscovered.map((model) => (
                <label key={model.id} className="s-settings-list-row" style={{ padding: "4px 0" }}>
                  <span className="s-setting-text">
                    <span className="s-label">{model.name ?? model.id}</span>
                    <span className="s-hint">{model.id}</span>
                  </span>
                  <Switch
                    checked={Boolean(picked[model.id])}
                    label={model.id}
                    onChange={(next) => setPicked((was) => ({ ...was, [model.id]: next }))}
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
