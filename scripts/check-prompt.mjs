// End-to-end check of the packaged client: create a session with a real prompt and
// read the transcript back. Run against a listening server.
//
//   node scripts/check-prompt.mjs http://127.0.0.1:30142
const base = (process.argv[2] ?? "http://127.0.0.1:30142").replace(/\/$/, "");

const cwdRes = await fetch(`${base}/api/default-cwd`, { method: "POST" });
const cwdBody = await cwdRes.json();
if (!cwdRes.ok || !cwdBody.cwd) {
  console.log(`  FAIL default-cwd: HTTP ${cwdRes.status}`);
  process.exit(1);
}
console.log(`  ok   default cwd: ${cwdBody.cwd}`);

const created = await fetch(`${base}/api/agent/new`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ cwd: cwdBody.cwd, type: "prompt", message: "只回复两个字：收到" }),
});
const createdBody = await created.json();
if (!created.ok || !createdBody.sessionId) {
  console.log(`  FAIL agent/new: HTTP ${created.status} ${createdBody.error ?? ""}`);
  process.exit(1);
}
const id = createdBody.sessionId;
console.log(`  ok   session: ${id}`);

let seconds = 0;
for (let i = 0; i < 40; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  seconds += 3;
  const running = await (await fetch(`${base}/api/agent/running`)).json();
  if (!(running.runningSessionIds ?? []).includes(id)) break;
}
console.log(`  ok   turn finished after ~${seconds}s`);

const detail = await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}?force=1&tail=50`)).json();
const messages = detail.context?.messages ?? [];
const assistant = messages.filter((m) => m.role === "assistant").pop();
const text = (assistant?.content ?? [])
  .filter((b) => b.type === "text")
  .map((b) => b.text)
  .join("");
console.log(`  ${assistant?.stopReason === "error" ? "FAIL" : "ok  "} assistant: stop=${assistant?.stopReason} "${text.slice(0, 40)}"`);
if (assistant?.errorMessage) {
  console.log(`       error: ${assistant.errorMessage.replace(/sk_[A-Za-z0-9_]+/g, "sk_***").slice(0, 160)}`);
}
if (assistant?.stopReason === "error") process.exitCode = 1;
