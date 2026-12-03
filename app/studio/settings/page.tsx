"use client";

// Settings. Each control writes through to the API the old screen uses — a settings
// page that only changed the browser's memory would be the empty shell this screen
// exists to replace.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { THEME_OPTIONS } from "@/lib/theme";
import { SETTINGS_BUILTIN_TOOLS } from "@/lib/tool-presets";
import { useTheme } from "@/hooks/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { PageHeader } from "../shell/StudioShell";
import { Button, Segmented, SettingRow, Spinner, Switch } from "../ui/controls";
import { useToast } from "../ui/overlay";
import { ModelPicker } from "../ModelPicker";
import { ThinkingSlider } from "../chat/ThinkingSlider";
import { useModels } from "../use-models";
import { AgentsSection, McpSection, PluginsSection, SkillsSection, useProjectCwd } from "./sections";
import { ProvidersSection } from "./providers";
import { BuiltinProvidersSection } from "./builtin-providers";

type Section = "appearance" | "tools" | "models" | "providers" | "skills" | "plugins" | "agents" | "mcp";

const SECTIONS: { id: Section; label: string; hint: string }[] = [
  { id: "appearance", label: "外观", hint: "主题与配色" },
  { id: "tools", label: "工具", hint: "内置工具与 Code mode" },
  { id: "models", label: "模型", hint: "新会话的默认模型" },
  { id: "providers", label: "供应商", hint: "接口地址与密钥" },
  { id: "skills", label: "技能", hint: "按项目加载" },
  { id: "plugins", label: "插件", hint: "扩展、技能与主题包" },
  { id: "agents", label: "子 Agent", hint: "开关与并发" },
  { id: "mcp", label: "MCP", hint: "服务器与连接" },
];

interface ToolSettings {
  isWindows: boolean;
  powerShellEnabled: boolean;
  builtinTools: string[];
  codemode: "automatic" | "always";
  codemodeMode: { value: "on" | "only"; invalid?: string };
  codemodeInlineBudget: { value?: number; invalid?: string };
}

export default function StudioSettings() {
  const router = useRouter();
  const { push } = useToast();
  const [section, setSection] = useState<Section>("appearance");

  return (
    <>
      <PageHeader
        title="设置"
        actions={
          <Button variant="ghost" size="sm" onClick={() => router.push("/studio")}>
            返回会话
          </Button>
        }
      />
      <div className="s-settings s-pane">
        <nav className="s-settings-nav" aria-label="设置分区">
          {SECTIONS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="s-settings-nav-item"
              data-active={entry.id === section ? "true" : undefined}
              onClick={() => setSection(entry.id)}
            >
              <span>{entry.label}</span>
              <span className="s-settings-nav-hint">{entry.hint}</span>
            </button>
          ))}
        </nav>
        <div className="s-settings-body">
          {section === "appearance" && <AppearanceSection />}
          {section === "tools" && <ToolsSection onDone={push} />}
          {section === "models" && <ModelsSection onDone={push} />}
          {section === "providers" && (
            <>
              <h2 className="s-settings-title">供应商</h2>
              <p className="s-settings-lead">模型从哪里来：pi 内置的接口，以及你自己在 models.json 里加的接口。</p>
              <BuiltinProvidersSection />
              <h3 className="s-settings-subtitle">自定义供应商</h3>
              <ProvidersSection />
            </>
          )}
          {section === "skills" && (
            <>
              <h2 className="s-settings-title">技能</h2>
              <p className="s-settings-lead">每个技能是否出现在模型的提示里。</p>
              <SkillsSection />
            </>
          )}
          {section === "plugins" && (
            <>
              <h2 className="s-settings-title">插件</h2>
              <p className="s-settings-lead">扩展、技能、提示词和主题都从插件包里来。</p>
              <PluginsSection />
            </>
          )}
          {section === "agents" && (
            <>
              <h2 className="s-settings-title">子 Agent</h2>
              <p className="s-settings-lead">模型能不能派发子 agent，以及同时跑几个。</p>
              <AgentsSection />
            </>
          )}
          {section === "mcp" && (
            <>
              <h2 className="s-settings-title">MCP</h2>
              <p className="s-settings-lead">服务器从这个项目的 `mcp.json` 与全局配置读出来。</p>
              <McpSection />
            </>
          )}
        </div>
      </div>
    </>
  );
}

function AppearanceSection() {
  const { preference, setThemePreference, isDark } = useTheme();
  const { t } = useI18n();
  const light = THEME_OPTIONS.filter((option) => option.scheme === "light");
  const dark = THEME_OPTIONS.filter((option) => option.scheme === "dark");

  const swatch = (id: string, label: string) => (
    <button
      key={id}
      type="button"
      className="s-theme-swatch"
      data-theme={id}
      data-active={preference === id ? "true" : undefined}
      onClick={() => setThemePreference(id as never)}
      title={t(label)}
    >
      <span className="s-theme-dot" />
      <span className="s-theme-name">{t(label).replace(/^Theme:\s*/, "")}</span>
    </button>
  );

  return (
    <>
      <h2 className="s-settings-title">外观</h2>
      <p className="s-settings-lead">主题跟随这套应用的调色板，亮色与暗色各有一组。</p>

      <SettingRow title="跟随系统" hint="打开后随系统的亮色/暗色设置切换；关闭则固定用下面选中的配色。">
        <Switch
          checked={preference === "auto"}
          label="跟随系统主题"
          onChange={(next) => setThemePreference(next ? "auto" : isDark ? "dark" : "light")}
        />
      </SettingRow>

      <div className="s-settings-group">
        <div className="s-label">亮色</div>
        <div className="s-theme-grid">{light.map((option) => swatch(option.id, option.label))}</div>
      </div>
      <div className="s-settings-group">
        <div className="s-label">暗色</div>
        <div className="s-theme-grid">{dark.map((option) => swatch(option.id, option.label))}</div>
      </div>
      <p className="s-hint">高对比与 Zenburn 也在上面两组里。</p>
    </>
  );
}

