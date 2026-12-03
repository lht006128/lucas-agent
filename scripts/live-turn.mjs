// End-to-end against a real model: open a session, ask for one tool call, and check the
// transcript. **It spends a real turn**, so it is not part of `check:studio`.
//
//   node scripts/live-turn.mjs http://127.0.0.1:30141 <project-cwd>
import { chromium } from "playwright";

const base = (process.argv[2] ?? "http://127.0.0.1:30141").replace(/\/$/, "");
const cwd = process.argv[3] ?? process.cwd();
const browser = await chromium.launch();
let code = 0;
const fail = (name, detail = "") => {
  console.log(`  FAIL ${name}${detail === "" ? "" : ` — ${detail}`}`);
  code = 1;
};
const ok = (name, detail = "") => console.log(`  ok   ${name}${detail === "" ? "" : ` — ${detail}`}`);

try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));

  await page.goto(`${base}/studio?cwd=${encodeURIComponent(cwd)}`, { waitUntil: "domcontentloaded" });
  await page.locator(".s-composer").first().waitFor({ timeout: 20000 });

  // The chip fills in when the catalogue lands, so wait for it rather than sleeping.
  const chip = page.locator('.s-chip-btn[data-role="model"]');
  const chipReady = await chip
    .locator("xpath=self::*[not(@disabled)]")
    .first()
    .waitFor({ timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (!chipReady) fail("model chip loaded");
  else ok("model chip", (await chip.innerText()).replace(/\s+/g, " ").trim());

  await page.locator(".s-composer-input").fill(
    "用 read 工具读 app/studio/page.tsx 的第 1 行，然后用一句话告诉我这一行是什么。不要改任何文件。",
  );
  await page.locator(".s-send").click();
  // The send on the home screen creates the session and navigates.
  const navigated = await page
    .waitForURL(/\/studio\/session\//, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!navigated) fail("navigated to the session");
  else ok("navigated to the session");

  // Observe the run itself first: a turn that was never seen running cannot be said to
  // have settled. The send button turns into Stop while the engine is busy; the phase
  // chip is not usable here because streaming content replaces it.
  const started = await page
    .locator('.s-send[data-stop="true"]')
    .first()
    .waitFor({ timeout: 30000 })
    .then(() => true)
    .catch(() => false);
  if (!started) fail("the turn was observed running");
  else ok("the turn was observed running");

  // A tool card proves the tool loop ran. A finished *successful* call, not merely one
  // that stopped: `error` is also "not running".
  const tool = await page
    .locator('.s-tool[data-state="ok"]')
    .first()
    .waitFor({ timeout: 120000 })
    .then(() => true)
    .catch(() => false);
  if (!tool) fail("a tool call succeeded");
  else {
    const card = page.locator('.s-tool[data-state="ok"]').first();
    ok("a tool call succeeded", (await card.locator(".s-tool-name").innerText()).trim());
    await card.locator(".s-tool-head").click();
    await page.waitForTimeout(400);
    const hasResult = (await card.locator(".s-tool-label", { hasText: "结果" }).count()) > 0;
    const text = (await card.locator(".s-tool-pre").last().innerText().catch(() => "")).trim();
    if (!hasResult || text === "") fail("the tool result is shown");
    else ok("the tool result is shown", JSON.stringify(text.replace(/\s+/g, " ").slice(0, 80)));
  }

  // The run must end: Stop becomes Send again when the engine stops.
  const settled = await page
    .waitForFunction(() => !document.querySelector('.s-send[data-stop="true"]'), null, { timeout: 180000 })
    .then(() => true)
    .catch(() => false);
  if (!settled) fail("turn settled");
  else ok("turn settled");

  const reply = (await page.locator(".s-msg-assistant .markdown-body").last().innerText().catch(() => "")).trim();
  if (reply === "") fail("assistant replied");
  else ok("assistant replied", JSON.stringify(reply.replace(/\s+/g, " ").slice(0, 140)));

  const errors = await page.locator(".s-msg-error, .s-error-bar").count();
  if (errors !== 0) fail("no error banner", `${errors}`);
  else ok("no error banner");

  await page.screenshot({ path: "test-results/live/real-turn.png" });
  if (errs.length > 0) fail("no page errors", errs.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}
process.exitCode = code;
