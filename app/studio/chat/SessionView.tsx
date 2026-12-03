"use client";

// The conversation screen. The engine is `useAgentSession` — the same hook the old
// screen drives — so streaming, tool results, stop, steer/follow-up, slash commands,
// forks and compaction are the product's, not a re-implementation. This file is the
// rendering and the composer.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAgentSession, type ChatInputHandle } from "@/hooks/useAgentSession";
import { useI18n } from "@/hooks/useI18n";
import { selectIsStreaming, selectStreamingMessage, useStreamingSelector } from "@/hooks/useStreamingSelector";
import { MarkdownBody } from "@/components/MarkdownBody";
import { BranchIcon, ForkIcon, MoreIcon, TrashIcon } from "@/components/SidebarIcons";
import type { AgentMessage, AssistantContentBlock, SessionInfo, ToolResultMessage } from "@/lib/types";
import type { ToolClock } from "@/lib/tool-clock";
import { copyText } from "@/lib/clipboard";
import { getDraft, setDraft } from "@/lib/draft-store";
import { TodoDock } from "@/components/TodoDock";
import { ExtensionCustomPanel, ExtensionDialog } from "@/components/ChatWindow";
import { isTodoDetails, type TodoDetails } from "@/lib/todo-details";
import { extractTurnWrittenFiles } from "@/lib/turn-written-files";
import { TurnWrittenFiles } from "@/components/TurnWrittenFiles";
import { PageHeader } from "../shell/StudioShell";
import { IconButton, Spinner } from "../ui/controls";
import { ConfirmDialog, Menu, useToast } from "../ui/overlay";
import { ChevronDownIcon, CopyIcon } from "../ui/icons";
import { ComposerFrame, type AttachedImage as FrameImage } from "./ComposerFrame";
import { subagentReportText } from "./subagent-report";
import { SubagentCompanion } from "./SubagentCompanion";
import { ModelPicker } from "../ModelPicker";
import { ThinkingSlider } from "./ThinkingSlider";
import { ReviewLevelPicker } from "./ReviewLevelPicker";
import { ToolCallRow } from "./ToolCall";
import { RightPanel } from "../panel/RightPanel";
import { BranchPicker } from "./BranchPicker";
import { ContextMeter } from "./ContextMeter";
import { PanelRightIcon } from "../ui/icons";
import { GitControls } from "../git/GitControls";
import { useSessions } from "../data/sessions";
import { composerBridge } from "../data/composer-bridge";

function textOf(content: string | AssistantContentBlock[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is Extract<AssistantContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/**
 * A provider's refusal arrives as a JSON body inside the error text. Show its message,
 * not the envelope, and say what to do about the two that actually happen.
 */
function readableError(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  let text = trimmed;
  const start = trimmed.indexOf("{");
  if (start >= 0) {
    try {
      const parsed = JSON.parse(trimmed.slice(start)) as {
        error?: { message?: unknown; type?: unknown } | string;
        message?: unknown;
      };
      const error = typeof parsed.error === "object" ? parsed.error : undefined;
      const message = error?.message ?? parsed.message ?? (typeof parsed.error === "string" ? parsed.error : undefined);
      if (typeof message === "string" && message.trim() !== "") {
        const kind = typeof error?.type === "string" ? error.type : "";
        text = kind === "" || message.includes(kind) ? message : `${message}（${kind}）`;
      }
    } catch {
      /* not JSON after all: keep the text as it came */
    }
  }
  if (/invalid api key|authentication_error|unauthorized|401/i.test(text)) {
    return `${text}\n检查设置在用的 provider 是否配了可用密钥。`;
  }
  if (/timed out|timeout/i.test(text)) {
    return `${text}\n模型服务长时间没响应，可以直接重试。`;
  }
  return text;
}

/** The commands the page answers itself; they are not in the session's registry. */
const BUILTIN_COMMANDS = [
  { name: "compact", description: "压缩上下文", source: "builtin" },
  { name: "auto-compact", description: "自动压缩开关", source: "builtin" },
  { name: "name", description: "重命名这个会话", source: "builtin" },
  { name: "session", description: "会话信息", source: "builtin" },
  { name: "copy", description: "复制这段对话", source: "builtin" },
  { name: "clone", description: "克隆成新会话", source: "builtin" },
  { name: "side", description: "开一个侧聊", source: "builtin" },
  { name: "reload", description: "重新加载会话", source: "builtin" },
];

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="s-thinking">
      <button type="button" className="s-thinking-head" onClick={() => setOpen((was) => !was)} aria-expanded={open}>
        <ChevronDownIcon size={11} />
        <span>思考过程</span>
      </button>
      {open && <div className="s-thinking-body">{text}</div>}
    </div>
  );
}

