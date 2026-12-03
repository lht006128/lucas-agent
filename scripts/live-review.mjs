// End-to-end of the review loop: the model delegates to the `review` subagent, the child
// runs as its own session, and the panel lists it. **It spends real turns**, so it is not
// part of `check:studio`.
//
//   node scripts/live-review.mjs http://127.0.0.1:30141 <project-cwd>
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:30142";
const cwd = process.argv[3] ?? "G:\\测试agent\\lucas-agent";
const browser = await chromium.launch();
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));

  await page.goto(`${base}/studio?cwd=${encodeURIComponent(cwd)}`, { waitUntil: "domcontentloaded" });
  await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);

  await page.locator(".s-composer-input").fill(
    "用 Agent 工具派一个 subagent_type 为 review 的子 agent，任务只有一句话：确认仓库根目录存在 AGENTS.md，然后只回复 OK。等它结束后把它的结论告诉我。",
  );
  await page.locator(".s-send").click();
  await page.waitForURL(/\/studio\/session\//, { timeout: 60000 });
  const sessionId = page.url().split("/").pop();
  console.log("session:", sessionId);
  await page.locator(".s-composer-input").first().waitFor({ timeout: 20000 });

  const settled = await page
    .waitForFunction(() => !document.querySelector(".s-phase"), null, { timeout: 240000 })
    .then(() => true)
    .catch(() => false);
  console.log(`${settled ? "  ok  " : "  FAIL"} turn settled`);

  const reply = await page.locator(".s-msg-assistant .markdown-body").last().innerText().catch(() => "");
  console.log("      reply:", JSON.stringify(reply.replace(/\s+/g, " ").slice(0, 200)));
  const errors = await page.locator(".s-msg-error, .s-error-bar").count();
  console.log(`${errors === 0 ? "  ok  " : "  FAIL"} no error banner`);

  // The subagent should exist as its own session with a subagent relation.
  const list = await (await fetch(`${base}/api/sessions?summary=1`)).json();
  const children = (list.sessions ?? []).filter((row) => row.parentSessionId === sessionId);
  console.log(`${children.length > 0 ? "  ok  " : "  FAIL"} subagent session(s): ${children.map((c) => `${c.relation?.profile ?? "?"}`).join(", ")}`);
  if (children.length === 0) code = 1;

  // And the panel tab lists it.
  await page.getByLabel("文件与终端").click();
  await page.locator(".s-panel-tab", { hasText: "子 agent" }).click();
  await page.waitForTimeout(1200);
  const rows = await page.locator('.s-panel-tree [type="button"]').count();
  console.log(`${rows > 0 ? "  ok  " : "  FAIL"} agents tab rows: ${rows}`);
  await page.screenshot({ path: "test-results/final5/real-subagent.png" });
  console.log("pageerrors:", errs.slice(0, 3));
} finally {
  await browser.close();
}
process.exitCode = code;
