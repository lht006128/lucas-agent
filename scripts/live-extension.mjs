// Exercises the studio's extension dialog with a real probe extension: a new session's
// `session_start` asks a blocking question, and the page must show it and take an answer.
// The probe is copied into the agent directory for the run and removed afterwards.
//
//   node scripts/live-extension.mjs http://127.0.0.1:30141 <project-cwd>
import { chromium } from "playwright";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runtimeAgentDir } from "../lib/agent-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The same rule the server uses (`PI_CODING_AGENT_DIR` wins), so the probe lands where
// the running app actually reads extensions.
const agentDir = runtimeAgentDir(process.env);
const probeTarget = join(agentDir, "extensions", "studio-probe.ts");
const probeSource = join(here, "fixtures", "studio-probe-extension.ts");

const base = (process.argv[2] ?? "http://127.0.0.1:30141").replace(/\/$/, "");
const cwd = process.argv[3] ?? process.cwd();
const browser = await chromium.launch();
let code = 0;
const ok = (n, d = "") => console.log(`  ok   ${n}${d ? ` — ${d}` : ""}`);
const fail = (n, d = "") => {
  console.log(`  FAIL ${n}${d ? ` — ${d}` : ""}`);
  code = 1;
};

if (!existsSync(probeSource)) {
  console.log(`  FAIL probe fixture missing: ${probeSource}`);
  await browser.close();
  process.exit(1);
}
mkdirSync(dirname(probeTarget), { recursive: true });
copyFileSync(probeSource, probeTarget);
// A Ctrl+C in the ~40 s window must not leave a blocking question installed.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    rmSync(probeTarget, { force: true });
    process.exit(1);
  });
}

try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));

  // Create a session without a prompt: its wrapper starts, which is what runs
  // `session_start` and the extension.
  const created = await fetch(`${base}/api/agent/new`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, type: "ensure_session" }),
  });
  const createdBody = await created.json().catch(() => ({}));
  const sessionId = createdBody.sessionId ?? createdBody.data?.sessionId;
  if (!created.ok || !sessionId) {
    fail("a session was created", `${created.status} ${JSON.stringify(createdBody).slice(0, 120)}`);
    // Not `process.exit`: the `finally` removes the probe extension.
    throw new Error("no session");
  }
  ok("a session was created", sessionId);

  await page.goto(`${base}/studio/session/${encodeURIComponent(sessionId)}`, { waitUntil: "domcontentloaded" });
  await page.locator(".s-composer-input").first().waitFor({ timeout: 20000 });

  const dialog = page.locator('[role="dialog"][aria-label="Studio probe"]');
  const shown = await dialog.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  if (!shown) fail("the extension dialog is shown");
  else {
    ok("the extension dialog is shown");
    await page.screenshot({ path: "test-results/live/extension-dialog.png" });
    const labels = await dialog.locator("button").allInnerTexts();
    console.log("      buttons:", JSON.stringify(labels));
    // Not the maximize/collapse controls: the confirm answer is the affirmative option.
    const affirmative = dialog.locator("button").filter({ hasText: /确认|是|Yes|OK/i }).last();
    const target = (await affirmative.count()) > 0 ? affirmative : dialog.locator("button").last();
    await target.click();
    const gone = await dialog.waitFor({ state: "detached", timeout: 15000 }).then(() => true).catch(() => false);
    if (gone) ok("answering it closes the dialog");
    else fail("answering it closes the dialog");
  }

  const state = await (await fetch(`${base}/api/agent/${encodeURIComponent(sessionId)}?systemPrompt=0`)).json().catch(() => null);
  if (shown && state === null) fail("the session is still readable");

  if (errs.length > 0) fail("no page errors", errs.slice(0, 2).join(" | "));
  else ok("no page errors");
} catch (cause) {
  // A thrown failure still runs the cleanup below, and still fails the run.
  console.log("  FAIL script", String(cause).slice(0, 160));
  code = 1;
} finally {
  // A blocking question on every session start is not something to leave installed.
  rmSync(probeTarget, { force: true });
  await browser.close();
}
process.exitCode = code;
