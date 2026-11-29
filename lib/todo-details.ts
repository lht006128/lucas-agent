/**
 * The snapshot `rpiv-todo` persists on every `todo` tool result.
 *
 * The extension rebuilds its list from these envelopes (`state/replay.ts` in
 * `@juicesharp/rpiv-todo`), so the transcript already carries the whole plan at
 * each call: Pi Web only has to read it to draw the list inline, the way Codex
 * shows its plan in the timeline. Nothing here writes, and the extension stays
 * the single writer of its own state.
 */

export const TODO_TOOL_NAME = "todo";

export type TodoStatus = "pending" | "in_progress" | "completed" | "deleted";

export interface TodoTask {
  id: number;
  subject: string;
  status: TodoStatus;
  description?: string;
  activeForm?: string;
  owner?: string;
  blockedBy?: number[];
  metadata?: Record<string, unknown>;
}

export interface TodoDetails {
  tasks: TodoTask[];
  nextId: number;
}

const TODO_STATUSES: ReadonlySet<unknown> = new Set<TodoStatus>([
  "pending",
  "in_progress",
  "completed",
  "deleted",
]);

const optional = (value: unknown, valid: (candidate: unknown) => boolean): boolean =>
  value === undefined || valid(value);

const isString = (value: unknown): boolean => typeof value === "string";

function isTodoTask(value: unknown): value is TodoTask {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(task.id)
    && typeof task.subject === "string"
    && TODO_STATUSES.has(task.status)
    && optional(task.description, isString)
    && optional(task.activeForm, isString)
    && optional(task.owner, isString)
    && optional(task.blockedBy, (candidate) => Array.isArray(candidate) && candidate.every((id) => Number.isSafeInteger(id)))
    && optional(task.metadata, (candidate) => typeof candidate === "object" && candidate !== null && !Array.isArray(candidate))
  );
}

/**
 * A whole snapshot or nothing. A `tasks[]` another extension truncated (a
 * marker string in place of a task) fails every check, so the card is not drawn
 * half-filled and an older, valid snapshot further up the transcript still is.
 */
export function isTodoDetails(value: unknown): value is TodoDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Record<string, unknown>;
  return Array.isArray(details.tasks)
    && details.tasks.every(isTodoTask)
    && Number.isSafeInteger(details.nextId);
}

export interface TodoCounts {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
}

/** Deleted tombstones stay out of every count, as the extension's own selectors do. */
export function todoCounts(details: TodoDetails): TodoCounts {
  const visible = details.tasks.filter((task) => task.status !== "deleted");
  return {
    total: visible.length,
    completed: visible.filter((task) => task.status === "completed").length,
    inProgress: visible.filter((task) => task.status === "in_progress").length,
    pending: visible.filter((task) => task.status === "pending").length,
  };
}

/**
 * Rows in the order the list was built (`id`), not grouped by status: this card
 * is one moment in a timeline, and a row that moves because its status changed
 * reads as a different task.
 */
export function visibleTodoTasks(details: TodoDetails): TodoTask[] {
  return details.tasks
    .filter((task) => task.status !== "deleted")
    .slice()
    .sort((a, b) => a.id - b.id);
}

/** The ids a row waits on, or `[]`. Only visible blockers are worth a label. */
export function blockedByIds(details: TodoDetails, task: TodoTask): number[] {
  if (!task.blockedBy || task.blockedBy.length === 0) return [];
  const visible = new Set(details.tasks.filter((entry) => entry.status !== "deleted").map((entry) => entry.id));
  return task.blockedBy.filter((id) => visible.has(id) && id !== task.id);
}
