/**
 * The `todo` tool's state, reducer and branch replay.
 *
 * Pi Web owns the tool (ADR-style: the extension it replaces, `@juicesharp/rpiv-todo`,
 * is suppressed by `preferPiWebTodoExtension()`). Two things follow from owning it:
 *
 * - the state lives in memory here and is rebuilt from the branch on every call,
 *   so nothing depends on this process surviving;
 * - the snapshot is appended as a custom entry (`rpiv-todo-state`) after every
 *   state-changing call, which is how a call made through another tool — whose
 *   `toolResult` never lands on the branch as a standalone message — still
 *   survives. The entry type and the envelope shape are the extension's own, so a
 *   session written by either implementation replays in the other.
 */
import {
  TODO_TOOL_NAME,
  isTodoDetails,
  type TodoStatus,
  type TodoTask,
} from "./todo-details";

export const TODO_STATE_ENTRY_TYPE = "rpiv-todo-state";

export type TodoAction = "create" | "update" | "list" | "get" | "delete" | "clear";

export interface TodoState {
  tasks: TodoTask[];
  nextId: number;
}

/** The `details` every `todo` call returns; field names are the extension's. */
export interface TodoDetailsEnvelope extends TodoState {
  action: TodoAction;
  params: Record<string, unknown>;
  error?: string;
}

export interface TodoMutationResult {
  state: TodoState;
  details: TodoDetailsEnvelope;
  text: string;
  /** Whether the call moved the state, i.e. whether the snapshot has to be persisted. */
  changed: boolean;
}

export interface TodoMutationParams {
  [key: string]: unknown;
  action?: unknown;
  subject?: unknown;
  description?: unknown;
  activeForm?: unknown;
  status?: unknown;
  blockedBy?: unknown;
  addBlockedBy?: unknown;
  removeBlockedBy?: unknown;
  owner?: unknown;
  metadata?: unknown;
  id?: unknown;
  includeDeleted?: unknown;
  tasks?: unknown;
}

export const EMPTY_TODO_STATE: TodoState = { tasks: [], nextId: 1 };

/** `completed` only ever moves to `deleted`; `deleted` is terminal. */
const VALID_TRANSITIONS: Record<TodoStatus, ReadonlySet<TodoStatus>> = {
  pending: new Set<TodoStatus>(["in_progress", "completed", "deleted"]),
  in_progress: new Set<TodoStatus>(["pending", "completed", "deleted"]),
  completed: new Set<TodoStatus>(["deleted"]),
  deleted: new Set<TodoStatus>(),
};

const STATUSES: readonly TodoStatus[] = ["pending", "in_progress", "completed", "deleted"];

function isStatus(value: unknown): value is TodoStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

function transitionValid(from: TodoStatus, to: TodoStatus): boolean {
  return from === to || VALID_TRANSITIONS[from].has(to);
}

