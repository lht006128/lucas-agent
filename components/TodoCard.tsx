"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  blockedByIds,
  isTodoDetails,
  todoCounts,
  visibleTodoTasks,
  type TodoDetails,
  type TodoStatus,
  type TodoTask,
} from "@/lib/todo-details";

/**
 * One `todo` call's plan, drawn in the timeline where it happened.
 *
 * Every call appends a full snapshot, so a run that ends after five updates leaves
 * five cards, each the list as it stood then. Completed rows stay visible and struck
 * through — that is the record of what the run finished, which the tool result text
 * alone does not show.
 *
 * With a `sessionId` the rows are editable. A click posts a `todo` call of its own to
 * `/api/sessions/[id]/todos`, which applies it through the same reducer the model's
 * calls use and appends the snapshot the tool would have written, so the list the
 * panel shows and the list the model reads stay one list. The card then shows the
 * state that call returned; the other cards keep the moment they recorded.
 */

const STATUS_GLYPH: Record<TodoStatus, string> = {
  pending: "○",
  in_progress: "◐",
  completed: "✓",
  deleted: "·",
};

const STATUS_COLOR: Record<TodoStatus, string> = {
  pending: "var(--text-dim)",
  in_progress: "var(--accent, #2563eb)",
  completed: "#16a34a",
  deleted: "var(--text-dim)",
};

/** What a click on the status glyph asks for; `completed` has no next state. */
const NEXT_STATUS: Partial<Record<TodoStatus, TodoStatus>> = {
  pending: "in_progress",
  in_progress: "completed",
};

async function postTodo(sessionId: string, params: Record<string, unknown>): Promise<{ details?: unknown; error?: string }> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/todos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const body = await response.json().catch(() => null) as { details?: unknown; error?: string } | null;
  if (!body) return { error: `HTTP ${response.status}` };
  if (!response.ok && !body.details) return { error: body.error ?? `HTTP ${response.status}` };
  return body;
}

