import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TodoDock } = await jiti.import("./TodoDock.tsx");
const { TodoCard } = await jiti.import("./TodoCard.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const render = (element) => renderToStaticMarkup(React.createElement(I18nProvider, null, element));

const details = {
  nextId: 5,
  tasks: [
    { id: 1, subject: "Read the harness", status: "completed" },
    { id: 2, subject: "Write the dock", status: "in_progress", activeForm: "writing the dock" },
    { id: 3, subject: "Add tests", status: "pending", blockedBy: [2] },
    { id: 4, subject: "Dropped", status: "deleted" },
  ],
};

test("the dock shows the plan with its counts and the task in progress", () => {
  const html = render(React.createElement(TodoDock, { details, sessionId: "s-1" }));
  assert.match(html, /class="todo-dock"/);
  assert.match(html, /1\/3 done/);
  assert.match(html, /writing the dock/);
  // Expanded while work is pending: the editable list is mounted inside it.
  assert.match(html, /data-todo-id="2" data-todo-status="in_progress"/);
  assert.match(html, /aria-expanded="true"/);
});

test("an empty list takes no room", () => {
  const html = render(React.createElement(TodoDock, { details: { tasks: [], nextId: 1 }, sessionId: "s-1" }));
  assert.equal(html, "");
});

test("a finished plan starts folded, and says so", () => {
  const done = { nextId: 3, tasks: [{ id: 1, subject: "a", status: "completed" }, { id: 2, subject: "b", status: "completed" }] };
  const html = render(React.createElement(TodoDock, { details: done, sessionId: "s-1" }));
  assert.match(html, /2\/2 done/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /data-todo-id/);
});

test("hideHeader drops the inner header row and keeps the rows and the form", () => {
  const hidden = render(React.createElement(TodoCard, { details, sessionId: "s-1", hideHeader: true }));
  assert.match(hidden, /data-todo-card-header="hidden"/);
  assert.match(hidden, /data-todo-card-header="hidden"[^>]*style="[^"]*display:none|style="[^"]*display:none[^"]*"[^>]*data-todo-card-header="hidden"/);
  // The rows and their controls are still there.
  assert.match(hidden, /data-todo-id="3"/);
  assert.match(hidden, /Add a task/);
  // Without the prop the header is drawn: a card that always hid it would fail here.
  const shown = render(React.createElement(TodoCard, { details, sessionId: "s-1" }));
  assert.match(shown, /data-todo-card-header="shown"/);
  assert.doesNotMatch(shown, /data-todo-card-header="shown"[^>]*style="[^"]*display:none/);
});

test("a folded dock still names the plan and its counts in one row", () => {
  const done = { nextId: 3, tasks: [{ id: 1, subject: "a", status: "completed" }, { id: 2, subject: "b", status: "completed" }] };
  const html = render(React.createElement(TodoDock, { details: done, sessionId: "s-1" }));
  assert.match(html, /2\/2 done/);
  // Folded: no rows, no add form, one toggle button.
  assert.doesNotMatch(html, /data-todo-id/);
  assert.doesNotMatch(html, /Add a task/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
});

test("every label the dock uses resolves in every supported locale", async () => {
  const { getLocalePlugin, getSupportedLocales } = await jiti.import("@/lib/i18n/registry");
  for (const locale of getSupportedLocales()) {
    const messages = getLocalePlugin(locale).messages;
    for (const key of [
      "todo.title", "todo.summary", "todo.expand", "todo.collapse",
      "todo.status.pending", "todo.status.in_progress", "todo.status.completed",
      "todo.markAs", "todo.remove", "todo.owner", "todo.blockedBy",
      "todo.add", "todo.addPlaceholder", "todo.saving",
    ]) {
      assert.ok(messages[key], `${locale} 缺 ${key}`);
    }
  }
});
