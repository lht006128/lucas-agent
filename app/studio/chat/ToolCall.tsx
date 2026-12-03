"use client";

// One tool call. Collapsed it is a single line — name, the argument that identifies it,
// how long it took — and expanded it shows the input and the result. A tool result is
// evidence, so it stays monospaced and scrolls inside its own box.
import { useEffect, useState } from "react";
import type { AssistantContentBlock, ToolResultMessage, ImageContent } from "@/lib/types";
import { ImagePreview } from "@/components/ImagePreview";
import { toolClockMs, type ToolClock } from "@/lib/tool-clock";
import { ChevronIcon, CloseIcon } from "@/components/SidebarIcons";
import { CheckIcon } from "@/components/SidebarIcons";
import { Spinner } from "../ui/controls";

type ToolCallBlock = Extract<AssistantContentBlock, { type: "toolCall" }>;

/** The first argument that says what this call is about. */
const ARG_KEYS = ["command", "path", "file_path", "filePath", "pattern", "query", "url", "description", "prompt", "name", "id"];

function argSummary(input: Record<string, unknown> | undefined): string {
  if (!input) return "";
  for (const key of ARG_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") return value.replace(/\s+/g, " ").trim();
  }
  const first = Object.values(input).find((value) => typeof value === "string" && value.trim() !== "");
  return typeof first === "string" ? first.replace(/\s+/g, " ").trim() : "";
}

function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  // Floor the seconds so 119999ms reads 1m59s, never an impossible 1m60s.
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}m${total % 60}s`;
}

function resultText(result: ToolResultMessage | undefined): string {
  if (!result) return "";
  return result.content
    .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** A read tool returns a text note plus an image block; render the image, not just the note. */
function resultImages(result: ToolResultMessage | undefined): ImageContent[] {
  if (!result) return [];
  return result.content.filter((block): block is ImageContent => block.type === "image");
}

function imageSource(image: ImageContent): string {
  const flat = image as unknown as { data?: string; mimeType?: string };
  if (image.source) {
    return image.source.type === "base64"
      ? `data:${image.source.media_type};base64,${image.source.data}`
      : image.source.url ?? "";
  }
  return flat.data ? `data:${flat.mimeType};base64,${flat.data}` : "";
}

interface SubagentDetails {
  kind: "pi-web-subagent";
  sessionId: string;
  profile: string;
  description: string;
  status?: string;
}

function isSubagentDetails(value: unknown): value is SubagentDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Partial<SubagentDetails>;
  return details.kind === "pi-web-subagent" && typeof details.sessionId === "string";
}

export function ToolCallRow({ block, result, clock, onOpenSubagent }: { block: ToolCallBlock; result?: ToolResultMessage; clock?: ToolClock; onOpenSubagent?: (id: string, label: string) => void }) {
  const [open, setOpen] = useState(false);
  const running = result === undefined;
  const [now, setNow] = useState(() => performance.now());

  useEffect(() => {
    if (!running || !clock || !("startedAt" in clock)) return;
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, clock]);

  const text = resultText(result);
  const images = resultImages(result);
  const subagent = isSubagentDetails(result?.details) ? result.details : null;
  const summary = argSummary(block.input);
  const elapsed = clock ? toolClockMs(clock, now) : undefined;
  const state = result === undefined ? "running" : result.isError ? "error" : "ok";

  return (
    <div className="s-tool" data-state={state} data-open={open ? "true" : "false"}>
      <div
        className="s-tool-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpen((was) => !was); } }}
      >
        <span className="s-tool-caret">
          <ChevronIcon size={11} />
        </span>
        <span className="s-tool-name">{block.toolName}</span>
        <span className="s-tool-arg">{summary}</span>
        <span className="s-tool-state">
          {state === "running" ? (
            <Spinner />
          ) : state === "error" ? (
            <CloseIcon size={11} label="失败" />
          ) : (
            <CheckIcon size={11} label="完成" />
          )}
        </span>
        {elapsed !== undefined && elapsed > 0 && <span className="s-tool-state">{duration(elapsed)}</span>}
        {subagent && onOpenSubagent && (
          <span
            className="s-tool-subagent"
            role="button"
            tabIndex={0}
            title="查看子 agent 的完整对话"
            aria-label="查看子 agent 的完整对话"
            onClick={(event) => { event.stopPropagation(); onOpenSubagent(subagent.sessionId, subagent.description || subagent.profile); }}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); onOpenSubagent(subagent.sessionId, subagent.description || subagent.profile); } }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="8" r="3.4" /><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" /></svg>
          </span>
        )}
      </div>
      {/* Result images stay visible even when the call is collapsed: a picture is the
          evidence here, not an expandable detail. */}
      {images.length > 0 && (
        <div className="s-tool-images">
          {images.map((image, index) => {
            const src = imageSource(image);
            if (src === "") return null;
            return (
              <ImagePreview key={index} src={src} alt={summary || "结果图片"}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL or the file API's image, not a remote asset */}
                <img src={src} alt={summary || "结果图片"} loading="lazy" />
              </ImagePreview>
            );
          })}
        </div>
      )}
      {open && (
        <div className="s-tool-body">
          {block.input && Object.keys(block.input).length > 0 && (
            <div className="s-tool-section">
              <div className="s-tool-label">输入</div>
              <pre className="s-tool-pre">{JSON.stringify(block.input, null, 2)}</pre>
            </div>
          )}
          {text !== "" && (
            <div className="s-tool-section">
              <div className="s-tool-label">{state === "error" ? "错误" : "结果"}</div>
              <pre className="s-tool-pre" data-error={state === "error" ? "true" : undefined}>
                {text.length > 8000 ? `${text.slice(0, 8000)}\n…（已截断）` : text}
              </pre>
            </div>
          )}
          {running && text === "" && <div className="s-hint">正在执行…</div>}
        </div>
      )}
    </div>
  );
}