export function TodoCard({ details, sessionId, hideHeader, onDetails }: { details: TodoDetails; sessionId?: string; hideHeader?: boolean; onDetails?: (next: TodoDetails) => void }) {
  const { t } = useI18n();
  const [live, setLive] = useState<TodoDetails | null>(null);
  // A new snapshot wins over this card's own last edit: in the dock the caller keeps
  // handing in the newest list, and the timeline's card still keeps the one it made.
  useEffect(() => setLive(null), [details, sessionId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const view = live ?? details;
  const tasks = visibleTodoTasks(view);
  const editable = typeof sessionId === "string" && sessionId !== "";

  const run = async (params: Record<string, unknown>) => {
    if (!sessionId) return null;
    setBusy(true);
    setError(null);
    try {
      const body = await postTodo(sessionId, params);
      // A refused call still answers with a full snapshot; adopting it would rewrite the
      // card (and the dock) to the session's current state on a click that did nothing.
      const refused = body.details && typeof body.details === "object"
        ? (body.details as { error?: unknown }).error
        : body.error;
      if (isTodoDetails(body.details) && !refused) {
        setLive(body.details);
        // The dock above the composer shows this list too: it owns the header counts,
        // so a click here has to reach it rather than only this card.
        onDetails?.(body.details);
      }
      const failure = body.details && typeof body.details === "object"
        ? (body.details as { error?: unknown }).error
        : body.error;
      if (typeof failure === "string") setError(failure);
      return body;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const counts = todoCounts(view);
  // An empty list draws a card only when it can be added to; a `list` call on an
  // empty list otherwise says nothing the result text does not already say.
  if (tasks.length === 0 && !editable) return null;

  return (
    <div
      role="group"
      aria-label={t("todo.title")}
      style={{
        borderTop: "1px solid var(--border)",
        background: "var(--bg-subtle)",
        padding: "6px 10px 8px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 8,
          color: "var(--text-dim)",
          fontSize: 11,
          marginBottom: 3,
          ...(hideHeader ? { display: "none" } : {}),
        }}
        data-todo-card-header={hideHeader ? "hidden" : "shown"}
      >
        <span style={{ fontWeight: 600 }}>{t("todo.title")}</span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {t("todo.summary", { completed: counts.completed, total: counts.total })}
        </span>
        {busy && <span role="status">{t("todo.saving")}</span>}
      </div>
      {/* The dock hides the header line, so the save status it carries has to surface here. */}
      {hideHeader && busy && (
        <div role="status" style={{ color: "var(--text-dim)", fontSize: 11, padding: "0 2px 2px" }}>
          {t("todo.saving")}
        </div>
      )}
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 1, fontSize: 12 }}>
        {tasks.map((task) => {
          const next = NEXT_STATUS[task.status];
          const blockedBy = blockedByIds(view, task);
          const completed = task.status === "completed";
          return (
            <li
              key={task.id}
              data-todo-id={task.id}
              data-todo-status={task.status}
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 6,
                minWidth: 0,
                lineHeight: 1.5,
                color: completed ? "var(--text-dim)" : "var(--text-muted)",
              }}
            >
              {editable && next ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run({ action: "update", id: task.id, status: next })}
                  aria-label={t("todo.markAs", { subject: task.subject, status: t(`todo.status.${next}`) })}
                  title={t("todo.markAs", { subject: task.subject, status: t(`todo.status.${next}`) })}
                  style={{
                    flexShrink: 0,
                    width: 14,
                    padding: 0,
                    border: "none",
                    background: "none",
                    color: STATUS_COLOR[task.status],
                    cursor: busy ? "default" : "pointer",
                    font: "inherit",
                  }}
                >
                  {STATUS_GLYPH[task.status]}
                </button>
              ) : (
                <span aria-hidden="true" style={{ flexShrink: 0, width: 14, color: STATUS_COLOR[task.status] }}>
                  {STATUS_GLYPH[task.status]}
                </span>
              )}
              <span
                style={{
                  minWidth: 0,
                  overflowWrap: "anywhere",
                  textDecoration: completed ? "line-through" : "none",
                }}
              >
                {task.subject}
              </span>
              {task.status === "in_progress" && task.activeForm && (
                <span style={{ flexShrink: 1, minWidth: 0, color: "var(--text-dim)", fontStyle: "italic", overflowWrap: "anywhere" }}>
                  {task.activeForm}
                </span>
              )}
              {task.owner && (
                <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 11 }}>
                  {t("todo.owner", { owner: task.owner })}
                </span>
              )}
              {blockedBy.length > 0 && (
                <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 11 }}>
                  {t("todo.blockedBy", { ids: blockedBy.map((id) => `#${id}`).join(", ") })}
                </span>
              )}
              {editable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run({ action: "delete", id: task.id })}
                  aria-label={t("todo.remove", { subject: task.subject })}
                  title={t("todo.remove", { subject: task.subject })}
                  style={{
                    flexShrink: 0,
                    marginLeft: "auto",
                    padding: "0 2px",
                    border: "none",
                    background: "none",
                    color: "var(--text-dim)",
                    cursor: busy ? "default" : "pointer",
                    font: "inherit",
                    lineHeight: 1,
                  }}
                >
                  ✕
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {error && (
        <div role="alert" style={{ color: "#f87171", fontSize: 11, marginTop: 4 }}>
          {error}
        </div>
      )}
      {editable && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const subject = draft.trim();
            if (!subject || busy) return;
            void run({ action: "create", subject }).then((body) => {
              // Only clear the box when the task was actually created. `null` means the
              // request never got an answer, and a failure means it was refused: either
              // way what the operator typed stays where it is.
              if (!body) return;
              const failure = body.details && typeof body.details === "object"
                ? (body.details as { error?: unknown }).error
                : body.error;
              if (!failure) setDraft("");
            });
          }}
          style={{ display: "flex", gap: 6, marginTop: 5 }}
        >
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("todo.addPlaceholder")}
            aria-label={t("todo.addPlaceholder")}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12,
              padding: "2px 6px",
              border: "1px solid var(--border)",
              borderRadius: 4,
              background: "var(--bg)",
              color: "var(--text)",
            }}
          />
          <button
            type="submit"
            disabled={busy || draft.trim() === ""}
            style={{
              fontSize: 11,
              padding: "2px 8px",
              border: "1px solid var(--border)",
              borderRadius: 4,
              background: "var(--bg)",
              color: "var(--text-muted)",
              cursor: busy || draft.trim() === "" ? "default" : "pointer",
            }}
          >
            {t("todo.add")}
          </button>
        </form>
      )}
    </div>
  );
}
