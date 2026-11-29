"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { TodoCard } from "./TodoCard";
import { todoCounts, visibleTodoTasks, type TodoDetails } from "@/lib/todo-details";

/**
 * The session's plan, docked above the composer.
 *
 * The list used to exist only inside the `todo` call that produced it, so reading the
 * current plan meant scrolling back through the conversation. This keeps the latest
 * snapshot where the work happens: one line with the counts and the task in progress,
 * expanding to the same editable list the call cards show.
 *
 * It starts expanded while something is still pending and folded once everything is
 * done — until the operator opens or closes it by hand, which then sticks for the rest
 * of that session.
 */
export function TodoDock({ details, sessionId }: { details: TodoDetails; sessionId?: string }) {
  const { t } = useI18n();
  const [live, setLive] = useState<TodoDetails | null>(null);
  const [manual, setManual] = useState<boolean | null>(null);
  // Another session shows another plan: forget this one's fold choice and its edits.
  useEffect(() => {
    setManual(null);
    setLive(null);
  }, [sessionId]);
  // A newer snapshot from the transcript supersedes what this dock edited itself,
  // otherwise one click would freeze it on that state for the rest of the run.
  useEffect(() => {
    setLive((current) => (current === null ? current : null));
  }, [details]);
  const view = live ?? details;
  const tasks = visibleTodoTasks(view);
  const counts = todoCounts(view);
  const current = tasks.find((task) => task.status === "in_progress");
  const open = manual ?? counts.completed < counts.total;

  // Nothing to dock: an empty or fully-deleted list is not worth a permanent row.
  if (tasks.length === 0) return null;

  const label = open ? t("todo.collapse") : t("todo.expand");
  return (
    <div
      className="todo-dock"
      style={{
        flexShrink: 0,
        borderTop: "1px solid var(--border)",
        background: "var(--bg-panel)",
        fontSize: 12,
      }}
    >
      <button
        type="button"
        onClick={() => setManual(!open)}
        aria-expanded={open}
        aria-label={label}
        title={label}
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 8,
          width: "100%",
          padding: "5px 12px",
          background: "none",
          border: "none",
          color: "var(--text-dim)",
          fontSize: 11,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <span style={{ fontWeight: 600 }}>{t("todo.title")}</span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {t("todo.summary", { completed: counts.completed, total: counts.total })}
        </span>
        {current && (
          <span
            style={{
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontStyle: "italic",
            }}
          >
            ◐ {current.activeForm || current.subject}
          </span>
        )}
        <svg
          width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          style={{ flexShrink: 0, marginLeft: "auto", transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}
        >
          <polyline points="2 3.5 5 6.5 8 3.5" />
        </svg>
      </button>
      {open && (
        <div style={{ maxHeight: "40vh", overflowY: "auto", borderTop: "1px solid var(--border)" }}>
          <TodoCard details={view} sessionId={sessionId} hideHeader onDetails={setLive} />
        </div>
      )}
    </div>
  );
}
