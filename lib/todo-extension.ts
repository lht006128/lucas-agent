import { Type } from "typebox";
import {
  defineTool,
  type InlineExtension,
  type LoadExtensionsResult,
} from "@earendil-works/pi-coding-agent";
import { TODO_TOOL_NAME } from "./todo-details";
import {
  TODO_STATE_ENTRY_TYPE,
  applyTodoMutation,
  readTodoState,
  type TodoMutationParams,
} from "./todo-store";

/**
 * Pi Web's own `todo` tool.
 *
 * It replaces `@juicesharp/rpiv-todo`: that extension only surfaces through the
 * terminal overlay, and its state can only be changed by a model call — so a web
 * UI could show the list but never edit it. Owning the tool puts the store, the
 * session entry and the panel's edit route in one process, which is the only
 * arrangement where a checkbox click is instant, survives a reload, and stays
 * the same list the model sees.
 *
 * The tool name, its parameter schema and the `details` envelope are the
 * extension's, so prompts, transcripts and replay stay compatible in both
 * directions.
 */

export const HOST_TODO_EXTENSION_NAME = "pi-web-todo";
const HOST_TODO_EXTENSION_PATH = `<inline:${HOST_TODO_EXTENSION_NAME}>`;
/** The package this tool takes the name from. */
const LEGACY_TODO_PACKAGE = "rpiv-todo";

const TODO_ACTION = Type.Union([
  Type.Literal("create"),
  Type.Literal("update"),
  Type.Literal("list"),
  Type.Literal("get"),
  Type.Literal("delete"),
  Type.Literal("clear"),
]);

const TODO_STATUS = Type.Union([
  Type.Literal("pending"),
  Type.Literal("in_progress"),
  Type.Literal("completed"),
  Type.Literal("deleted"),
]);

const METADATA = Type.Record(Type.String(), Type.Unknown(), {
  description: "Arbitrary metadata; pass null value for a key to delete that key on update",
});

/** Same wording as the extension's, since this text is the model's instructions. */
const PROMPT_SNIPPET = "Manage a task list to track multi-step progress";

const PROMPT_GUIDELINES = [
  "Use `todo` for complex work with 3+ steps, when the user gives you a list of tasks, or immediately after receiving new instructions to capture requirements. Skip it for single trivial tasks and purely conversational requests.",
  "When starting a task from the todo list, mark it in_progress BEFORE beginning work. Mark it completed IMMEDIATELY when done — never batch completions. Exactly one task in_progress at a time.",
  "Never mark a task completed if tests are failing, the implementation is partial, or you hit unresolved errors — keep it in_progress and create a new task for the blocker instead.",
  "Task status is a 4-state machine: pending → in_progress → completed, plus deleted as a tombstone. Pass activeForm (present-continuous label, e.g. 'researching existing tool') when marking in_progress.",
  'To change a task\'s status, call update with the task id and the target status, e.g. {"action":"update","id":3,"status":"completed"} or {"action":"update","id":3,"status":"in_progress","activeForm":"writing tests"}. status is the field that changes the task; an update without a mutable field (status or another) is rejected.',
];

