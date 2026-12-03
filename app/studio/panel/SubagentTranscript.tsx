"use client";

// One subagent's transcript, read-only, in the side panel. It renders the same block
// types as the main conversation (thinking, text, tool calls with their results, and
// a child's own subagent reports) instead of the earlier text-only summary — the point
// of opening a run is to see what it actually did.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentMessage, AssistantContentBlock, ToolResultMessage } from "@/lib/types";
import { MarkdownBody } from "@/components/MarkdownBody";
import { Spinner } from "../ui/controls";
import { ChevronIcon } from "@/components/SidebarIcons";
import { ToolCallRow } from "../chat/ToolCall";
import { subagentReportText } from "../chat/subagent-report";

type Message = AgentMessage & { role: string };

function textOf(content: string | AssistantContentBlock[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is Extract<AssistantContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function ThinkingLine({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="s-tool" data-state="ok">
      <div
        className="s-tool-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpen((was) => !was); } }}
      >
        <span className="s-tool-caret"><ChevronIcon size={11} /></span>
        <span className="s-tool-arg">思考过程</span>
      </div>
      {open && <div className="s-tool-body"><pre className="s-tool-pre">{text}</pre></div>}
    </div>
  );
}

export function SubagentTranscript({ id, onOpenSubagent }: { id: string; onOpenSubagent?: (id: string) => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  // A different run is a different transcript: never paint the old one under the new
  // title while its first read is in flight.
  useEffect(() => {
    setMessages(null);
    setError("");
    setRunning(false);
  }, [id]);

  const read = useCallback(async () => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}?tail=300&deferMedia=1`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { context?: { messages?: unknown[] }; error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
    return Array.isArray(body.context?.messages) ? (body.context.messages as Message[]) : [];
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let idleTicks = 0;
    const tick = async () => {
      // A hidden tab does not need a whole-JSONL read every 4 seconds.
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = setTimeout(() => void tick(), 15000);
        return;
      }
      let active = false;
      try {
        const next = await read();
        if (cancelled) return;
        failures = 0;
        setMessages(next);
        setError("");
      } catch (cause) {
        if (cancelled) return;
        failures += 1;
        setError(cause instanceof Error ? cause.message : String(cause));
        // A run that is gone will not come back: stop hammering a 404.
        if (failures >= 3) return;
      }
      if (cancelled) return;
      try {
        const live = await (await fetch("/api/agent/running", { cache: "no-store" })).json();
        if (cancelled) return;
        active = Array.isArray(live.runningSessionIds) && live.runningSessionIds.includes(id);
        setRunning(active);
      } catch {
        active = running;
      }
      if (cancelled) return;
      // Idle runs back off instead of re-reading a whole JSONL every four seconds;
      // a running one stays live.
      idleTicks = active ? 0 : idleTicks + 1;
      const delay = active ? 1500 : Math.min(30_000, 4000 * 2 ** Math.min(idleTicks, 3));
      timer = setTimeout(() => void tick(), delay);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // `running` is read for the fallback interval only; including it would re-run the
    // effect on every poll and stack timers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, read]);

  const toolResults = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    for (const message of messages ?? []) {
      if (message.role === "toolResult") map.set((message as ToolResultMessage).toolCallId, message as ToolResultMessage);
    }
    return map;
  }, [messages]);

  if (messages === null && error !== "") return <div className="s-error-bar">{error}</div>;
  if (messages === null) {
    return <div className="s-tree-note"><Spinner /> 读取子 agent 会话…</div>;
  }
  if (messages.length === 0) return <div className="s-hint">这个子 agent 还没有消息。</div>;

  return (
    <div className="s-subagent-transcript" data-role="subagent-transcript">
      {running && <div className="s-tree-note"><Spinner /> 运行中，正在实时刷新</div>}
      {error !== "" && messages !== null && <div className="s-error-bar">刷新失败，显示的是上次读到的内容：{error}</div>}
      {messages.map((message, index) => {
        const key = `${index}`;
        if (message.role === "user") {
          const text = textOf(message.content as string | AssistantContentBlock[]);
          if (text.trim() === "") return null;
          return (
            <div key={key} className="s-msg s-msg-user">
              <div className="s-user-bubble">{text}</div>
            </div>
          );
        }
        if (message.role === "assistant") {
          const blocks = Array.isArray(message.content) ? message.content : [];
          return (
            <div key={key} className="s-msg s-msg-assistant">
              {blocks.map((block, blockIndex) => {
                if (block.type === "thinking") {
                  return block.thinking.trim() === "" ? null : <ThinkingLine key={blockIndex} text={block.thinking} />;
                }
                if (block.type === "text") {
                  return block.text.trim() === "" ? null : (
                    <MarkdownBody key={blockIndex} cwd="">{block.text}</MarkdownBody>
                  );
                }
                if (block.type === "toolCall") {
                  return (
                    <ToolCallRow
                      key={blockIndex}
                      block={block}
                      result={toolResults.get(block.toolCallId)}
                      onOpenSubagent={onOpenSubagent}
                    />
                  );
                }
                return null;
              })}
            </div>
          );
        }
        if (message.role === "custom") {
          const text = subagentReportText(textOf(message.content as string | AssistantContentBlock[]));
          if (text.trim() === "") return null;
          return (
            <div key={key} className="s-msg">
              <MarkdownBody cwd="">{text}</MarkdownBody>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
