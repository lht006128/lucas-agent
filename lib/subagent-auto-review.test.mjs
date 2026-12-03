import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { createSubagentExtension } = await jiti.import("./subagent-extension.ts");

const REVIEW_PROFILE = { name: "review", enabled: true, tools: ["read"], systemPrompt: "", displayName: "Verifier" };
const AUDIT_PROFILE = { name: "audit", enabled: true, tools: ["read"], systemPrompt: "", displayName: "Auditor" };

/**
 * A real-enough `ExtensionAPI` for the handlers under test: `on` records them, so a
 * test can fire one the way pi would.
 */
function harness({ profiles = [REVIEW_PROFILE], enabled = true, failStart = false, reviewLevel = "max" } = {}) {
  const handlers = new Map();
  const started = [];
  const notified = [];
  const tools = new Map();
  const pi = {
    registerTool(tool) { tools.set(tool.name, tool); },
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
  };
  let completions = [];
  const runtime = {
    async start(request) {
      if (failStart) throw new Error("start refused");
      started.push(request);
      const run = {
        sessionId: `sub-${started.length}`,
        parentSessionId: "parent",
        parentToolCallId: request.parentToolCallId,
        profile: request.profile,
        description: request.description,
        task: request.task,
        runInBackground: true,
        status: "running",
        createdAt: new Date().toISOString(),
      };
      const completion = Promise.resolve({ ...run, status: "completed", result: completions.shift() ?? "OK" });
      return { run, completion };
    },
    async notifyParent(run) { notified.push(run); },
  };
  createSubagentExtension(runtime, () => profiles, () => enabled, () => reviewLevel).factory(pi);
  const fire = (event, payload, ctx = { cwd: "/repo", sessionManager: { getSessionId: () => "parent" } }) =>
    handlers.get(event)?.(payload, ctx);
  const edit = (id = "call-1", input = { path: "components/TodoCard.tsx" }, extra = {}) => {
    fire("tool_call", { type: "tool_call", toolCallId: id, toolName: "edit", input });
    fire("tool_execution_end", { type: "tool_execution_end", toolCallId: id, toolName: "edit", isError: false, ...extra });
  };
  return { fire, edit, started, notified, tools, setCompletions: (values) => { completions = [...values]; }, setFailStart: (value) => { failStart = value; } };
}

test("only max dispatches automatically; mid and low leave it to the model", async () => {
  const run = async (level) => {
    const h = harness({ reviewLevel: level, profiles: [REVIEW_PROFILE, AUDIT_PROFILE] });
    h.edit();
    await new Promise((resolve) => setImmediate(resolve));
    return h;
  };
  assert.equal((await run("low")).started.length, 0, "low: nothing dispatched");
  assert.equal((await run("mid")).started.length, 0, "mid: nothing dispatched — the model decides");
  assert.equal((await run("max")).started.length, 1, "max: forced review");
});

test("below max, the system prompt tells the model it owns the decision", () => {
  const guideline = (level) => {
    const h = harness({ reviewLevel: level });
    const options = { appendSystemPrompt: "BASE" };
    h.fire("before_agent_start", { type: "before_agent_start", systemPromptOptions: options });
    return options.appendSystemPrompt;
  };
  assert.match(guideline("mid"), /复查档位：中/, "mid guideline present");
  assert.match(guideline("mid"), /Agent/, "mid: names the tool to use");
  assert.match(guideline("low"), /复查档位：低/, "low guideline present");
  assert.doesNotMatch(guideline("low"), /复查档位：中/, "low is not mid");
  assert.equal(guideline("max"), "BASE", "max leaves the prompt alone");
});

test("only max forces an end-of-run audit", async () => {
  const auditsFor = (level) => {
    const h = harness({ reviewLevel: level, profiles: [REVIEW_PROFILE, AUDIT_PROFILE] });
    h.edit();
    h.fire("agent_end", { messages: [{ role: "user", content: "do the thing" }] });
    h.fire("agent_settled", { aborted: false }, { cwd: "/repo", sessionManager: { getSessionId: () => "parent" } });
    return h.started.filter((request) => request.profile === "audit").length;
  };
  assert.equal(auditsFor("low"), 0, "low: no forced audit");
  assert.equal(auditsFor("mid"), 0, "mid: no forced audit");
  assert.equal(auditsFor("max"), 1, "max: forced audit");
});

test("the tool registrations still happen alongside the review hooks", () => {
  const h = harness();
  assert.deepEqual([...h.tools.keys()].sort(), ["Agent", "get_subagent_result", "steer_subagent"]);
});