export function SessionView({ session, initialName }: { session: SessionInfo; initialName: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const { push } = useToast();
  const { refresh, ui } = useSessions();
  const [prompt, setPrompt] = useState("");
  const [images, setImages] = useState<FrameImage[]>([]);
  const [name, setName] = useState(initialName);
  /** The name the server last accepted, so a second rename starts from it. */
  const [savedName, setSavedName] = useState(initialName);
  const [renaming, setRenaming] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [openFileRequest, setOpenFileRequest] = useState<{ path: string; nonce: number } | null>(null);
  const [openSubagentRequest, setOpenSubagentRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [openHistoryRequest, setOpenHistoryRequest] = useState<{ nonce: number } | null>(null);
  const [openChangesRequest, setOpenChangesRequest] = useState<{ nonce: number } | null>(null);
  const openFile = useCallback((path: string) => {
    setPanelOpen(true);
    setOpenFileRequest({ path, nonce: Date.now() });
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const transcript = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  const composerField = useRef<HTMLTextAreaElement | null>(null);

  /** Read picked or pasted images into data URLs the composer can show and send. */
  const addFiles = useCallback((files: File[]) => {
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result ?? "");
        if (dataUrl === "") return;
        setImages((was) => [
          ...was,
          { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, dataUrl, mediaType: file.type },
        ]);
      };
      reader.readAsDataURL(file);
    }
  }, []);

  // The engine hands refused or recalled text back through this handle; without it the
  // text would only reach a draft store nothing here reads.
  const composerHandle = useRef<ChatInputHandle | null>(null);
  composerHandle.current = {
    insertText: (text) => setPrompt((was) => `${was}${text}`),
    setText: (text) => setPrompt(text),
    pasteText: (text) => setPrompt((was) => `${was}${text}`),
    insertIfEmpty: (text) => setPrompt((was) => (was.trim() === "" ? text : was)),
    prependText: (text) => setPrompt((was) => `${text}${was}`),
    replaceMessage: (message) => {
      const content = message.content;
      setPrompt(typeof content === "string" ? content : textOf(content));
    },
    addImages: (files) => addFiles(files),
    rekeyDraft: () => {},
    restoreSubmission: (text, restored) => {
      setPrompt(text);
      if (restored && restored.length > 0) {
        setImages(
          restored.map((image) => ({
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            dataUrl: `data:${image.mimeType};base64,${image.data}`,
            mediaType: image.mimeType,
          })),
        );
      }
    },
  };

  const hook = useAgentSession({
    session,
    newSessionCwd: null,
    newSessionDraftKey: null,
    t,
    chatInputRef: composerHandle,
    onAgentEnd: () => void refresh({ quiet: true }),
    onSessionForked: (id) => {
      void refresh({ quiet: true });
      router.push(`/studio/session/${encodeURIComponent(id)}`);
    },
    onOpenSettings: () => router.push("/studio/settings"),
    // A side chat is its own session: open it, the way the tab does elsewhere.
    onSideSession: (side) => router.push(`/studio/session/${encodeURIComponent(side.id)}`),
  });

  const {
    messages,
    messageKeys,
    entryIds,
    activeToolResults,
    toolClocks,
    streamingStore,
    agentRunning,
    agentPhase,
    queuedMessages,
    notices,
    loading,
    error,
    handleSend,
    handleBuiltinSlashCommand,
    handleAbort,
    handleFollowUp,
    handleSteer,
    handleNavigate,
    slashCommands,
    loadSlashCommands,
    hasEarlierMessages,
    activeLeafId,
    loadContext,
    compactError,
    dismissCompactError,
    extensionDialog,
    waitingExtensionDialogCount,
    extensionCustomUi,
    waitingExtensionCustomUiCount,
    respondToExtensionUi,
    sendExtensionCustomInput,
    handleFork,
    handleModelChange,
    handleThinkingLevelChange,
    modelList,
    currentModel,
    thinkingLevel,
    modelThinkingLevels,
    contextUsage,
    sessionStats,
  } = hook;

  const streaming = useStreamingSelector(streamingStore, selectStreamingMessage);
  // The store keeps the last message after the run commits it; only a live stream may be
  // drawn beside `messages`, or the final reply appears twice.
  const isStreaming = useStreamingSelector(streamingStore, selectIsStreaming);
  const liveContent = isStreaming && streaming && Array.isArray(streaming.content) && streaming.content.length > 0;

  // `/` at the start of the composer opens the command list: extensions, prompts and
  // skills, straight from the session's own registry.
  const slashQuery = useMemo(() => {
    const match = /^\/([^\s]*)$/.exec(prompt);
    return match ? match[1] : null;
  }, [prompt]);
  const slashMatches = useMemo(() => {
    if (slashQuery === null) return [];
    const query = slashQuery.toLowerCase();
    const all: { name: string; description?: string; source: string }[] = [
      ...BUILTIN_COMMANDS,
      ...(slashCommands ?? []).map((command) => ({ name: command.name, description: command.description, source: command.source })),
    ];
    return all.filter((command) => command.name.toLowerCase().startsWith(query)).slice(0, 10);
  }, [slashQuery, slashCommands]);
  const [slashIndex, setSlashIndex] = useState(0);
  useEffect(() => setSlashIndex(0), [slashQuery]);
  // Asked for only once `/` is typed: `get_commands` starts an AgentSession on the
  // server, and merely opening a transcript must stay a read.
  const commandsAsked = useRef(false);
  useEffect(() => {
    if (slashQuery === null || commandsAsked.current) return;
    commandsAsked.current = true;
    void loadSlashCommands();
  }, [slashQuery, loadSlashCommands]);

  /* ── `@` file mentions ────────────────────────────────────────────────
     The token under the caret is what is being completed; the index is the same one
     the old composer uses, so a big repository still finds a deep file. */
  const [caret, setCaret] = useState(0);
  const mentionToken = useMemo(() => {
    // `caret` can trail a programmatic rewrite of the text; never slice past the end.
    const upto = prompt.slice(0, Math.min(caret, prompt.length));
    const match = /(^|\s)@([^\s@]*)$/.exec(upto);
    if (!match) return null;
    const head = Math.min(caret, prompt.length);
    return { query: match[2], start: head - match[2].length - 1 };
  }, [prompt, caret]);
  const [mentionMatches, setMentionMatches] = useState<{ path: string; isDir: boolean }[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  useEffect(() => setMentionIndex(0), [mentionToken?.query]);
  useEffect(() => {
    if (!mentionToken || session.cwd === "") {
      setMentionMatches([]);
      return;
    }
    const query = mentionToken.query;
    // A slow answer for an older query must not replace a newer one.
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const params = new URLSearchParams({ cwd: session.cwd, q: query });
          const res = await fetch(`/api/file-index?${params.toString()}`, { cache: "no-store" });
          if (!res.ok || cancelled) return;
          const body = (await res.json().catch(() => ({}))) as { matches?: { path: string; isDir: boolean }[] };
          if (cancelled) return;
          setMentionMatches(Array.isArray(body.matches) ? body.matches.slice(0, 8) : []);
        } catch {
          /* no index: the menu simply does not open */
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionToken, session.cwd]);

  /** Where the caret should land once React has painted the new text. */
  const pendingCaret = useRef<number | null>(null);

  // The right-hand panel quotes a path or a line range into this composer.
  useEffect(() => {
    composerBridge.insert = (text: string) => {
      const node = composerField.current;
      const at = node?.selectionStart ?? prompt.length;
      setPrompt((was) => `${was.slice(0, at)}${text}${was.slice(at)}`);
      pendingCaret.current = at + text.length;
    };
    return () => {
      composerBridge.insert = () => {};
    };
  }, [prompt.length]);
  useEffect(() => {
    if (pendingCaret.current === null) return;
    const node = composerField.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(pendingCaret.current, pendingCaret.current);
    setCaret(pendingCaret.current);
    pendingCaret.current = null;
  }, [prompt]);

  /** Replace the `@token` under the caret with the picked path. */
  const chooseMention = useCallback(
    (item: { path: string; isDir: boolean }) => {
      if (!mentionToken) return;
      const before = prompt.slice(0, mentionToken.start);
      const after = prompt.slice(caret);
      const inserted = `@${item.path}${item.isDir ? "/" : ""} `;
      pendingCaret.current = before.length + inserted.length;
      setPrompt(`${before}${inserted}${after}`);
    },
    [mentionToken, prompt, caret],
  );

  // The caret lives in the DOM, not in the value. ComposerFrame reports it on every key,
  // click and selection change, including the ones a paste and an autofill produce.
  const onPromptChange = useCallback((next: string) => setPrompt(next), []);
  const onCaret = useCallback((next: number) => setCaret(next), []);

  /** A programmatic rewrite (a palette pick) puts the caret at the end of the new text. */
  const rewritePrompt = useCallback((next: string) => {
    setCaret(next.length);
    setPrompt(next);
  }, []);

  // This browser has now seen the session; the sidebar's dot clears.
  useEffect(() => {
    void ui.apply({ action: "read", ids: [session.id] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened session
  }, [session.id]);

  // A half-typed prompt survives a reload, as it does in the old composer. The store
  // throttles its own writes and drops an empty draft.
  const [draftReady, setDraftReady] = useState(false);
  useEffect(() => {
    const draft = getDraft(session.id);
    if (draft) {
      if (draft.value.trim() !== "") setPrompt((was) => (was === "" ? draft.value : was));
      if (draft.images.length > 0) {
        setImages((was) =>
          was.length > 0
            ? was
            : draft.images.map((image) => ({
                id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                dataUrl: `data:${image.mimeType};base64,${image.data}`,
                mediaType: image.mimeType,
              })),
        );
      }
    }
    setDraftReady(true);
  }, [session.id]);

  useEffect(() => {
    // Writing before the restore landed would persist the empty first render over the
    // stored draft — the one case this is supposed to prevent.
    if (!draftReady) return;
    setDraft(session.id, {
      value: prompt,
      images: images.map((image) => ({ data: image.dataUrl.split(",", 2)[1] ?? "", mimeType: image.mediaType })),
    });
  }, [prompt, images, session.id, draftReady]);

  const toolResults = useMemo(() => {
    const map = new Map<string, ToolResultMessage>(activeToolResults);
    for (const message of messages) {
      if (message.role === "toolResult") map.set(message.toolCallId, message);
    }
    return map;
  }, [activeToolResults, messages]);

  /** The newest `todo` snapshot in the transcript: what the dock above the composer shows. */
  const todos = useMemo<TodoDetails | null>(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== "toolResult") continue;
      const details = (message as { details?: unknown }).details;
      if (isTodoDetails(details)) return details;
    }
    return null;
  }, [messages]);

  const send = useCallback(async (mode: "auto" | "steer" | "follow-up" = "auto") => {
    const text = prompt.trim();
    if (text === "") return;
    const attached = images;
    const payload = attached.map((image) => ({
      data: image.dataUrl.split(",", 2)[1] ?? "",
      mimeType: image.mediaType,
      previewUrl: image.dataUrl,
    }));
    // The engine hands a refused or unconfirmed submission back through chatInputRef,
    // so the composer can be emptied at once.
    setPrompt("");
    setImages([]);
    try {
      // A built-in command (`/compact`, `/settings`, `/mcp`, `/name`, …) is the page's
      // own, not a prompt: the engine answers whether it handled the text.
      if (text.startsWith("/")) {
        const result = await handleBuiltinSlashCommand(text);
        if (result.handled) {
          // The engine already adds its own notice for a handled command; only a refusal
          // needs saying again here.
          if (result.error) push(result.error, { kind: "error" });
          if (result.action === "openSettings") router.push("/studio/settings");
          // `/name` and `/reload` change the session behind the page's back.
          if (result.message || result.action === undefined) void refresh({ quiet: true });
          return;
        }
      }
      // A run in progress takes the text as a steer or as a queued follow-up.
      if (agentRunning && mode !== "auto") {
        if (mode === "steer") await handleSteer(text, payload);
        else await handleFollowUp(text, payload);
        return;
      }
      // With no explicit choice, a busy run queues a follow-up, as pi's TUI does.
      if (agentRunning) {
        await handleFollowUp(text, payload);
        return;
      }
      await handleSend(text, payload);
    } catch (cause) {
      // Nothing was handed back: give the text and the pictures to the composer.
      setPrompt(text);
      setImages(attached);
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  }, [prompt, agentRunning, images, handleSend, handleFollowUp, handleSteer, handleBuiltinSlashCommand, push, router, refresh]);

  // Follow the tail while a run writes, but never yank the view from someone reading
  // further up.
  const scrollToBottom = useCallback((smooth = false) => {
    const node = transcript.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    atBottom.current = true;
    setShowJump(false);
  }, []);

  // A reply streams into one text block, so the array length never changes while it
  // grows; the character count is what moves.
  const streamingChars = liveContent
    ? (streaming?.content ?? []).reduce((total, block) => total + (block.type === "text" ? block.text.length : 0), 0)
    : 0;

  useEffect(() => {
    if (atBottom.current) scrollToBottom();
  }, [messages.length, streamingChars, scrollToBottom]);

  const choice = currentModel
    ? {
        provider: currentModel.provider,
        modelId: (currentModel as { modelId?: string; id?: string }).modelId ?? (currentModel as { id?: string }).id ?? "",
        thinkingLevel: thinkingLevel ?? "",
      }
    : null;
  const levels = choice ? modelThinkingLevels?.[`${choice.provider}:${choice.modelId}`] ?? [] : [];

  const renameSession = async () => {
    const trimmed = name.trim();
    setRenaming(false);
    if (trimmed === "" || trimmed === savedName) return;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      setSavedName(trimmed);
      void refresh({ quiet: true });
    } catch (cause) {
      setName(savedName);
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  const deleteSession = async () => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      push("已删除");
      router.push("/studio");
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    }
  };

  /** Open a subagent run in the side panel, like the header's companion menu. */
  const openSubagent = useCallback(
    (id: string) => {
      setOpenSubagentRequest({ id, nonce: Date.now() });
      setPanelOpen(true);
    },
    [],
  );

  /** Files actually written this session, shown under the last reply like the old screen. */
  const writtenFiles = useMemo(() => {
    const files: { filePath: string }[] = [];
    const seen = new Set<string>();
    for (const message of messages) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      for (const file of extractTurnWrittenFiles(message.content as AssistantContentBlock[], toolResults, session.cwd)) {
        if (seen.has(file.filePath)) continue;
        seen.add(file.filePath);
        files.push(file);
      }
    }
    return files;
  }, [messages, toolResults, session.cwd]);
  const lastAssistantIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "assistant") return i;
    return -1;
  }, [messages]);

  const renderAssistant = (message: Extract<AgentMessage, { role: "assistant" }>, showArtifacts: boolean) => {
    const blocks = Array.isArray(message.content) ? message.content : [];
    return (
      <>
        {blocks.map((block, index) => {
          if (block.type === "thinking") {
            return block.thinking.trim() === "" ? null : <ThinkingBlock key={index} text={block.thinking} />;
          }
          if (block.type === "text") {
            return block.text.trim() === "" ? null : (
              <MarkdownBody key={index} cwd={session.cwd} onOpenFile={openFile}>
                {block.text}
              </MarkdownBody>
            );
          }
          if (block.type === "toolCall") {
            // The plan lives only in the dock above the composer: the timeline keeps
            // the transcript readable instead of repeating it at every todo call.
            if (block.toolName === "todo") return null;
            return (
              <ToolCallRow
                key={index}
                block={block}
                result={toolResults.get(block.toolCallId)}
                clock={toolClocks?.get(block.toolCallId) as ToolClock | undefined}
                onOpenSubagent={openSubagent}
              />
            );
          }
          return null;
        })}
        {message.errorMessage && <div className="s-msg-error">{readableError(message.errorMessage)}</div>}
        {showArtifacts && writtenFiles.length > 0 && <TurnWrittenFiles files={writtenFiles} onOpenFile={openFile} />}
      </>
    );
  };

  const renderStreaming = () => {
    if (!liveContent) return null;
    return (
      <div className="s-msg s-msg-assistant">
        {streaming.content.map((block, index) => {
          if (block.type === "thinking") {
            return block.thinking.trim() === "" ? null : <ThinkingBlock key={index} text={block.thinking} />;
          }
          if (block.type === "text") {
            return (
              <MarkdownBody key={index} cwd={session.cwd} isStreaming onOpenFile={openFile}>
                {block.text}
              </MarkdownBody>
            );
          }
          if (block.type === "toolCall") {
            if (block.toolName === "todo") return null;
            return <ToolCallRow key={index} block={block} result={toolResults.get(block.toolCallId)} clock={toolClocks?.get(block.toolCallId)} onOpenSubagent={openSubagent} />;
          }
          return null;
        })}
      </div>
    );
  };

  const queued = [...(queuedMessages?.steering ?? []), ...(queuedMessages?.followUp ?? [])];
  const busy = agentRunning || hook.bashRunning;

  return (
    <>
      <PageHeader
        title={
          renaming ? (
            <input
              className="s-title-input"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void renameSession()}
              onKeyDown={(event) => {
                if (event.key === "Enter") void renameSession();
                if (event.key === "Escape") {
                  setName(savedName);
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <span
              className="s-topbar-name"
              onDoubleClick={() => {
                setName(savedName);
                setRenaming(true);
              }}
              title="双击重命名"
            >
              {name || "未命名会话"}
            </span>
          )
        }
        meta={session.cwd}
        actions={
          <>
            {busy && (
              <span className="s-phase">
                <Spinner />
                {agentPhase?.kind === "running_tools" ? "调用工具" : agentPhase?.kind === "running_command" ? "执行命令" : "思考中"}
              </span>
            )}
            <ContextMeter usage={contextUsage} stats={sessionStats} />
            <SubagentCompanion
              sessionId={session.id}
              onOpen={openSubagent}
            />
            <BranchPicker sessionId={session.id} onNavigate={handleNavigate} disabled={busy} />
            <IconButton
              label="文件与终端"
              active={panelOpen}
              onClick={() => setPanelOpen((was) => !was)}
            >
              <PanelRightIcon size={14} />
            </IconButton>
            <IconButton
              label="分叉这个会话"
              onClick={() => void handleFork(entryIds?.[entryIds.length - 1] ?? "")}
              disabled={busy || !entryIds?.length}
            >
              <ForkIcon size={14} />
            </IconButton>
            <button ref={menuAnchor} type="button" className="s-icon-btn" aria-label="更多" onClick={() => setMenuOpen(true)}>
              <MoreIcon size={15} />
            </button>
          </>
        }
      />

      <div className="s-split">
        {extensionDialog && (
          <ExtensionDialog
            key={extensionDialog.id}
            request={extensionDialog}
            waitingCount={waitingExtensionDialogCount}
            onRespond={respondToExtensionUi}
          />
        )}
        {extensionCustomUi && (
          <ExtensionCustomPanel
            key={extensionCustomUi.id}
            request={extensionCustomUi}
            waitingCount={waitingExtensionCustomUiCount}
            onInput={sendExtensionCustomInput}
          />
        )}
        <div className="s-split-main">
          <div
            className="s-transcript s-pane"
            ref={transcript}
        onScroll={(event) => {
          const node = event.currentTarget;
          atBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          setShowJump(!atBottom.current);
        }}
      >
        {loading && messages.length === 0 && (
          <div className="s-transcript-empty">
            <Spinner />
            <span>读取会话…</span>
          </div>
        )}

        {!loading && messages.length === 0 && (
          <div className="s-transcript-empty">
            <span>这个会话还没有消息</span>
          </div>
        )}

        {hasEarlierMessages && (
          <button
            type="button"
            className="s-load-earlier"
            onClick={() => void loadContext(session.id, activeLeafId, entryIds?.[0] ?? null, { tail: 50 })}
          >
            加载更早的消息
          </button>
        )}

        <div className="s-thread">
          {notices.filter((notice) => notice.message.trim() !== "").length > 0 && (
            <div className="s-notices">
              {notices
                .filter((notice) => notice.message.trim() !== "")
                .map((notice) => (
                  <div key={notice.id} className="s-notice" data-type={notice.type}>
                    {notice.message}
                  </div>
                ))}
            </div>
          )}

          {messages.map((message, index) => {
            const key = messageKeys?.[index] ?? `${index}`;
            if (message.role === "user") {
              const blocks = Array.isArray(message.content) ? message.content : [];
              const text = textOf(message.content as string | AssistantContentBlock[]);
              const pictures = blocks.filter(
                (block): block is Extract<AssistantContentBlock, { type: "image" }> => block.type === "image",
              );
              return (
                <div key={key} className="s-msg s-msg-user">
                  <div className="s-user-bubble">
                    {pictures.length > 0 && (
                      <div className="s-user-images">
                        {pictures.map((picture, pictureIndex) => {
                          const source = picture.source;
                          const src =
                            source?.type === "base64" && source.data
                              ? `data:${source.media_type ?? "image/png"};base64,${source.data}`
                              : source?.type === "url"
                                ? source.url
                                : undefined;
                          return src ? (
                            // eslint-disable-next-line @next/next/no-img-element -- a pasted or model-provided image
                            <img key={pictureIndex} src={src} alt="附件" />
                          ) : null;
                        })}
                      </div>
                    )}
                    {text.trim() !== "" && (
                      <MarkdownBody cwd={session.cwd} keepLineBreaks onOpenFile={openFile}>
                        {text}
                      </MarkdownBody>
                    )}
                  </div>
                </div>
              );
            }
            if (message.role === "assistant") {
              return (
                <div key={key} className="s-msg s-msg-assistant">
                  {renderAssistant(message, index === lastAssistantIndex)}
                  <div className="s-msg-meta">
                    <span>{message.model}</span>
                    {typeof message.durationMs === "number" && message.durationMs > 0 && (
                      <span>{(message.durationMs / 1000).toFixed(1)}s</span>
                    )}
                    <IconButton
                      label="复制"
                      size="sm"
                      onClick={() => {
                        void copyText(textOf(message.content)).then(
                          () => push("已复制"),
                          () => push("复制失败：浏览器拒绝了剪贴板", { kind: "error" }),
                        );
                      }}
                    >
                      <CopyIcon size={12} />
                    </IconButton>
                    {entryIds?.[index] && (
                      <IconButton label="从这里分叉" size="sm" onClick={() => void handleFork(entryIds[index])}>
                        <ForkIcon size={12} />
                      </IconButton>
                    )}
                  </div>
                </div>
              );
            }
            // A tool result is shown inside its call; a bash/custom message as a note.
            if (message.role === "bashExecution") {
              return (
                <div key={key} className="s-msg">
                  <pre className="s-tool-pre">{String((message as { output?: string }).output ?? "")}</pre>
                </div>
              );
            }
            // A background subagent's report is a custom message. Its details carry
            // the child's session id; show the report in the main conversation.
            if (message.role === "custom") {
              const details = (message as { details?: unknown }).details;
              const isSubagent = Boolean(details && typeof details === "object" && (details as { kind?: string }).kind === "pi-web-subagent");
              const rawId = isSubagent ? (details as { sessionId?: unknown }).sessionId : undefined;
              const sessionId = typeof rawId === "string" && rawId !== "" ? rawId : "";
              const report = isSubagent
                ? subagentReportText(textOf(message.content as string | AssistantContentBlock[]))
                : textOf(message.content as string | AssistantContentBlock[]);
              if (report.trim() === "") return null;
              return (
                <div key={key} className={isSubagent ? "s-msg s-msg-subagent-report" : "s-msg"}>
                  {isSubagent && (
                    <div className="s-subagent-report-head">
                      <BranchIcon size={12} />
                      <span>子 agent 报告</span>
                      {sessionId !== "" && (
                        <button type="button" className="s-chip-btn" onClick={() => openSubagent(sessionId)}>
                          在侧栏打开
                        </button>
                      )}
                    </div>
                  )}
                  <MarkdownBody cwd={session.cwd} onOpenFile={openFile}>{report}</MarkdownBody>
                </div>
              );
            }
            return null;
          })}

          {renderStreaming()}

          {busy && !liveContent && (
            <div className="s-msg s-msg-assistant">
              <span className="s-phase">
                <Spinner />
                {agentPhase?.kind === "running_tools"
                  ? `调用 ${agentPhase.tools.map((tool) => tool.name).join("、") || "工具"}`
                  : agentPhase?.kind === "running_command"
                    ? "执行命令"
                    : "思考中"}
              </span>
            </div>
          )}

          {(error ?? "").trim() !== "" && <div className="s-error-bar">{readableError(error)}</div>}
          {compactError !== null && compactError !== undefined && (
            <div className="s-error-bar">
              <span style={{ flex: 1 }}>压缩失败：{readableError(String(compactError))}</span>
              <button type="button" className="s-chip-btn" onClick={() => dismissCompactError()}>
                知道了
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="s-composer-dock">
        {todos !== null && <TodoDock details={todos} sessionId={session.id} />}
        {showJump && (
          <button type="button" className="s-scroll-bottom" onClick={() => scrollToBottom(true)}>
            回到底部
          </button>
        )}
        {queued.length > 0 && (
          <div className="s-queued">
            {(queuedMessages?.steering ?? []).map((text, index) => (
              <div key={`steer:${index}`} className="s-queued-row" data-kind="steer">
                <span className="s-queued-tag">引导</span>
                <span className="s-queued-text">{text}</span>
              </div>
            ))}
            {(queuedMessages?.followUp ?? []).map((text, index) => (
              <div key={`follow:${index}`} className="s-queued-row" data-kind="follow-up">
                <span className="s-queued-tag">排队</span>
                <span className="s-queued-text">{text}</span>
              </div>
            ))}
          </div>
        )}
        {slashMatches.length > 0 && (
          <div className="s-palette">
            {slashMatches.map((command, index) => (
              <button
                key={command.name}
                type="button"
                className="s-palette-row"
                data-active={index === slashIndex ? "true" : undefined}
                onMouseEnter={() => setSlashIndex(index)}
                onClick={() => rewritePrompt(`/${command.name} `)}
              >
                <span className="s-palette-name">/{command.name}</span>
                <span className="s-palette-desc">{command.description ?? ""}</span>
                <span className="s-palette-src">{command.source}</span>
              </button>
            ))}
          </div>
        )}
        {/* `@` completes a path from the session's own working directory. */}
        {mentionMatches.length > 0 && (
          <div className="s-palette">
            {mentionMatches.map((item, index) => (
              <button
                key={item.path}
                type="button"
                className="s-palette-row"
                data-active={index === mentionIndex ? "true" : undefined}
                onMouseEnter={() => setMentionIndex(index)}
                onClick={() => chooseMention(item)}
              >
                <span className="s-palette-name">{item.isDir ? "文件夹" : "文件"}</span>
                <span className="s-palette-desc">{item.path}</span>
              </button>
            ))}
          </div>
        )}
        <ComposerFrame
          value={prompt}
          onChange={onPromptChange}
          onCaret={onCaret}
          onSubmit={() => void send()}
          onSteer={() => void send("steer")}
          onFollowUp={() => void send("follow-up")}
          onInterceptKey={(event) => {
            // The mention list owns the keys first: it is what the user is looking at.
            if (mentionMatches.length > 0) {
              if (event.key === "ArrowDown") {
                setMentionIndex((index) => (index + 1) % mentionMatches.length);
                return true;
              }
              if (event.key === "ArrowUp") {
                setMentionIndex((index) => (index - 1 + mentionMatches.length) % mentionMatches.length);
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                chooseMention(mentionMatches[Math.min(mentionIndex, mentionMatches.length - 1)]);
                return true;
              }
              if (event.key === "Escape") {
                setMentionMatches([]);
                return true;
              }
            }
            // Esc next: the slash palette only owns it while idle, otherwise it stops
            // the run.
            if (event.key === "Escape") {
              if (slashMatches.length === 0 || busy) return false;
              rewritePrompt("");
              return true;
            }
            if (slashMatches.length === 0) return false;
            if (event.key === "ArrowDown") {
              setSlashIndex((index) => (index + 1) % slashMatches.length);
              return true;
            }
            if (event.key === "ArrowUp") {
              setSlashIndex((index) => (index - 1 + slashMatches.length) % slashMatches.length);
              return true;
            }
            if (event.key === "Tab") {
              rewritePrompt(`/${slashMatches[Math.min(slashIndex, slashMatches.length - 1)].name} `);
              return true;
            }
            // Enter completes a partial name and sends one that is already exact, so a
            // command never needs two presses. The exact match is looked up in the whole
            // list, not at the highlighted row: `/help` must not become `/helper`.
            if (event.key === "Enter") {
              const typed = (slashQuery ?? "").toLowerCase();
              const exact = slashMatches.some((command) => command.name.toLowerCase() === typed);
              if (!exact) {
                rewritePrompt(`/${slashMatches[Math.min(slashIndex, slashMatches.length - 1)].name} `);
                return true;
              }
            }
            return false;
          }}
          onStop={() => void handleAbort()}
          busy={busy}
          canSend={prompt.trim() !== ""}
          placeholder={busy ? "立即引导 / 排队后续消息…" : "继续对话，Enter 发送"}
          attachments={images}
          onAttach={addFiles}
          inputRef={composerField}
          onRemoveAttachment={(id) => setImages((was) => was.filter((image) => image.id !== id))}
          left={<GitControls cwd={session.cwd} disabled={busy} onShowChanges={() => { setOpenChangesRequest({ nonce: Date.now() }); setPanelOpen(true); }} onShowHistory={() => { setOpenHistoryRequest({ nonce: Date.now() }); setPanelOpen(true); }} onBranchChanged={() => void refresh({ quiet: true })} />}
          right={
            <>
              <ThinkingSlider
                levels={levels}
                value={choice?.thinkingLevel ?? ""}
                onChange={(level) => void handleThinkingLevelChange(level as never)}
                disabled={busy}
              />
              <ReviewLevelPicker cwd={session.cwd} disabled={busy} />
              <ModelPicker
                rows={(modelList ?? []) as { id: string; name: string; provider: string; providerName: string }[]}
                choice={choice}
                onModel={(provider, modelId) => void handleModelChange(provider, modelId)}
                disabled={busy}
              />
            </>
          }
        />
      </div>
        </div>
        <RightPanel cwd={session.cwd} open={panelOpen} onClose={() => setPanelOpen(false)} sessionId={session.id} openFileRequest={openFileRequest} openSubagentRequest={openSubagentRequest} openHistoryRequest={openHistoryRequest} openChangesRequest={openChangesRequest} />
      </div>

      <Menu
        anchor={menuAnchor}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        align="end"
        items={[
          { id: "rename", label: "重命名会话", onSelect: () => { setName(savedName); setRenaming(true); } },
          {
            id: "export",
            label: "导出 HTML",
            onSelect: () => window.open(`/api/sessions/${encodeURIComponent(session.id)}/export`, "_blank", "noopener"),
          },
          { id: "delete", label: "删除会话…", icon: <TrashIcon size={13} />, danger: true, separatorBefore: true, onSelect: () => setConfirmDelete(true) },
        ]}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="删除这个会话？"
        body={`「${name}」和它的子 agent 会话会一起删除，无法撤销。`}
        confirmLabel="删除"
        danger
        onConfirm={() => void deleteSession()}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  );
}