export function createTodoExtension(): InlineExtension {
  return {
    name: HOST_TODO_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.registerTool(defineTool({
        name: TODO_TOOL_NAME,
        label: "Todo",
        description:
          "Manage a task list for tracking multi-step progress. Actions: create (new task, or several independent tasks at once via tasks[]), update (change status/fields/dependencies), list (all tasks, optionally filtered by status), get (single task details), delete (tombstone), clear (reset all). Status: pending → in_progress → completed, plus deleted tombstone. Use this to plan and track multi-step work like research, design, and implementation.",
        promptSnippet: PROMPT_SNIPPET,
        promptGuidelines: PROMPT_GUIDELINES,
        parameters: Type.Object({
          action: TODO_ACTION,
          subject: Type.Optional(Type.String({ description: "Task subject line (required for create unless tasks[] is set)" })),
          description: Type.Optional(Type.String({ description: "Long-form task description" })),
          activeForm: Type.Optional(Type.String({
            description: "Present-continuous spinner label shown while status is in_progress (e.g. 'writing tests')",
          })),
          status: Type.Optional(Type.Union([TODO_STATUS, Type.Null()], {
            description: "Set this task's status (update): one of pending, in_progress, completed, deleted. When action is list, filters returned tasks by this status.",
          })),
          blockedBy: Type.Optional(Type.Array(Type.Number(), { description: "Initial blockedBy ids (create only)" })),
          addBlockedBy: Type.Optional(Type.Array(Type.Number(), {
            description: "Task ids to add to blockedBy (update only, additive merge)",
          })),
          removeBlockedBy: Type.Optional(Type.Array(Type.Number(), {
            description: "Task ids to remove from blockedBy (update only, additive merge)",
          })),
          owner: Type.Optional(Type.String({ description: "Agent/owner assigned to this task" })),
          metadata: Type.Optional(METADATA),
          id: Type.Optional(Type.Number({ description: "Task id (required for update, get, delete)" })),
          includeDeleted: Type.Optional(Type.Boolean({
            description: "If true, list action returns deleted (tombstoned) tasks as well. Default: false.",
          })),
          tasks: Type.Optional(Type.Array(
            Type.Object({
              subject: Type.String({ description: "Task subject line" }),
              description: Type.Optional(Type.String({ description: "Long-form task description" })),
              activeForm: Type.Optional(Type.String({
                description: "Present-continuous spinner label shown while status is in_progress (e.g. 'writing tests')",
              })),
              blockedBy: Type.Optional(Type.Array(Type.Number(), {
                description: "Existing task ids this item waits on. Cannot name another item in this same batch; create the prerequisite first, then the dependent with blockedBy.",
              })),
              owner: Type.Optional(Type.String({ description: "Agent/owner assigned to this task" })),
              metadata: Type.Optional(METADATA),
            }),
            {
              description: "Batch create: independent tasks in one call, one-of with subject. The whole list is validated then committed together. Items cannot blockedBy each other; create the prerequisite first, then the dependent with blockedBy.",
            },
          )),
        }),
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
          const entries = ctx?.sessionManager ? ctx.sessionManager.getEntries() : [];
          const state = readTodoState(entries);
          const result = applyTodoMutation(state, params as TodoMutationParams);
          // Persist the snapshot on the branch, however the tool was reached: a call
          // made through another tool (`ctx.executeTool`) never lands as a standalone
          // `toolResult`, so its `details` alone would not survive replay.
          if (result.changed) pi.appendEntry(TODO_STATE_ENTRY_TYPE, result.details);
          return {
            content: [{ type: "text" as const, text: result.text }],
            details: result.details,
            ...(result.details.error ? { isError: true } : {}),
          };
        },
      }));
    },
  };
}

/** Whether the extension's own identity names the package this tool replaces. */
function identifiesAsLegacyTodo(extension: LoadExtensionsResult["extensions"][number]): boolean {
  const source = extension.sourceInfo?.source ?? "";
  const identifier = `${source}|${extension.path}`.replaceAll("\\", "/");
  return new RegExp(`(^|[\\/@|])${LEGACY_TODO_PACKAGE}(@|$|[\\/|])`).test(identifier);
}

/**
 * Keep Pi Web's `todo` tool when the extension it replaces is also loaded: the
 * two cannot both register the name, and the extension's copy is the one a web
 * panel cannot edit. Only an extension that both registers `todo` and names
 * `rpiv-todo` is dropped; an unrelated tool of that name is reported normally.
 */
export function preferPiWebTodoExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  const host = base.extensions.find((extension) => extension.path === HOST_TODO_EXTENSION_PATH);
  if (!host?.tools.has(TODO_TOOL_NAME)) return base;
  const legacyPaths = new Set(base.extensions
    .filter((extension) => extension.path !== HOST_TODO_EXTENSION_PATH)
    .filter((extension) => extension.tools.has(TODO_TOOL_NAME))
    .filter(identifiesAsLegacyTodo)
    .map((extension) => extension.path));
  if (legacyPaths.size === 0) return base;
  return {
    ...base,
    extensions: base.extensions.filter((extension) => !legacyPaths.has(extension.path)),
    errors: base.errors.filter((error) => {
      if (legacyPaths.has(error.path)) return false;
      if (error.path !== HOST_TODO_EXTENSION_PATH) return true;
      return ![...legacyPaths].some((legacyPath) => error.error === `Tool "${TODO_TOOL_NAME}" conflicts with ${legacyPath}`);
    }),
  };
}