function ToolsSection({ onDone }: { onDone: (text: string, options?: { kind?: "info" | "error" }) => void }) {
  const [settings, setSettings] = useState<ToolSettings | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/tools/settings", { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as ToolSettings & { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        setSettings(body);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
  }, []);

  const write = useCallback(
    async (patch: Record<string, unknown>) => {
      try {
        const res = await fetch("/api/tools/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        const body = (await res.json().catch(() => ({}))) as ToolSettings & { error?: string };
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        setSettings(body);
        onDone("已保存");
      } catch (cause) {
        onDone(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
      }
    },
    [onDone],
  );

  if (error !== "") return <div className="s-error-bar">{error}</div>;
  if (!settings) return <div className="s-settings-loading"><Spinner /> 读取工具设置…</div>;

  return (
    <>
      <h2 className="s-settings-title">工具</h2>
      <p className="s-settings-lead">新会话默认带哪些内置工具，以及 Code mode 怎么跑。</p>

      {settings.isWindows && (
        <SettingRow title="用 PowerShell 代替 Bash" hint="Windows 上没有可用的 bash；关掉后 shell 工具不可用。">
          <Switch checked={settings.powerShellEnabled} label="PowerShell" onChange={(next) => void write({ enabled: next })} />
        </SettingRow>
      )}

      <SettingRow title="Code mode" hint="自动：模型自己决定何时写脚本；总是：所有工具调用都走脚本。">
        <Segmented
          label="Code mode"
          value={settings.codemode}
          options={[
            { value: "automatic", label: "自动" },
            { value: "always", label: "总是" },
          ]}
          onChange={(next) => void write({ codemode: next })}
        />
      </SettingRow>

      <SettingRow title="Code mode 内置工具" hint="脚本里能直接调用的内置工具，还是必须经 codemode 代理。">
        <Segmented
          label="Code mode 内置工具"
          value={settings.codemodeMode.value}
          options={[
            { value: "on", label: "允许直连" },
            { value: "only", label: "只经代理" },
          ]}
          onChange={(next) => void write({ codemodeMode: next })}
        />
      </SettingRow>

      <div className="s-settings-group">
        <div className="s-label">内置工具</div>
        <p className="s-hint">勾选的工具会出现在新会话的工具集里。</p>
        <div className="s-tool-grid">
          {SETTINGS_BUILTIN_TOOLS.map((tool) => {
            const on = settings.builtinTools.includes(tool);
            return (
              <label key={tool} className="s-tool-check">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => {
                    const next = on
                      ? settings.builtinTools.filter((name) => name !== tool)
                      : [...settings.builtinTools, tool];
                    void write({ builtinTools: next });
                  }}
                />
                <span>{tool}</span>
              </label>
            );
          })}
        </div>
      </div>
    </>
  );
}

function ModelsSection({ onDone }: { onDone: (text: string, options?: { kind?: "info" | "error" }) => void }) {
  // The same resolution the other sections use: a stored project, else a recent session's
  // folder, else a validated default — never an unvalidated path the routes would refuse.
  const cwd = useProjectCwd();
  const models = useModels(cwd, true);
  const [saving, setSaving] = useState(false);

  const saveDefault = async () => {
    if (!models.choice) return;
    setSaving(true);
    try {
      const res = await fetch("/api/models/default", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          provider: models.choice.provider,
          modelId: models.choice.modelId,
          ...(models.choice.thinkingLevel ? { thinkingLevel: models.choice.thinkingLevel } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      onDone("已设为默认");
    } catch (cause) {
      onDone(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setSaving(false);
    }
  };

  const summary = useMemo(
    () => (models.choice ? `${models.choice.provider} / ${models.choice.modelId}` : "尚未选择"),
    [models.choice],
  );

  return (
    <>
      <h2 className="s-settings-title">模型</h2>
      <p className="s-settings-lead">新会话默认使用的模型与思考程度。当前：{summary}</p>

      <SettingRow title="模型与思考程度" hint="在这里选的组合可以存为默认。">
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <ModelPicker rows={models.rows} choice={models.choice} onModel={models.selectModel} disabled={saving} />
          <ThinkingSlider
            levels={models.levels}
            value={models.choice?.thinkingLevel ?? ""}
            onChange={models.selectLevel}
            disabled={saving}
          />
          <Button size="sm" variant="primary" onClick={() => void saveDefault()} disabled={!models.choice || saving}>
            存为默认
          </Button>
        </div>
      </SettingRow>

      {models.error !== "" && <div className="s-error-bar">{models.error}</div>}
    </>
  );
}