/** Would adding `additions` to `taskId`'s blockers close a cycle? */
function wouldCycle(tasks: readonly TodoTask[], taskId: number, additions: readonly number[]): boolean {
  const edges = new Map<number, number[]>();
  for (const task of tasks) {
    const merged = task.id === taskId
      ? [...new Set([...(task.blockedBy ?? []), ...additions])]
      : [...(task.blockedBy ?? [])];
    edges.set(task.id, merged);
  }
  const visiting = new Set<number>();
  const done = new Set<number>();
  const visit = (node: number): boolean => {
    if (visiting.has(node)) return true;
    if (done.has(node)) return false;
    visiting.add(node);
    for (const next of edges.get(node) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(node);
    done.add(node);
    return false;
  };
  for (const id of edges.keys()) {
    if (visit(id)) return true;
  }
  return false;
}

function idsOf(value: unknown): number[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  if (!value.every((entry) => Number.isSafeInteger(entry))) return undefined;
  return value as number[];
}

function stringField(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : undefined;
}

function taskLine(task: TodoTask): string {
  const mark = task.status === "completed" ? "[x]" : task.status === "in_progress" ? "[>]" : "[ ]";
  const blocked = task.blockedBy && task.blockedBy.length > 0 ? ` (waiting on ${task.blockedBy.map((id) => `#${id}`).join(", ")})` : "";
  const owner = task.owner ? ` @${task.owner}` : "";
  return `${mark} #${task.id} ${task.subject}${owner}${blocked}`;
}

function summary(tasks: readonly TodoTask[]): string {
  const visible = tasks.filter((task) => task.status !== "deleted");
  const completed = visible.filter((task) => task.status === "completed").length;
  return visible.length === 0 ? "No tasks." : `${completed}/${visible.length} done.`;
}

function fail(state: TodoState, action: TodoAction, params: Record<string, unknown>, message: string): TodoMutationResult {
  return {
    state,
    details: { action, params, tasks: state.tasks, nextId: state.nextId, error: message },
    text: `Error: ${message}`,
    changed: false,
  };
}

function clone(state: TodoState): TodoState {
  return { tasks: state.tasks.map((task) => ({ ...task })), nextId: state.nextId };
}

/**
 * Apply one `todo` call. Pure: the caller decides whether to keep the returned
 * state and whether to persist its snapshot.
 */
export function applyTodoMutation(state: TodoState, params: TodoMutationParams): TodoMutationResult {
  const action = params.action;
  if (typeof action !== "string" || !["create", "update", "list", "get", "delete", "clear"].includes(action)) {
    return fail(state, "list", params as Record<string, unknown>, "action must be one of create, update, list, get, delete, clear");
  }
  const todoAction = action as TodoAction;
  const raw = params as Record<string, unknown>;
  const next = clone(state);

  if (todoAction === "list") {
    const filter = isStatus(params.status) ? params.status : undefined;
    const includeDeleted = params.includeDeleted === true;
    const shown = next.tasks
      .filter((task) => (includeDeleted ? true : task.status !== "deleted"))
      .filter((task) => (filter ? task.status === filter : true));
    const body = shown.length === 0 ? "No tasks." : [summary(next.tasks), ...shown.map(taskLine)].join("\n");
    return { state, details: { action: todoAction, params: raw, tasks: next.tasks, nextId: next.nextId }, text: body, changed: false };
  }

  if (todoAction === "get") {
    if (!Number.isSafeInteger(params.id)) return fail(state, todoAction, raw, "get needs an id");
    const task = next.tasks.find((entry) => entry.id === params.id);
    if (!task) return fail(state, todoAction, raw, `no task #${params.id as number}`);
    const lines = [taskLine(task)];
    if (task.description) lines.push(task.description);
    return { state, details: { action: todoAction, params: raw, tasks: next.tasks, nextId: next.nextId }, text: lines.join("\n"), changed: false };
  }

  if (todoAction === "clear") {
    const count = next.tasks.length;
    return {
      state: EMPTY_TODO_STATE,
      details: { action: todoAction, params: raw, tasks: [], nextId: 1 },
      text: `Cleared ${count} task${count === 1 ? "" : "s"}.`,
      changed: count > 0,
    };
  }

  if (todoAction === "create") {
    const batch = Array.isArray(params.tasks) ? (params.tasks as Record<string, unknown>[]) : undefined;
    if (!batch && params.subject === undefined) {
      return fail(state, todoAction, raw, "create needs a subject or a tasks[] list");
    }
    const single: Record<string, unknown> = { subject: params.subject };
    for (const key of ["description", "activeForm", "owner", "metadata", "blockedBy"] as const) {
      if (params[key] !== undefined) single[key] = params[key];
    }
    const items = batch ?? [single];
    if (items.length === 0) return fail(state, todoAction, raw, "create needs at least one task");
    for (const [index, item] of items.entries()) {
      if (typeof item !== "object" || item === null) return fail(state, todoAction, raw, `tasks[${index}] is not an object`);
      const subject = stringField(item.subject);
      if (!subject || subject.trim() === "") return fail(state, todoAction, raw, `tasks[${index}].subject must be a non-empty string`);
    }
    const created: TodoTask[] = [];
    for (const item of items) {
      const blockedBy = idsOf(item.blockedBy);
      if (!blockedBy) return fail(state, todoAction, raw, "blockedBy must be a list of task ids");
      for (const id of blockedBy) {
        if (!next.tasks.some((task) => task.id === id && task.status !== "deleted")) {
          return fail(state, todoAction, raw, `blockedBy names #${id}, which does not exist; create the prerequisite first`);
        }
      }
      const task: TodoTask = {
        id: next.nextId,
        subject: (item.subject as string).trim(),
        status: "pending",
        ...(typeof item.description === "string" ? { description: item.description } : {}),
        ...(typeof item.activeForm === "string" ? { activeForm: item.activeForm } : {}),
        ...(typeof item.owner === "string" ? { owner: item.owner } : {}),
        ...(blockedBy.length > 0 ? { blockedBy } : {}),
        ...(item.metadata && typeof item.metadata === "object" ? { metadata: item.metadata as Record<string, unknown> } : {}),
      };
      next.tasks.push(task);
      created.push(task);
      next.nextId += 1;
    }
    return {
      state: next,
      details: { action: todoAction, params: raw, tasks: next.tasks, nextId: next.nextId },
      text: [summary(next.tasks), ...created.map(taskLine)].join("\n"),
      changed: true,
    };
  }

  if (todoAction === "delete") {
    if (!Number.isSafeInteger(params.id)) return fail(state, todoAction, raw, "delete needs an id");
    const task = next.tasks.find((entry) => entry.id === params.id);
    if (!task) return fail(state, todoAction, raw, `no task #${params.id as number}`);
    if (task.status === "deleted" || !transitionValid(task.status, "deleted")) {
      return fail(state, todoAction, raw, `#${task.id} is already deleted`);
    }
    task.status = "deleted";
    return {
      state: next,
      details: { action: todoAction, params: raw, tasks: next.tasks, nextId: next.nextId },
      text: [summary(next.tasks), `Deleted #${task.id} ${task.subject}`].join("\n"),
      changed: true,
    };
  }

  // update
  if (!Number.isSafeInteger(params.id)) return fail(state, todoAction, raw, "update needs an id");
  const task = next.tasks.find((entry) => entry.id === params.id);
  if (!task) return fail(state, todoAction, raw, `no task #${params.id as number}`);
  const changes: string[] = [];

  if (params.status !== undefined && params.status !== null) {
    if (!isStatus(params.status)) return fail(state, todoAction, raw, "status must be pending, in_progress, completed or deleted");
    if (!transitionValid(task.status, params.status)) {
      return fail(state, todoAction, raw, `#${task.id} cannot go from ${task.status} to ${params.status}`);
    }
    if (task.status !== params.status) {
      changes.push(`status ${task.status} → ${params.status}`);
      task.status = params.status;
    }
  }
  for (const key of ["subject", "description", "activeForm", "owner"] as const) {
    if (params[key] === undefined) continue;
    const value = stringField(params[key]);
    if (value === undefined) return fail(state, todoAction, raw, `${key} must be a string`);
    if (task[key] !== value) {
      task[key] = value;
      changes.push(key);
    }
  }
  if (params.metadata && typeof params.metadata === "object" && !Array.isArray(params.metadata)) {
    const merged = { ...(task.metadata ?? {}) };
    for (const [key, value] of Object.entries(params.metadata as Record<string, unknown>)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    task.metadata = merged;
    changes.push("metadata");
  }
  const add = idsOf(params.addBlockedBy);
  const remove = idsOf(params.removeBlockedBy);
  if (!add) return fail(state, todoAction, raw, "addBlockedBy must be a list of task ids");
  if (!remove) return fail(state, todoAction, raw, "removeBlockedBy must be a list of task ids");
  if (add.length > 0 || remove.length > 0) {
    for (const id of add) {
      if (id === task.id) return fail(state, todoAction, raw, `#${task.id} cannot wait on itself`);
      if (!next.tasks.some((entry) => entry.id === id && entry.status !== "deleted")) {
        return fail(state, todoAction, raw, `addBlockedBy names #${id}, which does not exist`);
      }
    }
    const dropped = new Set(remove);
    const merged = [...new Set([...(task.blockedBy ?? []), ...add])].filter((id) => !dropped.has(id));
    if (wouldCycle(next.tasks, task.id, merged)) {
      return fail(state, todoAction, raw, `blocking #${task.id} on those tasks would close a cycle`);
    }
    if (merged.length > 0) task.blockedBy = merged;
    else delete task.blockedBy;
    changes.push("blockedBy");
  }

  if (changes.length === 0) {
    return fail(state, todoAction, raw, `update needs a field to change on #${task.id}`);
  }
  return {
    state: next,
    details: { action: todoAction, params: raw, tasks: next.tasks, nextId: next.nextId },
    text: [summary(next.tasks), `#${task.id} ${task.subject}: ${changes.join(", ")}`].join("\n"),
    changed: true,
  };
}

/** The snapshot one branch entry carries, if it carries one. */
function snapshotOf(entry: unknown): TodoState | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  if (record.type === "custom" && record.customType === TODO_STATE_ENTRY_TYPE) {
    return isTodoDetails(record.data) ? { tasks: record.data.tasks, nextId: record.data.nextId } : null;
  }
  const message = (record.message ?? record) as Record<string, unknown>;
  if (message.role !== "toolResult" || message.toolName !== TODO_TOOL_NAME) return null;
  return isTodoDetails(message.details) ? { tasks: message.details.tasks, nextId: message.details.nextId } : null;
}

/**
 * The state at the end of a branch: the last snapshot either implementation left,
 * a custom entry (every state-changing call appends one) or a `todo` tool result.
 * A damaged snapshot is skipped, so the one before it still answers.
 */
export function readTodoState(entries: readonly unknown[]): TodoState {
  let latest: TodoState | null = null;
  for (const entry of entries) {
    const snapshot = snapshotOf(entry);
    if (snapshot) latest = snapshot;
  }
  return latest ?? { tasks: [], nextId: 1 };
}
