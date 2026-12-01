// A real browser check of the studio front end: does the home screen paint, and does a
// session's transcript actually render? Run against a server already listening.
//
//   node scripts/check-studio.mjs http://127.0.0.1:30157
import { chromium } from "playwright";

const base = (process.argv[2] ?? "http://127.0.0.1:30157").replace(/\/$/, "");
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail === "" ? "" : ` — ${detail}`}`);
  if (!ok) failures.push(name);
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  // ── home ──────────────────────────────────────────────────────────────
  await page.goto(`${base}/studio`, { waitUntil: "networkidle" });
  check("home: studio root painted", (await page.locator(".st-root").count()) === 1);
  check("home: greeting", (await page.locator(".st-greeting").count()) === 1);
  check("home: composer", (await page.locator(".st-composer").count()) === 1);
  const bg = await page.locator(".st-root").evaluate((el) => getComputedStyle(el).backgroundColor);
  // The palette is the studio's own; the exact value is checked so a lost stylesheet
  // (which is what a bad import looks like) fails here.
  check("home: studio palette applied", bg === "rgb(22, 22, 24)", bg);
  const radius = await page.locator(".st-composer").evaluate((el) => getComputedStyle(el).borderRadius);
  check("home: rounded composer", radius === "20px", radius);
  const rail = await page.locator(".st-rail").evaluate((el) => getComputedStyle(el).width);
  check("home: rail width", rail === "224px", rail);

  // ── session ───────────────────────────────────────────────────────────
  let list = { sessions: [] };
  try {
    const res = await fetch(`${base}/api/sessions?summary=1`);
    if (res.ok) list = await res.json();
  } catch {
    /* reported by the check below */
  }
  const withName = (list.sessions ?? []).find((row) => row.name);
  if (!withName) {
    check("session: a named session exists to open", false, "none found");
  } else {
    await page.goto(`${base}/studio/session/${encodeURIComponent(withName.id)}`, { waitUntil: "networkidle" });
    const settled = await page
      .locator(".st-msg, .st-skeleton")
      .first()
      .waitFor({ timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    check("session: view settled (messages or skeleton)", settled);
    const bubbles = await page.locator(".st-msg").count();
    const skeleton = await page.locator(".st-skeleton").count();
    check("session: transcript rendered", bubbles > 0, `${bubbles} messages`);
    // Distinguishes "loaded and empty" from "never loaded".
    check("session: skeleton replaced by content", bubbles > 0 && skeleton === 0, `skeleton=${skeleton}`);
    const text = await page.locator(".st-thread").innerText().catch(() => "");
    check("session: message text present", text.trim().length > 40, `${text.trim().length} chars`);
    check("session: user bubble styled", (await page.locator(".st-msg-user").count()) > 0);
    check("session: composer present", (await page.locator(".st-send").count()) === 1);
  }

  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.log(`\n${failures.length} failed: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nall studio checks passed");
}