test("a successful edit dispatches one background review of that file", async () => {
  const h = harness();
  h.edit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);
  const request = h.started[0];
  assert.equal(request.profile, "review");
  assert.equal(request.runInBackground, true);
  assert.equal(request.parentToolCallId, "call-1");
  assert.match(request.task, /components\/TodoCard\.tsx/);
  assert.match(request.description, /Review components\/TodoCard\.tsx/);
});

test("one review per turn: a second edit waits for the next turn", async () => {
  const h = harness();
  h.edit("call-1", { path: "a.ts" });
  h.edit("call-2", { path: "b.ts" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);

  h.fire("turn_start", { type: "turn_start", turn: 2 });
  h.edit("call-3", { path: "c.ts" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 2);
  assert.match(h.started[1].task, /c\.ts/);
});

test("a failed edit, a nested call, a disabled feature or a missing profile starts nothing", async () => {
  const failed = harness();
  failed.edit("call-1", { path: "a.ts" }, { isError: true });
  const nested = harness();
  nested.edit("call-1", { path: "a.ts" }, { parentToolCallId: "codemode-1" });
  const disabled = harness({ enabled: false });
  disabled.edit();
  const noProfile = harness({ profiles: [] });
  noProfile.edit();
  const readOnlyTool = harness();
  readOnlyTool.fire("tool_call", { type: "tool_call", toolCallId: "r1", toolName: "read", input: { path: "a.ts" } });
  readOnlyTool.fire("tool_execution_end", { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: false });
  await new Promise((resolve) => setImmediate(resolve));
  for (const h of [failed, nested, disabled, noProfile, readOnlyTool]) assert.equal(h.started.length, 0);
});

test("apply_patch names its files in the patch body", async () => {
  const h = harness();
  h.fire("tool_call", {
    type: "tool_call",
    toolCallId: "p1",
    toolName: "apply_patch",
    input: { patch: "*** Begin Patch\n*** Update File: lib/a.ts\n*** Add File: lib/b.ts\n*** End Patch" },
  });
  h.fire("tool_execution_end", { type: "tool_execution_end", toolCallId: "p1", toolName: "apply_patch", isError: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);
  assert.match(h.started[0].task, /lib\/a\.ts/);
  assert.match(h.started[0].task, /lib\/b\.ts/);
});

test("a turn where the model dispatched its own Agent is left alone: no duplicate review", async () => {
  const h = harness();
  h.fire("tool_call", {
    type: "tool_call",
    toolCallId: "agent-1",
    toolName: "Agent",
    input: { subagent_type: "review", prompt: "check it", description: "check" },
  });
  h.fire("tool_execution_end", { type: "tool_execution_end", toolCallId: "agent-1", toolName: "Agent", isError: false });
  h.edit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 0, "the model's own dispatch already covers the turn");

  // The next turn is the automatic review's again.
  h.fire("turn_start", { type: "turn_start", turn: 2 });
  h.edit("call-2", { path: "b.ts" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);
});

test("an Agent the model dispatched for something else does not silence the review", async () => {
  const h = harness();
  h.fire("tool_call", {
    type: "tool_call",
    toolCallId: "agent-1",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", prompt: "find the build command", description: "build" },
  });
  h.fire("tool_execution_end", { type: "tool_execution_end", toolCallId: "agent-1", toolName: "Agent", isError: false });
  h.edit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1, "a non-review dispatch leaves the edits unreviewed");
});

test("several parallel Agent calls in one turn stay possible", async () => {
  const h = harness();
  for (const id of ["a1", "a2", "a3"]) {
    h.fire("tool_call", { type: "tool_call", toolCallId: id, toolName: "Agent", input: { prompt: id, description: id } });
  }
  // The hook only observes; it never blocks or rewrites an Agent call.
  assert.equal(h.started.length, 0);
});

test("a file outside the session's folder is not reviewed", async () => {
  const h = harness();
  h.edit("call-1", { path: "C:/Users/me/AppData/Local/Temp/probe.mjs" });
  h.edit("call-2", { path: "../elsewhere/a.ts" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 0, "scratch and sibling paths are not this session's business");
});

test("a mixed edit names only the files inside the folder", async () => {
  const h = harness();
  h.fire("tool_call", {
    type: "tool_call",
    toolCallId: "p1",
    toolName: "apply_patch",
    input: { patch: "*** Begin Patch\n*** Update File: lib/a.ts\n*** Add File: C:/Users/me/AppData/Local/Temp/b.mjs\n*** End Patch" },
  });
  h.fire("tool_execution_end", { type: "tool_execution_end", toolCallId: "p1", toolName: "apply_patch", isError: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);
  assert.match(h.started[0].task, /lib\/a\.ts/);
  assert.doesNotMatch(h.started[0].task, /b\.mjs/);
});

test("a relative path resolves against the session folder and is reviewed", async () => {
  const h = harness();
  h.edit("call-1", { path: "components/TodoCard.tsx" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 1);
});

test("the review's completion is delivered through notifyParent", async () => {
  const h = harness();
  h.setCompletions(["lib/x.ts:3 — the branch is dead — it never runs"]);
  h.edit();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.notified.length, 1);
  assert.match(h.notified[0].result, /the branch is dead/);
});

// ── End-of-run audit ────────────────────────────────────────────────────────
const AUDIT_BOTH = [REVIEW_PROFILE, AUDIT_PROFILE];
const endOfRun = (text = "让 TodoDock 支持折叠") => ({
  type: "agent_end",
  messages: [
    { role: "user", content: text },
    { role: "assistant", content: [{ type: "text", text: "改好了。" }], stopReason: "stop" },
  ],
});

test("a finished turn with edits dispatches one audit carrying the request", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit();
  h.fire("agent_end", endOfRun());
    h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  const audits = h.started.filter((request) => request.profile === "audit");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].runInBackground, true);
  assert.match(audits[0].task, /components\/TodoCard\.tsx/);
  assert.match(audits[0].task, /让 TodoDock 支持折叠/);
});

test("a turn that changed nothing is not audited", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.fire("agent_end", endOfRun("这个问题怎么看？"));
    h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 0);
});

