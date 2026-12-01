"use client";

// The conversation view, written for the studio front end. It reads the same session
// transcript the server already serves and sends through the same agent command API;
// no Pi Web component or class name is used.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import "../../studio.css";

type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking?: string }
  | { type: string; [key: string]: unknown };

type Entry =
  | { type: "message"; message: { role: "user" | "assistant" | "toolResult"; content: string | Block[] } }
  | { type: string; [key: string]: unknown };

function textOf(content: string | Block[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((block) => block.type === "text" && typeof (block as { text?: unknown }).text === "string")
    .map((block) => (block as { text: string }).text)
    .join("\n");
}

function toolNames(content: string | Block[]): string[] {
  if (typeof content === "string") return [];
  return content
    .filter((block) => block.type === "toolCall")
    .map((block) => String((block as { name?: unknown }).name ?? "tool"));
}

export default function StudioSessionPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const [entries, setEntries] = useState<Entry[]>([]);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (id === "") return;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}?force=1&tail=400`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as {
        info?: { name?: string };
        context?: { messages?: unknown[] };
      };
      // The transcript is served as `context.messages`; the title as `info.name`.
      const messages = Array.isArray(body.context?.messages) ? (body.context.messages as Entry[]) : [];
      setEntries(messages);
      setName(body.info?.name?.trim() ?? "");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // A run streams into the session file; polling keeps this view current without a
  // second event pipeline of its own.
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [busy, load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [entries.length]);

  const send = async () => {
    const text = prompt.trim();
    if (text === "" || busy) return;
    setBusy(true);
    setError("");
    setPrompt("");
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "prompt", message: text }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setPrompt(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="st-root">
      <aside className="st-rail">
        <Link className="st-new" href="/studio">
          <span className="st-plus">←</span>
          <span>返回</span>
        </Link>
        <div className="st-scroll">
          <div className="st-group">
            <div className="st-folder">
              <span className="st-caret">▸</span>
              <span className="st-folder-name">{name || id.slice(0, 18)}</span>
            </div>
          </div>
        </div>
        <div className="st-rail-foot">
          <span className="st-avatar">L</span>
          <span className="st-user">Lucas</span>
        </div>
      </aside>

      <main className="st-main st-main-thread">
        <div className="st-thread">
          {entries.map((entry, index) => {
            const message = (entry as { role?: string; content?: string | Block[] });
            if (!message || typeof message.content === "undefined") return null;
            const text = textOf(message.content).trim();
            const tools = toolNames(message.content);
            if (text === "" && tools.length === 0) return null;
            const roleOf = (value?: string) => (value === "user" ? "user" : value === "toolResult" ? "tool" : "assistant");
            const role = roleOf(message.role);
            return (
              <div key={index} className={`st-msg st-msg-${role}`}>
                {tools.length > 0 && (
                  <div className="st-msg-tools">
                    {tools.map((tool, toolIndex) => (
                      <span key={toolIndex} className="st-tool-chip">{tool}</span>
                    ))}
                  </div>
                )}
                {text !== "" && <div className="st-msg-text">{text}</div>}
              </div>
            );
          })}
          <div ref={bottom} />
        </div>

        <div className="st-thread-composer">
          {error !== "" && <div className="st-error">{error}</div>}
          <div className="st-composer">
            <textarea
              className="st-input"
              placeholder="继续对话…"
              value={prompt}
              rows={2}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <div className="st-bar">
              <span className="st-perm">{busy ? "运行中…" : "始终授权"}</span>
              <span className="st-spacer" />
              <button className="st-send" onClick={() => void send()} disabled={busy} title="发送">
                {busy ? "…" : "↑"}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
