import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  TODO_TOOL_NAME,
  blockedByIds,
  isTodoDetails,
  todoCounts,
  visibleTodoTasks,
} = await jiti.import("./todo-details.ts");

const snapshot = {
  nextId: 5,
  tasks: [
    { id: 1, subject: "Read the code", status: "completed" },
    { id: 2, subject: "Write the card", status: "in_progress", activeForm: "writing the card", owner: "lucas" },
    { id: 3, subject: "Add tests", status: "pending", blockedBy: [2] },
    { id: 4, subject: "Gone", status: "deleted" },
  ],
};

test("the tool name is the one rpiv-todo registers", () => {
  assert.equal(TODO_TOOL_NAME, "todo");
});

test("a whole snapshot is accepted", () => {
  assert.equal(isTodoDetails(snapshot), true);
});

test("anything short of a snapshot is refused whole", () => {
  assert.equal(isTodoDetails(undefined), false);
  assert.equal(isTodoDetails(null), false);
  assert.equal(isTodoDetails({}), false);
  assert.equal(isTodoDetails({ tasks: [], nextId: 1 }), true);
  // A truncated list (another extension's marker in place of a task) must not
  // render half-filled, and must not hide an older valid snapshot.
  assert.equal(isTodoDetails({ tasks: [{ id: 1, subject: "a", status: "pending" }, "…more…"], nextId: 2 }), false);
  assert.equal(isTodoDetails({ tasks: [], nextId: "1" }), false);
  assert.equal(isTodoDetails({ tasks: [{ id: 1, subject: "a", status: "blocked" }], nextId: 2 }), false);
  assert.equal(isTodoDetails({ tasks: [{ id: 1, status: "pending" }], nextId: 2 }), false);
});

test("counts leave deleted tombstones out", () => {
  assert.deepEqual(todoCounts(snapshot), { total: 3, completed: 1, inProgress: 1, pending: 1 });
});

test("rows keep the order the list was built in", () => {
  assert.deepEqual(visibleTodoTasks(snapshot).map((task) => task.id), [1, 2, 3]);
});

test("blockers name only visible tasks", () => {
  const [completed, inProgress, pending] = visibleTodoTasks(snapshot);
  assert.deepEqual(blockedByIds(snapshot, completed), []);
  assert.deepEqual(blockedByIds(snapshot, inProgress), []);
  assert.deepEqual(blockedByIds(snapshot, pending), [2]);
  // A blocker that was deleted stops being a label.
  const withoutTwo = { nextId: 3, tasks: [snapshot.tasks[0], { ...snapshot.tasks[2], blockedBy: [2, 1] }] };
  assert.deepEqual(blockedByIds(withoutTwo, withoutTwo.tasks[1]), [1]);
});
