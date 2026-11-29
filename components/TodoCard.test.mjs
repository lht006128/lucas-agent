import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { MessageView } = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function renderMessage(message, props = {}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, { message, ...props }),
    ),
  );
}

const details = {
  nextId: 5,
  tasks: [
    { id: 1, subject: "Read the harness", status: "completed" },
    { id: 2, subject: "Write the card", status: "in_progress", activeForm: "writing the card", owner: "lucas" },
    { id: 3, subject: "Add tests", status: "pending", blockedBy: [2] },
    { id: 4, subject: "Dropped item", status: "deleted" },
  ],
};

function todoCall(id = "todo-1") {
  return {
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: id, toolName: "todo", input: { action: "list" } }],
  };
}

function todoResult(detailsValue, id = "todo-1") {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "todo",
    isError: false,
    timestamp: 2,
    content: [{ type: "text", text: "3 tasks" }],
    details: detailsValue,
  };
}

test("a todo call draws its snapshot in the timeline", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  assert.match(html, /Read the harness/);
  assert.match(html, /Write the card/);
  assert.match(html, /Add tests/);
  assert.match(html, /1\/3 done/);
});

test("the list shows while the card itself is collapsed", () => {
  // The card starts collapsed; the plan must not need a click to appear.
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  assert.match(html, /role="group"/);
});

test("completed rows stay visible and struck through", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  assert.match(html, /data-todo-id="1" data-todo-status="completed"/);
  assert.match(html, /text-decoration:line-through/);
});

test("deleted rows are not drawn", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  assert.doesNotMatch(html, /Dropped item/);
});

test("an in-progress row carries its active form, and a blocked one names its blockers", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  assert.match(html, /writing the card/);
  assert.match(html, /waiting on #2/);
});

test("a todo call with no result yet draws nothing extra", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map() });
  assert.doesNotMatch(html, /role="group"/);
});

test("a malformed snapshot is not rendered", () => {
  const html = renderMessage(todoCall(), {
    toolResults: new Map([["todo-1", todoResult({ tasks: [{ id: 1, subject: "half" }], nextId: 2 })]]),
  });
  assert.doesNotMatch(html, /role="group"/);
});

test("another tool's details never draw a todo list", () => {
  const html = renderMessage(
    { role: "assistant", content: [{ type: "toolCall", toolCallId: "read-1", toolName: "read", input: { path: "a.ts" } }] },
    { toolResults: new Map([["read-1", { ...todoResult(details, "read-1"), toolName: "read" }]]) },
  );
  assert.doesNotMatch(html, /Read the harness/);
});

test("without a session id the card stays read-only", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]) });
  // The card's own header is a button; the rows carry no control and there is no add form.
  assert.doesNotMatch(html, /aria-label="Mark /);
  assert.doesNotMatch(html, /aria-label="Delete /);
  assert.doesNotMatch(html, /Add a task/);
});

test("with a session id every row is a control and the card can add a task", () => {
  const html = renderMessage(todoCall(), { toolResults: new Map([["todo-1", todoResult(details)]]), sessionId: "s-1" });
  // pending and in_progress rows advance; completed has no next state, so its glyph stays text.
  assert.match(html, /aria-label="Mark Write the card as completed"/);
  assert.match(html, /aria-label="Mark Add tests as in progress"/);
  assert.match(html, /aria-label="Delete Read the harness"/);
  assert.match(html, /Add a task/);
});

test("an editable but empty list still draws, so a task can be added", () => {
  const html = renderMessage(todoCall(), {
    toolResults: new Map([["todo-1", todoResult({ tasks: [], nextId: 1 })]]),
    sessionId: "s-1",
  });
  assert.match(html, /role="group"/);
  assert.match(html, /Add a task/);
});
