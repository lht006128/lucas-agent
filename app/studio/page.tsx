"use client";

// The landing screen. It is a composer with a project attached, plus the last few
// sessions — nothing here is a placeholder: every chip opens something real.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageIcon } from "@/components/SidebarIcons";
import { CwdIcon } from "./ui/icons";
import { ComposerFrame } from "./chat/ComposerFrame";
import { ModelPicker } from "./ModelPicker";
import { ThinkingSlider } from "./chat/ThinkingSlider";
import { ReviewLevelPicker } from "./chat/ReviewLevelPicker";
import { useModels } from "./use-models";
import { PageHeader } from "./shell/StudioShell";
import { NEW_SESSION_EVENT } from "./shell/shortcuts";
import { useProjectPicker } from "./shell/project-picker";
import { GitControls } from "./git/GitControls";
import { relativeTime, sessionTitle, useSessions } from "./data/sessions";

/** Validate a directory through the same endpoint the rest of the app trusts. */
async function validateCwd(cwd: string): Promise<string> {
  const res = await fetch("/api/cwd/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd }),
  });
  const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
  if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.cwd ?? cwd;
}

function projectLabel(cwd: string): string {
  if (cwd === "") return "";
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}

export default function StudioHome() {
  // `useSearchParams` needs a Suspense boundary above it for the prerender.
  return (
    <Suspense fallback={null}>
      <StudioHomeInner />
    </Suspense>
  );
}

function StudioHomeInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { rows, loading, error: listError } = useSessions();
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState("");
  const [cwdError, setCwdError] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement | null>(null);
  const models = useModels(cwd, true);
  // The project switcher lives in the shell: one picker for the whole window.
  const { open: openPicker, setCurrent } = useProjectPicker();

  // The requested project wins; otherwise the server's default folder, which it also
  // authorizes for the model catalogue.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const requested = params.get("cwd")?.trim() ?? "";
      // The project this window was working in outlives a click on "新建会话": the
      // sidebar pushes `?new=1` with no cwd, and falling back to the server's default
      // folder there would silently move the new session to another project.
      let stored = "";
      try {
        stored = localStorage.getItem("lucas-studio-cwd") ?? "";
      } catch {
        stored = "";
      }
      // A path the user asked for wins; if it is not usable, the default folder is
      // still better than an empty screen that silently picks one at send time.
      for (const candidate of [requested, stored]) {
        if (candidate === "") continue;
        try {
          const resolved = await validateCwd(candidate);
          if (cancelled) return;
          setCwd(resolved);
          setCwdError("");
          return;
        } catch (cause) {
          if (!cancelled && candidate === requested) {
            setCwdError(cause instanceof Error ? cause.message : String(cause));
          }
        }
      }
      try {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
        if (!res.ok || body.error || !body.cwd) throw new Error(body.error ?? `default-cwd: HTTP ${res.status}`);
        const resolved = await validateCwd(body.cwd);
        if (cancelled) return;
        setCwd(resolved);
        setCwdError("");
      } catch (cause) {
        if (!cancelled) setCwdError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params]);

  // A new session from the sidebar lands here with the field focused; the shortcut uses
  // the same door, so it works even when this page is already on screen.
  useEffect(() => {
    const focus = () => field.current?.focus();
    if (params.get("new") === "1") focus();
    window.addEventListener(NEW_SESSION_EVENT, focus);
    return () => window.removeEventListener(NEW_SESSION_EVENT, focus);
  }, [params]);

  // The rail's project chip follows the folder this screen settled on, not a stale copy.
  useEffect(() => {
    if (cwd !== "") setCurrent(cwd);
  }, [cwd, setCurrent]);

  // Settings reads this so a default model is saved against the project the user
  // actually works in, not against a throwaway folder.
  useEffect(() => {
    if (cwd === "") return;
    try {
      localStorage.setItem("lucas-studio-cwd", cwd);
    } catch {
      /* a blocked store only costs the preference */
    }
  }, [cwd]);

  const recent = useMemo(
    () => [...rows].sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? "")).slice(0, 5),
    [rows],
  );

  const start = useCallback(async () => {
    const text = prompt.trim();
    if (text === "" || sending) return;
    setSending(true);
    setError("");
    try {
      let target = cwd;
      if (target === "") {
        const res = await fetch("/api/default-cwd", { method: "POST", cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
        if (!res.ok || body.error || !body.cwd) throw new Error(body.error ?? `default-cwd: HTTP ${res.status}`);
        target = await validateCwd(body.cwd);
        setCwd(target);
        setCwdError("");
      }
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: target,
          type: "prompt",
          message: text,
          ...(models.choice
            ? { provider: models.choice.provider, modelId: models.choice.modelId, thinkingLevel: models.choice.thinkingLevel || undefined }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { sessionId?: string; data?: { sessionId?: string }; error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      const id = body.sessionId ?? body.data?.sessionId;
      if (!id) throw new Error("服务器没有返回会话 id");
      router.push(`/studio/session/${encodeURIComponent(id)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  }, [prompt, sending, cwd, models.choice, router]);

  // A directory the sessions already live in is an existing project; anything else is a
  // new one. Saying which one this window is about is the difference between "new chat"
  // and "new project".
  const knownProjects = useMemo(() => {
    // Keyed by a normalised form for comparison, but the real root is what a click must
    // browse: a lower-cased, re-separated path is not the same directory everywhere.
    const map = new Map<string, { name: string; path: string }>();
    for (const row of rows) {
      const root = row.projectRoot?.trim();
      if (!root) continue;
      const name = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || root;
      map.set(root.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase(), { name, path: root });
    }
    return map;
  }, [rows]);

  /** A workspace the app already knows: the folder itself or anything inside it. */
  const isKnownWorkspace = useCallback(
    (dir: string) => {
      if (dir === "") return true;
      const normal = dir.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
      for (const root of knownProjects.keys()) {
        if (normal === root || normal.startsWith(`${root}/`)) return true;
      }
      return false;
    },
    [knownProjects],
  );
  const isNewProject = cwd !== "" && !loading && listError === "" && !isKnownWorkspace(cwd);
  const project = projectLabel(cwd);

  return (
    <>
      <PageHeader
        title={isNewProject ? "新建项目" : project === "" ? "新的会话" : project}
        meta={cwd === "" ? "未选择目录" : cwd}
      />

      <div className="s-home s-pane">
        <div className="s-home-inner">
          <div className="s-home-head">
            <h1 className="s-home-title">
              {isNewProject ? `在 ${project} 里新建项目` : project === "" ? "开始新的会话" : `在 ${project} 里新建会话`}
            </h1>
            <p className="s-home-sub">
              {cwdError !== ""
                ? cwdError
                : cwd === ""
                  ? "正在准备默认目录…"
                  : isNewProject
                    ? `这是一个新项目，第一条消息会在 ${cwd} 里创建一个会话`
                    : cwd}
            </p>
          </div>

          <ComposerFrame
            value={prompt}
            onChange={setPrompt}
            onSubmit={() => void start()}
            busy={sending}
            canSend={prompt.trim() !== ""}
            placeholder="描述你要做的事，Enter 发送，Shift+Enter 换行"
            inputRef={field}
            left={
              <>
                <button type="button" className="s-chip-btn" data-role="cwd" onClick={openPicker} title={cwd || "选择目录"}>
                  <CwdIcon size={13} />
                  <span>{project === "" ? "选择项目" : project}</span>
                  {isNewProject && <span className="s-badge">新项目</span>}
                </button>
                <GitControls cwd={cwd} disabled={sending} />
              </>
            }
            right={
              <>
                <ThinkingSlider
                  levels={models.levels}
                  value={models.choice?.thinkingLevel ?? ""}
                  onChange={models.selectLevel}
                  disabled={sending}
                />
                <ReviewLevelPicker cwd={cwd} disabled={sending} />
                <ModelPicker rows={models.rows} choice={models.choice} onModel={models.selectModel} disabled={sending} />
              </>
            }
          />

          {error !== "" && <div className="s-error-bar">{error}</div>}
          {listError !== "" && <div className="s-error-bar">读取会话列表失败：{listError}</div>}
          {models.error !== "" && <div className="s-error-bar">{models.error}</div>}

          {recent.length > 0 && (
            <div className="s-recent">
              <div className="s-recent-head">
                <span>最近会话</span>
                {loading && <span>读取中…</span>}
              </div>
              {recent.map((row) => (
                <Link key={row.id} href={`/studio/session/${encodeURIComponent(row.id)}`} className="s-recent-row">
                  <MessageIcon size={12} />
                  <span className="s-recent-name">{sessionTitle(row)}</span>
                  <span className="s-recent-proj">{relativeTime(row.modified)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
