"use client";

// The subagent profile editor. A profile is a named set of instructions and permissions
// the model can hand a task to, so the form is flat: what it is called, what it is for,
// what it may use, and how it runs. Everything is sent as one `profile` object to
// `PUT /api/subagents/profiles`, which validates it against the same schema the runtime
// reads, so this form never invents a field.
import { useMemo, useState } from "react";
import { Button, SettingRow, Switch } from "../ui/controls";
import { Dialog } from "../ui/overlay";

export interface SubagentProfile {
  name: string;
  displayName: string;
  description?: string;
  systemPrompt?: string;
  tools?: string[];
  loadSkills?: boolean;
  loadExtensions?: boolean;
  inheritContext?: boolean;
  runInBackground?: boolean;
  promptMode?: "replace" | "append";
  model?: string;
  thinking?: string;
  maxTurns?: number;
  enabled?: boolean;
  scope: "builtin" | "global" | "workspace" | "project";
  filePath?: string;
}

const THINKING = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function ProfileEditor({
  profile,
  cwd,
  onClose,
  onSaved,
}: {
  /** The profile to edit, or null for a new one. */
  profile: SubagentProfile | null;
  /** The project the profile is saved for (empty scope still needs it for validation). */
  cwd: string;
  onClose: () => void;
  onSaved: (message: string, options?: { kind?: "info" | "error" }) => void;
}) {
  const [draftScope, setDraftScope] = useState<"global" | "project">(
    profile && (profile.scope === "project" || profile.scope === "workspace") ? "project" : "global",
  );
  const [name, setName] = useState(profile?.name ?? "");
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [description, setDescription] = useState(profile?.description ?? "");
  const [systemPrompt, setSystemPrompt] = useState(profile?.systemPrompt ?? "");
  const [tools, setTools] = useState((profile?.tools ?? []).join(", "));
  const [model, setModel] = useState(profile?.model ?? "");
  const [thinking, setThinking] = useState(profile?.thinking ?? "");
  const [maxTurns, setMaxTurns] = useState(profile?.maxTurns ? String(profile.maxTurns) : "");
  const [inheritContext, setInheritContext] = useState(profile?.inheritContext ?? true);
  const [loadSkills, setLoadSkills] = useState(profile?.loadSkills ?? true);
  const [loadExtensions, setLoadExtensions] = useState(profile?.loadExtensions ?? true);
  const [runInBackground, setRunInBackground] = useState(profile?.runInBackground ?? false);
  const [promptMode, setPromptMode] = useState<"replace" | "append">(profile?.promptMode ?? "replace");
  const [enabled, setEnabled] = useState(profile?.enabled !== false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const isNew = profile === null;
  const valid = useMemo(() => /^[a-z0-9][a-z0-9._-]*$/i.test(name.trim()) && displayName.trim() !== "" && systemPrompt.trim() !== "", [name, displayName, systemPrompt]);

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/subagents/profiles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          scope: draftScope,
          profile: {
            // Everything the form does not edit is carried over: the route writes one
            // object, so a partial payload would reset `codemode`, `color` and the rest.
            ...(profile ?? {}),
            scope: undefined,
            filePath: undefined,
            name: name.trim(),
            displayName: displayName.trim(),
            description: description.trim(),
            systemPrompt,
            tools: tools
              .split(",")
              .map((tool) => tool.trim())
              .filter(Boolean),
            model: model.trim() || undefined,
            thinking: thinking === "" ? undefined : thinking,
            maxTurns: (() => {
              const parsed = Number(maxTurns);
              return maxTurns.trim() === "" || !Number.isFinite(parsed) || parsed < 1 ? undefined : Math.round(parsed);
            })(),
            inheritContext,
            loadSkills,
            loadExtensions,
            runInBackground,
            promptMode,
            enabled,
          },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      onSaved(isNew ? `已创建 ${displayName}` : `已保存 ${displayName}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title={isNew ? "新建子 agent 档案" : `编辑 ${profile?.displayName ?? ""}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={!valid || saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="s-profile-form">
        <SettingRow title="名称" hint="模型用这个名字委派任务；字母数字与 . _ -">
          <input className="s-input" style={{ width: 180 }} value={name} disabled={!isNew} onChange={(event) => setName(event.target.value)} />
        </SettingRow>
        <SettingRow title="显示名">
          <input className="s-input" style={{ width: 180 }} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        </SettingRow>
        <SettingRow title="用途" hint="一句话说明什么时候该用它。">
          <input className="s-input" style={{ width: 260 }} value={description} onChange={(event) => setDescription(event.target.value)} />
        </SettingRow>
        <div className="s-profile-prompt">
          <div className="s-label">系统指令</div>
          <textarea
            className="s-textarea"
            style={{ minHeight: 150, marginTop: 4 }}
            value={systemPrompt}
            placeholder="You are …"
            onChange={(event) => setSystemPrompt(event.target.value)}
          />
          <div className="s-hint">
            {promptMode === "replace" ? "替换父 agent 的系统提示。" : "追加在父 agent 的系统提示之后。"} 正文为 Markdown。
          </div>
          <div className="s-seg" style={{ marginTop: 4 }}>
            <button type="button" aria-pressed={promptMode === "replace"} onClick={() => setPromptMode("replace")}>
              替换
            </button>
            <button type="button" aria-pressed={promptMode === "append"} onClick={() => setPromptMode("append")}>
              追加
            </button>
          </div>
        </div>

        <SettingRow title="工具" hint="逗号分隔的内置工具名（read、grep、edit…）；留空则它一个工具都没有。">
          <input className="s-input" style={{ width: 260 }} value={tools} placeholder="read, grep, edit" onChange={(event) => setTools(event.target.value)} />
        </SettingRow>
        <SettingRow title="模型" hint="留空继承父 agent；填 provider/modelId。">
          <input className="s-input" style={{ width: 200 }} value={model} placeholder="minimax/MiniMax-M2.7" onChange={(event) => setModel(event.target.value)} />
        </SettingRow>
        <SettingRow title="思考程度">
          <select className="s-input" style={{ width: 130 }} value={thinking} onChange={(event) => setThinking(event.target.value)}>
            {THINKING.map((level) => (
              <option key={level} value={level}>
                {level === "" ? "继承" : level}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow title="最多轮次" hint="留空用运行时默认。">
          <input className="s-input" style={{ width: 100 }} type="number" min={1} value={maxTurns} onChange={(event) => setMaxTurns(event.target.value)} />
        </SettingRow>
        <SettingRow title="继承父上下文" hint="关掉则只给它这段任务说明。">
          <Switch checked={inheritContext} label="继承父上下文" onChange={setInheritContext} />
        </SettingRow>
        <SettingRow title="加载技能">
          <Switch checked={loadSkills} label="加载技能" onChange={setLoadSkills} />
        </SettingRow>
        <SettingRow title="加载扩展">
          <Switch checked={loadExtensions} label="加载扩展" onChange={setLoadExtensions} />
        </SettingRow>
        <SettingRow title="默认后台运行">
          <Switch checked={runInBackground} label="默认后台运行" onChange={setRunInBackground} />
        </SettingRow>
        <SettingRow title="启用">
          <Switch checked={enabled} label="启用" onChange={setEnabled} />
        </SettingRow>
        <SettingRow title="作用域" hint="项目档案只在这个仓库里可用。">
          <select
            className="s-input"
            style={{ width: 130 }}
            value={draftScope}
            disabled={!isNew}
            onChange={(event) => setDraftScope(event.target.value === "project" ? "project" : "global")}
          >
            <option value="global">全局</option>
            <option value="project">本项目</option>
          </select>
        </SettingRow>

        {error !== "" && <div className="s-error-bar">{error}</div>}
        {!valid && <div className="s-hint">名称、显示名和系统指令都要填。</div>}
      </div>
    </Dialog>
  );
}
