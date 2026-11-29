import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { createTodoExtension, preferPiWebTodoExtension, HOST_TODO_EXTENSION_NAME } = await jiti.import("./todo-extension.ts");
const { TODO_STATE_ENTRY_TYPE } = await jiti.import("./todo-store.ts");

const HOST_PATH = `<inline:${HOST_TODO_EXTENSION_NAME}>`;

function loadExtension() {
  const tools = new Map();
  const entries = [];
  const pi = {
    registerTool: (definition) => tools.set(definition.name, definition),
    appendEntry: (customType, data) => entries.push({ customType, data }),
  };
  const extension = createTodoExtension();
  extension.factory(pi);
  return { tools, entries, tool: tools.get("todo") };
}

function extensionStub(path, source, toolNames) {
  return { path, sourceInfo: { source }, tools: new Map(toolNames.map((name) => [name, {}])) };
}

test("the extension is hidden and registers exactly one tool, named todo", () => {
  const extension = createTodoExtension();
  assert.equal(extension.name, HOST_TODO_EXTENSION_NAME);
  assert.equal(extension.hidden, true);
  const { tools } = loadExtension();
  assert.deepEqual([...tools.keys()], ["todo"]);
});

test("a call reads the branch, applies, and appends the snapshot it returns", async () => {
  const { tool, entries } = loadExtension();
  const result = await tool.execute("call-1", { action: "create", subject: "Read the code" }, undefined, undefined, {
    sessionManager: { getEntries: () => [] },
  });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /Read the code/);
  assert.equal(result.details.tasks.length, 1);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].customType, TODO_STATE_ENTRY_TYPE);
  assert.deepEqual(entries[0].data.tasks, result.details.tasks);
});

test("a read-only call appends nothing", async () => {
  const { tool, entries } = loadExtension();
  await tool.execute("call-1", { action: "list" }, undefined, undefined, {
    sessionManager: { getEntries: () => [] },
  });
  assert.equal(entries.length, 0);
});

test("a second call continues the branch's state, not a fresh one", async () => {
  const { tool } = loadExtension();
  const created = await tool.execute("call-1", { action: "create", subject: "Read the code" }, undefined, undefined, {
    sessionManager: { getEntries: () => [] },
  });
  const entries = [{ type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: created.details }];
  const second = await tool.execute("call-2", { action: "update", id: 1, status: "completed" }, undefined, undefined, {
    sessionManager: { getEntries: () => entries },
  });
  assert.equal(second.details.tasks.length, 1);
  assert.equal(second.details.tasks[0].status, "completed");
});

test("a refused call is an error result, and nothing is persisted", async () => {
  const { tool, entries } = loadExtension();
  const result = await tool.execute("call-1", { action: "update", id: 9, status: "completed" }, undefined, undefined, {
    sessionManager: { getEntries: () => [] },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no task #9/);
  assert.equal(entries.length, 0);
});

test("the extension it replaces is dropped, with the conflict error it caused", () => {
  const base = {
    extensions: [
      extensionStub(HOST_PATH, "<inline>", ["todo"]),
      extensionStub("/home/me/.pi/agent/npm/node_modules/@juicesharp/rpiv-todo/index.ts", "npm:@juicesharp/rpiv-todo", ["todo"]),
      extensionStub("/home/me/.pi/agent/extensions/other/index.ts", "local", ["read"]),
    ],
    errors: [
      { path: HOST_PATH, error: `Tool "todo" conflicts with /home/me/.pi/agent/npm/node_modules/@juicesharp/rpiv-todo/index.ts` },
      { path: "/home/me/.pi/agent/extensions/other/index.ts", error: "factory threw" },
    ],
  };
  const result = preferPiWebTodoExtension(base);
  assert.equal(result.extensions.length, 2);
  assert.deepEqual(result.errors.map((error) => error.error), ["factory threw"]);
});

test("an unrelated todo tool is left alone, and so is everything when ours did not load", () => {
  const unrelated = {
    extensions: [
      extensionStub(HOST_PATH, "<inline>", ["todo"]),
      extensionStub("/work/.pi/extensions/my-todo/index.ts", "local", ["todo"]),
    ],
    errors: [{ path: HOST_PATH, error: `Tool "todo" conflicts with /work/.pi/extensions/my-todo/index.ts` }],
  };
  assert.equal(preferPiWebTodoExtension(unrelated).extensions.length, 2);
  assert.equal(preferPiWebTodoExtension(unrelated).errors.length, 1);

  const oursMissing = {
    extensions: [extensionStub("/x/rpiv-todo/index.ts", "npm:@juicesharp/rpiv-todo", ["todo"])],
    errors: [],
  };
  assert.equal(preferPiWebTodoExtension(oursMissing).extensions.length, 1);
});
