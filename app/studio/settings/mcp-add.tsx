"use client";

// Settings › MCP › add, with the importer's own parse. The server refuses a paste whose
// values are still missing (`fields-incomplete`) and cannot say which fields those are in
// a shape a form can render, so the parse happens here: `parseMcpImport` is a pure
// function, and the fields it returns are exactly what `POST /api/mcp` expects under
// `values`. That is how the old screen's add pane works too.
import { useMemo, useState } from "react";
import { parseMcpImport, referenceableLiteralSecrets, type McpImportField, type McpImportServer } from "@/lib/mcp-import";
import { mcpFieldTakesVariable, mcpImportNoteText } from "@/components/mcp-add-helpers";
import { useI18n } from "@/hooks/useI18n";
import { useToast } from "../ui/overlay";

interface Note {
  code?: string;
  params?: Record<string, string | number>;
}

type ImportNote = Parameters<typeof mcpImportNoteText>[0];

/** A `${NAME}` a provider resolves: letters, digits and underscores, not starting with one. */
const REFERENCE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;


export function McpAddForm({
  cwd,
  onAdded,
  onBusy,
}: {
  cwd: string;
  onAdded: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { push } = useToast();
  const { t } = useI18n();
  const [paste, setPaste] = useState("");
  const [scope, setScope] = useState<"global" | "project">("global");
  const [chosen, setChosen] = useState(0);
  const [name, setName] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  /** Fields whose value is a `${NAME}` reference rather than a literal. */
  const [asReference, setAsReference] = useState<Record<string, boolean>>({});
  const [references, setReferences] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  /** The write was refused because the folder is not trusted: offer to trust and retry. */
  const [needsTrust, setNeedsTrust] = useState(false);
  /** Variables the route wants confirmed before it may send them to a server. */
  const [hostEnvNames, setHostEnvNames] = useState<string[]>([]);
  /** Literal secrets the paste carries, by label (`headers.Authorization`), and the
   *  variable name to store each as — blank keeps it literal. */
  const [secretNames, setSecretNames] = useState<Record<string, string>>({});
  /** The paste is pi's own config syntax, not another client's. */
  const [rawPi, setRawPi] = useState(false);

  // Pure and cheap, but not free: only parse when there is text.
  const parsed = useMemo(() => {
    const text = paste.trim();
    if (text === "") return null;
    try {
      return parseMcpImport(text, rawPi ? { rawPi: true } : {});
    } catch {
      return null;
    }
  }, [paste, rawPi]);

  const servers: McpImportServer[] = parsed?.ok ? parsed.servers : [];
  const server = servers[Math.min(chosen, Math.max(0, servers.length - 1))];
  const fields: McpImportField[] = server?.fields ?? [];
  // A project file is often committed, so a literal secret has to become `${NAME}`
  // before the route will write it there.
  const literalSecrets = server ? referenceableLiteralSecrets(server) : [];
  // The importer's notes are `{ code, params }`; its own renderer turns them into the
  // sentences the rest of the app uses, instead of showing raw codes.
  const noteText = (note: Note) => mcpImportNoteText(note as ImportNote, t, fields);
  const notes: Note[] = parsed === null ? [] : parsed.ok ? [...parsed.notes, ...(server?.notes ?? [])] : parsed.notes;

  // A field that is optional may stay empty (pi then drops what it fills, e.g. an
  // Authorization header, and signs in with OAuth instead).
  const missing = fields.filter((field) => {
    if (asReference[field.id]) {
      const name = (references[field.id] ?? "").trim();
      // The route resolves `only` names like this; refusing here keeps the message
      // readable instead of a server note about an invalid reference.
      return name === "" || !REFERENCE_NAME.test(name);
    }
    // A field with a default is filled by the importer; the form only has to not be wrong.
    if (field.defaultValue !== undefined) return false;
    return !field.optional && (values[field.id] ?? "").trim() === "";
  });

  const submit = async (trustFolder = false) => {
    if (!server) return;
    setSaving(true);
    onBusy(true);
    try {
      const filled: Record<string, string | { reference: string }> = {};
      for (const field of fields) {
        if (asReference[field.id]) {
          const name = (references[field.id] ?? "").trim();
          if (name !== "") filled[field.id] = { reference: name };
          continue;
        }
        const value = (values[field.id] ?? field.defaultValue ?? "").trim();
        if (value !== "") filled[field.id] = value;
      }
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          text: paste,
          scope,
          values: filled,
          server: Math.min(chosen, servers.length - 1),
          ...(name.trim() === "" ? {} : { name: name.trim() }),
          rawPi: server.rawPi || rawPi,
          confirmHostEnv: hostEnvNames,
          ...(Object.values(secretNames).some((name) => name.trim() !== "")
            ? {
                secretReferences: Object.fromEntries(
                  Object.entries(secretNames)
                    .map(([label, name]) => [label, name.trim()] as const)
                    .filter(([, name]) => name !== ""),
                ),
              }
            : {}),
          ...(trustFolder ? { trustFolder: true } : {}),
          ...(cwd === "" ? {} : { cwd }),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; reason?: string; notes?: Note[]; names?: string[] };
      if (!res.ok || body.error) {
        // Writing project resources needs the folder trusted. A *fresh* folder can be
        // trusted as part of the write (`trustFolder`); one that must not be trusted on
        // its own (`folder-not-fresh`, a trust too broad to allow) cannot, so saying so
        // is all that is left.
        if (scope === "project" && body.reason === "project-untrusted") {
          setNeedsTrust(true);
          return;
        }
        if (scope === "project" && body.reason === "folder-not-fresh") {
          throw new Error(
            "这个项目现在已有需要信任的内容，不能再随这次添加一起信任：先在上面点「信任此项目」，再添加。",
          );
        }
        if (body.reason === "trust-too-broad") {
          throw new Error("这个目录太宽了：信任它会连带信任它里面的其他目录。");
        }
        // The entry reads variables set on this machine, and pi sends their values to
        // the server's URL: that needs a yes from the person who owns them.
        if (body.reason === "host-env-confirm" && Array.isArray(body.names) && body.names.length > 0) {
          setHostEnvNames(body.names);
          return;
        }
        // Two refusals with a way out, rather than the route's English sentence.
        if (body.reason === "secret-global-only") {
          throw new Error(
            "这段配置含明文密钥，项目文件会被提交进仓库，所以只能存到全局；或者把密钥填成变量引用再添加到本项目。",
          );
        }
        if (body.reason === "name-taken") {
          const taken = (body as { name?: string }).name;
          throw new Error(`已经有一个叫 ${taken ?? "这个名字"} 的服务器，换一个名字再试。`);
        }
        const detail = (body.notes ?? []).map(noteText).filter(Boolean).join("；");
        throw new Error(detail === "" ? (body.error ?? `HTTP ${res.status}`) : `${body.error ?? "无法添加"}：${detail}`);
      }
      push(`已添加 ${name.trim() || server.name}`);
      setPaste("");
      setValues({});
      setAsReference({});
      setReferences({});
      setName("");
      setChosen(0);
      setNeedsTrust(false);
      setHostEnvNames([]);
      setSecretNames({});
      onAdded();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setSaving(false);
      onBusy(false);
    }
  };

  /** Trusting the folder and writing in one step: the route owns that gate
   *  (`trustFolder`), because a folder with nothing to trust cannot be trusted on its
   *  own — `POST /api/project-trust` answers "trust-not-required" there. */
  const trustAndAdd = () => void submit(true);

  return (
    <>
      <div className="s-settings-list-row" style={{ alignItems: "flex-start" }}>
        <div className="s-setting-text" style={{ flex: 1 }}>
          <div className="s-label">添加服务器</div>
          <div className="s-hint">粘一段 URL、一行命令、或整块 mcpServers JSON。</div>
          <label className="s-hint" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
            <input type="checkbox" checked={rawPi} onChange={(event) => setRawPi(event.target.checked)} />
            这是 pi 自己的配置（保留 ${"{VAR}"}、$$ 与 !命令 原样）
          </label>
          <textarea
            className="s-textarea"
            style={{ marginTop: 6, minHeight: 68 }}
            value={paste}
            placeholder='{"mcpServers":{"name":{"command":"npx","args":["-y","pkg"]}}}'
            onChange={(event) => {
              setPaste(event.target.value);
              setChosen(0);
              setValues({});
              // Field ids repeat across pastes (headers.Authorization): a stale reference
              // name would be written for an unrelated server.
              setAsReference({});
              setReferences({});
              setNeedsTrust(false);
              setHostEnvNames([]);
              setSecretNames({});
            }}
          />
        </div>
        <div className="s-settings-list-actions" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <select
            className="s-input"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value === "project" ? "project" : "global");
              // A refusal for one scope says nothing about the other one.
              setNeedsTrust(false);
            }}
          >
            <option value="global">全局</option>
            <option value="project">本项目</option>
          </select>
          <button
            type="button"
            className="s-chip-btn"
            disabled={saving || !server || missing.length > 0 || (scope === "project" && cwd === "")}
            onClick={() => void submit()}
          >
            {saving ? "添加中…" : "添加"}
          </button>
        </div>
      </div>

      {hostEnvNames.length > 0 && (
        <div className="s-error-bar" style={{ flexDirection: "column", alignItems: "flex-start", gap: 6 }}>
          <span>这段配置会读本机环境变量，连上后它们的值会发给对方服务器：{hostEnvNames.join("、")}</span>
          <button type="button" className="s-chip-btn" data-role="confirm-host-env" disabled={saving} onClick={() => void submit()}>
            {saving ? "添加中…" : "同意并添加"}
          </button>
        </div>
      )}

      {needsTrust && (
        <div className="s-error-bar" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span>这个项目还没有被信任，写入 .pi/mcp.json 会被拒绝。</span>
          <button type="button" className="s-chip-btn" data-role="trust-and-add" disabled={saving} onClick={trustAndAdd}>
            {saving ? "处理中…" : "信任并添加"}
          </button>
        </div>
      )}

      {paste.trim() !== "" && parsed !== null && servers.length === 0 && (
        <div className="s-error-bar">
          {notes.length === 0 ? "没看懂这段内容：既不是 URL，也不是命令或 mcpServers JSON。" : notes.map(noteText).join("；")}
        </div>
      )}

      {servers.length > 1 && (
        <div className="s-settings-group">
          <div className="s-label">这段里有 {servers.length} 个服务器，选一个</div>
          <div className="s-seg">
            {servers.map((candidate, index) => (
              <button
                key={`${candidate.name}:${index}`}
                type="button"
                aria-pressed={index === chosen}
                onClick={() => {
                  setChosen(index);
                  setName("");
                  setValues({});
                  setAsReference({});
                  setReferences({});
                  // A confirmation is for one server's variables, not the next one's.
                  setHostEnvNames([]);
                }}
              >
                {candidate.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {server && (
        <div className="s-settings-group">
          <div className="s-settings-list-row">
            <div className="s-setting-text">
              <div className="s-label">名字</div>
              <div className="s-hint">
                {server.source} ·{" "}
                {"command" in server.config
                  ? `${server.config.command} ${(server.config.args ?? []).join(" ")}`
                  : server.config.url}
              </div>
            </div>
            <input
              className="s-input"
              style={{ width: 200 }}
              value={name}
              placeholder={server.name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          {fields.map((field) => (
            <div key={field.id} className="s-settings-list-row">
              <div className="s-setting-text">
                <div className="s-label">{field.label}</div>
                <div className="s-hint">
                  {asReference[field.id]
                    ? "存成变量引用，不会把明文写进配置文件。"
                    : (field.description ?? field.placeholder ?? field.reason)}
                  {field.optional && !asReference[field.id] ? "（可留空）" : ""}
                </div>
              </div>
              <div className="s-settings-list-actions">
                {asReference[field.id] ? (
                  <input
                    className="s-input"
                    style={{ width: 140 }}
                    value={references[field.id] ?? ""}
                    placeholder="GITHUB_TOKEN"
                    onChange={(event) => setReferences((was) => ({ ...was, [field.id]: event.target.value }))}
                  />
                ) : field.kind === "select" ? (
                  <select
                    className="s-input"
                    style={{ width: 200 }}
                    value={values[field.id] ?? field.defaultValue ?? ""}
                    onChange={(event) => setValues((was) => ({ ...was, [field.id]: event.target.value }))}
                  >
                    {(field.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="s-input"
                    style={{ width: 200 }}
                    type={field.kind === "password" ? "password" : "text"}
                    value={values[field.id] ?? ""}
                    placeholder={field.defaultValue ?? field.placeholder ?? ""}
                    onChange={(event) => setValues((was) => ({ ...was, [field.id]: event.target.value }))}
                  />
                )}
                {field.kind !== "select" && mcpFieldTakesVariable(field) && (
                  <button
                    type="button"
                    className="s-chip-btn"
                    data-active={asReference[field.id] ? "true" : undefined}
                    title="存成 ${NAME}，由 pi 在连接时解析"
                    onClick={() => setAsReference((was) => ({ ...was, [field.id]: !was[field.id] }))}
                  >
                    变量
                  </button>
                )}
              </div>
              {asReference[field.id] && !REFERENCE_NAME.test((references[field.id] ?? "").trim()) && (
                <span className="s-hint" style={{ color: "var(--s-danger)" }}>
                  变量名只能是字母、数字和下划线，且不以数字开头
                </span>
              )}
            </div>
          ))}

          {literalSecrets.length > 0 && (
            <div className="s-settings-group">
              <div className="s-label">这段配置里的明文密钥</div>
              <div className="s-hint">
                留空则按原样写入（项目作用域会因此被拒绝）；填一个变量名，就存成 ${"{NAME}"}。
              </div>
              {literalSecrets.map((label) => (
                <div key={label} className="s-settings-list-row">
                  <div className="s-setting-text">
                    <div className="s-label">{label}</div>
                  </div>
                  <input
                    className="s-input"
                    style={{ width: 180 }}
                    value={secretNames[label] ?? ""}
                    placeholder="存成变量（可留空）"
                    onChange={(event) => setSecretNames((was) => ({ ...was, [label]: event.target.value }))}
                  />
                </div>
              ))}
            </div>
          )}

          {notes.length > 0 && (
            <div className="s-hint" style={{ paddingBottom: 4 }}>
              {notes.map(noteText).filter(Boolean).join("；")}
            </div>
          )}
          {missing.length > 0 && <div className="s-hint">还缺：{missing.map((field) => field.label).join("、")}</div>}
        </div>
      )}
    </>
  );
}