test("an aborted turn is not audited", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit();
  h.fire("agent_end", {
    type: "agent_end",
    messages: [
      { role: "user", content: "改一下" },
      { role: "assistant", content: [], stopReason: "aborted" },
    ],
  });
  h.fire("agent_settled", { type: "agent_settled", aborted: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 0);
});

test("a turn that ended in an error is not audited", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit();
  h.fire("agent_end", {
    type: "agent_end",
    messages: [
      { role: "user", content: "改一下" },
      { role: "assistant", content: [], stopReason: "error" },
    ],
  });
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 0);
});

test("each audit carries its own run's request, not the previous one", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit("call-1", { path: "lib/a.ts" });
  h.fire("agent_end", endOfRun("第一个请求：改 A"));
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  h.edit("call-2", { path: "lib/b.ts" });
  h.fire("agent_end", endOfRun("第二个请求：改 B"));
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  const audits = h.started.filter((request) => request.profile === "audit");
  assert.equal(audits.length, 2);
  assert.match(audits[1].task, /第二个请求：改 B/);
  assert.doesNotMatch(audits[1].task, /第一个请求/);
  assert.match(audits[1].task, /lib\/b\.ts/);
  assert.doesNotMatch(audits[1].task, /lib\/a\.ts/);
});

test("a skipped run does not leak its files into the next run's audit", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit("call-1", { path: "lib/a.ts" });
  h.fire("agent_end", endOfRun("第一轮"));
  h.fire("agent_settled", { type: "agent_settled", aborted: true });
  // A later, unrelated question-only run must not inherit lib/a.ts.
  h.fire("agent_end", endOfRun("这轮只是提问"));
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 0);
});

test("without an audit profile the hook stays quiet", async () => {
  const h = harness({ profiles: [REVIEW_PROFILE] });
  h.edit();
  h.fire("agent_end", endOfRun());
    h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 0);
});

test("the audit does not repeat on a second agent_end for the same turn", async () => {
  const h = harness({ profiles: AUDIT_BOTH });
  h.edit();
  h.fire("agent_end", endOfRun());
    h.fire("agent_settled", { type: "agent_settled", aborted: false });
  h.fire("agent_end", endOfRun());
    h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 1);
});

test("a failed audit start is dropped, not carried into the next run", async () => {
  const h = harness({ profiles: AUDIT_BOTH, failStart: true });
  h.edit("call-1", { path: "lib/a.ts" });
  h.fire("agent_end", endOfRun("第一轮"));
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.length, 0, "the start was refused");

  // Files and the request they came with are one unit: the next run must not audit
  // lib/a.ts under its own request, so a run that edits nothing dispatches nothing.
  h.setFailStart(false);
  h.fire("agent_end", endOfRun("第二轮"));
  h.fire("agent_settled", { type: "agent_settled", aborted: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.started.filter((request) => request.profile === "audit").length, 0);
});
