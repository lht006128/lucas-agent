import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  EMPTY_TODO_STATE,
  TODO_STATE_ENTRY_TYPE,
  applyTodoMutation,
  readTodoState,
} = await jiti.import("./todo-store.ts");

const first = (params, state = EMPTY_TODO_STATE) => applyTodoMutation(state, params);

function withThree() {
  return applyTodoMutation(EMPTY_TODO_STATE, {
    action: "create",
    tasks: [{ subject: "Read the code" }, { subject: "Write the card" }, { subject: "Add tests" }],
  }).state;
}

test("create makes one task, or a batch, with ids from nextId", () => {
  const single = first({ action: "create", subject: "Read the code" });
  assert.equal(single.changed, true);
  assert.deepEqual(single.state.tasks.map((task) => [task.id, task.subject, task.status]), [[1, "Read the code", "pending"]]);
  assert.equal(single.state.nextId, 2);

  const batch = first({ action: "create", tasks: [{ subject: "a" }, { subject: "b" }] });
  assert.deepEqual(batch.state.tasks.map((task) => task.id), [1, 2]);
  assert.equal(batch.state.nextId, 3);
});

test("create refuses an empty subject and a blockedBy that names nothing", () => {
  assert.match(first({ action: "create" }).text, /Error: create needs a subject/);
  assert.match(first({ action: "create", subject: "   " }).text, /non-empty string/);
  assert.match(first({ action: "create", subject: "x", blockedBy: [7] }).text, /does not exist/);
});

test("the status machine: pending and in_progress reach completed, completed only reaches deleted", () => {
  const started = withThree();
  const running = applyTodoMutation(started, { action: "update", id: 1, status: "in_progress", activeForm: "reading" });
  assert.equal(running.details.error, undefined);
  assert.equal(running.state.tasks[0].status, "in_progress");
  assert.equal(running.state.tasks[0].activeForm, "reading");

  const done = applyTodoMutation(running.state, { action: "update", id: 1, status: "completed" });
  assert.equal(done.state.tasks[0].status, "completed");
  // Backwards is refused, and a refused call changes nothing.
  const back = applyTodoMutation(done.state, { action: "update", id: 1, status: "in_progress" });
  assert.match(back.text, /cannot go from completed to in_progress/);
  assert.equal(back.changed, false);
  assert.equal(back.state.tasks[0].status, "completed");
});

test("an update with no mutable field is refused instead of silently doing nothing", () => {
  const result = applyTodoMutation(withThree(), { action: "update", id: 2 });
  assert.match(result.text, /needs a field to change/);
  assert.equal(result.changed, false);
});

test("delete tombstones, and a tombstone does not come back", () => {
  const deleted = applyTodoMutation(withThree(), { action: "delete", id: 2 });
  assert.equal(deleted.changed, true);
  assert.equal(deleted.state.tasks[1].status, "deleted");
  const again = applyTodoMutation(deleted.state, { action: "delete", id: 2 });
  assert.match(again.text, /already deleted/);
  const revive = applyTodoMutation(deleted.state, { action: "update", id: 2, status: "pending" });
  assert.match(revive.text, /cannot go from deleted to pending/);
});

test("blockedBy refuses a cycle and drops the key when the last blocker goes", () => {
  const state = withThree();
  const blocked = applyTodoMutation(state, { action: "update", id: 3, addBlockedBy: [2] });
  assert.deepEqual(blocked.state.tasks[2].blockedBy, [2]);
  const cycle = applyTodoMutation(blocked.state, { action: "update", id: 2, addBlockedBy: [3] });
  assert.match(cycle.text, /close a cycle/);
  const self = applyTodoMutation(blocked.state, { action: "update", id: 2, addBlockedBy: [2] });
  assert.match(self.text, /cannot wait on itself/);
  const freed = applyTodoMutation(blocked.state, { action: "update", id: 3, removeBlockedBy: [2] });
  assert.equal("blockedBy" in freed.state.tasks[2], false);
});

test("list filters, hides tombstones unless asked, and reads nothing as no tasks", () => {
  const state = applyTodoMutation(withThree(), { action: "delete", id: 1 }).state;
  const finished = applyTodoMutation(state, { action: "update", id: 3, status: "completed" }).state;
  const list = applyTodoMutation(finished, { action: "list" });
  assert.match(list.text, /1\/2 done\./);
  assert.doesNotMatch(list.text, /Read the code/);
  const withDeleted = applyTodoMutation(finished, { action: "list", includeDeleted: true });
  assert.match(withDeleted.text, /Read the code/);
  const filtered = applyTodoMutation(finished, { action: "list", status: "pending" });
  assert.match(filtered.text, /Write the card/);
  assert.doesNotMatch(filtered.text, /Add tests/);
  assert.equal(first({ action: "list" }).text, "No tasks.");
});

test("clear empties the list and keeps nothing to replay", () => {
  const cleared = applyTodoMutation(withThree(), { action: "clear" });
  assert.deepEqual(cleared.state, { tasks: [], nextId: 1 });
  assert.match(cleared.text, /Cleared 3 tasks\./);
  assert.equal(applyTodoMutation(cleared.state, { action: "clear" }).changed, false);
});

test("every call returns the snapshot envelope the branch keeps", () => {
  const result = first({ action: "create", subject: "Read the code" });
  assert.equal(result.details.action, "create");
  assert.equal(result.details.nextId, result.state.nextId);
  assert.deepEqual(result.details.tasks, result.state.tasks);
  assert.equal(result.details.error, undefined);
});

test("replay reads the last snapshot, from a state entry or a tool result", () => {
  const older = first({ action: "create", subject: "Read the code" }).details;
  const newer = applyTodoMutation(first({ action: "create", subject: "Read the code" }).state, { action: "create", subject: "Write the card" }).details;
  const entries = [
    { type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: older },
    { type: "message", message: { role: "assistant", content: [] } },
    { type: "message", message: { role: "toolResult", toolName: "todo", details: newer } },
  ];
  assert.equal(readTodoState(entries).tasks.length, 2);
  // Order decides, not the kind of entry.
  assert.equal(readTodoState([...entries].reverse()).tasks.length, 1);
});

test("replay skips a damaged snapshot and keeps the one before it", () => {
  const good = first({ action: "create", subject: "Read the code" }).details;
  const entries = [
    { type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: good },
    { type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: { tasks: [{ id: 1, subject: "…truncated…" }], nextId: 2 } },
    { type: "message", message: { role: "toolResult", toolName: "other", details: { tasks: [], nextId: 1 } } },
  ];
  assert.equal(readTodoState(entries).tasks.length, 1);
  assert.equal(readTodoState([]).tasks.length, 0);
});
