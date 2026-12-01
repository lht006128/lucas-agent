"use client";

// The conversation view, written for the studio front end: it reads the session
// transcript the server already serves and sends through the same agent command API.
// No Pi Web component or class name is used here.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ModelPicker } from "../../ModelPicker";
import { useModels } from "../../use-models";
import "../../studio.css";

type Block = { type: string; text?: string; toolName?: string; name?: string };
/** What `/api/sessions/[id]` hands back in `context.messages`. */
type Message = { role?: string; content?: string | Block[] };

function textOf(content: string | Block[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

function toolNames(content: string | Block[] | undefined): string[] {
  if (!Array.isArray(content)) return [];
  // The server normalizes tool calls to `toolName`; older transcripts use `name`.
  return content
    .filter((block) => block.type === "toolCall")
    .map((block) => String(block.toolName ?? block.name ?? "tool"));
}

/** A run reports itself here; its presence is what keeps the view polling. */
async function isRunning(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch("/api/agent/running", { cache: "no-store" });
    if (!res.ok) return false;
    const body = (await res.json()) as { runningSessionIds?: string[] };
    return Array.isArray(body.runningSessionIds) && body.runningSessionIds.includes(sessionId);
  } catch {
    return false;
  }
}

export default function StudioSessionPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const [messages, setMessages] = useState<Message[] | null>(null);
  /** The session the state above belongs to, so a switch never paints stale content. */
  const [forId, setForId] = useState("");
  const [name, setName] = useState("");
  const [sessionCwd, setSessionCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement | null>(null);
  // Responses can land out of order (mount, poll, post-send); only the newest wins.
  const newest = useRef(0);
  /** The id this render's async work is allowed to write state for. */
  const liveId = useRef(id);
  liveId.current = id;
  /** Same for the session-state reads, which can resolve out of order. */
  const liveTicket = useRef(0);

  const load = useCallback(async () => {
    if (id === "") return;
    const ticket = ++newest.current;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}?force=1&tail=400`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as {
        info?: { name?: string; cwd?: string };
        context?: { messages?: Message[] };
      };
      if (ticket !== newest.current || liveId.current !== id) return;
      setMessages(Array.isArray(body.context?.messages) ? body.context.messages : []);
      setName(body.info?.name?.trim() ?? "");
      setSessionCwd(body.info?.cwd?.trim() ?? "");
      setForId(id);
      setError("");
    } catch (cause) {
      if (ticket !== newest.current || liveId.current !== id) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      // A failed read is not "still loading": settle the skeleton so the error shows.
      setMessages((was) => was ?? []);
      setForId(id);
    }
  }, [id]);

  // This route renders for every session and the component instance is reused across a
  // switch. The reset must run before the first read, and it invalidates any read that
  // is still in flight for the previous id — hence its place above the load effect.
  useEffect(() => {
    newest.current += 1;
    setMessages(null);
    setForId("");
    setName("");
    setSessionCwd("");
    setLive(null);
    setError("");
    setPrompt("");
    setRunning(false);
    setSending(false);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // A prompt is accepted long before the turn ends, so the view follows the run's own
  // state rather than the POST's reply. While a turn is active the transcript is
  // re-read on a slow beat, so the answer appears as it is written instead of only at
  // the end.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let readsWhileRunning = 0;
    let wasRunning = false;
    const tick = async () => {
      if (cancelled) return;
      const active = await isRunning(id);
      if (cancelled) return;
      // The turn just ended: pi writes the final message as it stops, so one more read
      // here is what makes the answer appear. Done outside the state updater, which
      // React may run twice.
      if (wasRunning && !active) void load();
      wasRunning = active;
      setRunning(active);
      if (active) {
        readsWhileRunning += 1;
        // Every third beat (≈4s) is enough for a readable stream of updates.
        if (readsWhileRunning % 3 === 1) void load();
      }
      timer = setTimeout(tick, active ? 1300 : 4000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id, load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages?.length]);

  // The picker writes through to the running session: a choice that only lived in the
  // browser would be exactly the empty shell this screen was meant to replace.
  const models = useModels(sessionCwd);

  // The session's real model, so the picker shows what the run uses rather than what
  // the browser remembers.
  const [live, setLive] = useState<{ provider?: string; modelId?: string; thinkingLevel?: string } | null>(null);
  const refreshLive = useCallback(async () => {
    if (id === "") return;
    const to = id;
    const ticket = ++liveTicket.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(to)}?systemPrompt=0`, { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json().catch(() => ({}))) as {
        state?: { model?: { provider?: string; id?: string }; thinkingLevel?: string };
      };
      // A late answer for the previous session must not overwrite this one.
      if (ticket !== liveTicket.current || liveId.current !== to) return;
      const model = body.state?.model;
      setLive({
        provider: model?.provider,
        modelId: model?.id,
        thinkingLevel: body.state?.thinkingLevel,
      });
    } catch {
      /* the picker falls back to the stored choice */
    }
  }, [id]);
  useEffect(() => {
    void refreshLive();
  }, [id, refreshLive]);
  const command = useCallback(async (payload: Record<string, unknown>) => {
    if (id === "") throw new Error("会话 id 尚未就绪");
    const to = id;
    const res = await fetch(`/api/agent/${encodeURIComponent(to)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
  }, [id]);

  const pickModel = async (provider: string, modelId: string) => {
    if (!models.choice) return;
    const previous = models.choice;
    models.selectModel(provider, modelId);
    try {
      await command({ type: "set_model", provider, modelId });
      if (liveId.current === id) {
        setError("");
        // Read the session back: the server is the only one that knows what it accepted.
        void refreshLive();
      }
    } catch (cause) {
      // A refused switch must not leave the label claiming it happened, and it must
      // not touch the session that is open now. The rollback happens either way: the
      // rejected model must not stay in the shared store for the next session.
      if (previous) models.remember(previous);
      if (liveId.current === id) setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const pickLevel = async (level: string) => {
    if (!models.choice) return;
    const previous = models.choice;
    // The level belongs to the model the session runs, which is not always the one the
    // browser remembers.
    const target = shownChoice ?? models.choice;
    models.remember({ provider: target.provider, modelId: target.modelId, thinkingLevel: level });
    try {
      await command({ type: "set_thinking_level", level });
      if (liveId.current === id) {
        setError("");
        void refreshLive();
      }
    } catch (cause) {
      if (liveId.current === id) {
        if (previous) models.remember(previous);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  const send = async () => {
    const text = prompt.trim();
    const to = id;
    if (text === "" || sending) return;
    setSending(true);
    setError("");
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(to)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "prompt", message: text }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
      // The operator may have opened another session while this was in flight.
      if (liveId.current !== to) return;
      setPrompt("");
      setRunning(true);
      await load();
    } catch (cause) {
      if (liveId.current === to) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (liveId.current === to) setSending(false);
    }
  };

  const shown = forId === id ? messages : null;
  // What the session actually runs: its own state wins over the remembered choice.
  const shownChoice = live?.provider && live?.modelId
    ? { provider: live.provider, modelId: live.modelId, thinkingLevel: live.thinkingLevel ?? models.choice?.thinkingLevel ?? "" }
    : models.choice;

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
          <span className={`st-state${running ? " is-live" : ""}`}>{running ? "运行中" : "空闲"}</span>
        </div>
      </aside>

      <main className="st-main st-main-thread">
        <div className="st-thread">
          {shown === null && (
            <div className="st-skeleton">
              <span /><span /><span />
            </div>
          )}
          {(shown ?? []).map((message, index) => {
            const text = textOf(message.content).trim();
            const tools = toolNames(message.content);
            if (text === "" && tools.length === 0) return null;
            const role = message.role === "user" ? "user" : message.role === "toolResult" ? "tool" : "assistant";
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
          {running && (
            <div className="st-msg st-msg-assistant st-msg-live">
              <span className="st-dot" />
              <span className="st-dot" />
              <span className="st-dot" />
            </div>
          )}
          <div ref={bottom} />
        </div>

        <div className="st-thread-composer">
          {error !== "" && <div className="st-error">{error}</div>}
          {models.error !== "" && <div className="st-error">{models.error}</div>}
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
              <span className="st-perm">{running ? "运行中…" : "始终授权"}</span>
              <span className="st-spacer" />
              <ModelPicker
                rows={models.rows}
                choice={shownChoice}
                levels={shownChoice ? models.levelsFor(shownChoice.provider, shownChoice.modelId) : models.levels}
                onModel={(provider, modelId) => void pickModel(provider, modelId)}
                onLevel={(level) => void pickLevel(level)}
                disabled={sending}
              />
              <button className="st-send" onClick={() => void send()} disabled={sending} title="发送">
                {sending ? "…" : "↑"}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
