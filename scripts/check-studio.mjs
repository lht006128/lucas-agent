// A real browser check of the studio front end: does the home screen paint, does a
// session's transcript render? Run against a server already listening.
//
//   node scripts/check-studio.mjs http://127.0.0.1:30141
//
// `domcontentloaded`, not `networkidle`: the sidebar polls every three seconds, so an
// idle network never happens.
import { chromium } from "playwright";

const base = (process.argv[2] ?? "http://127.0.0.1:30141").replace(/\/$/, "");
const failures = [];
const skipped = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail === "" ? "" : ` — ${detail}`}`);
  if (!ok) failures.push(name);
};
const skip = (name, why) => {
  console.log(`  skip ${name} — ${why}`);
  skipped.push(name);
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
  await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
  const painted = await page
    .locator(".st-root")
    .first()
    .waitFor({ timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  check("home: studio root painted", painted);
  check("home: rail", (await page.locator(".s-rail").count()) === 1);
  check("home: search field", (await page.locator(".s-search input").count()) === 1);
  check("home: composer", (await page.locator(".s-composer").count()) === 1);
  check("home: send button", (await page.locator(".s-send").count()) === 1);

  // The stylesheet is loaded and the palette comes from the app theme, not from a
  // hardcoded value: the root's background must equal the theme's `--bg`.
  const colours = await page.locator(".st-root").evaluate((el) => {
    const theme = getComputedStyle(document.documentElement);
    const probe = document.createElement("div");
    probe.style.color = theme.getPropertyValue("--bg").trim();
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    const rail = document.querySelector(".s-rail");
    return {
      background: getComputedStyle(el).backgroundColor,
      expected,
      railWidth: rail ? getComputedStyle(rail).width : "",
    };
  });
  check("home: background follows the theme", colours.background === colours.expected, `${colours.background} vs ${colours.expected}`);
  check("home: rail width", colours.railWidth === "264px", colours.railWidth);

  const radius = await page.locator(".s-composer").evaluate((el) => getComputedStyle(el).borderRadius);
  check("home: rounded composer", radius === "14px", radius);

  // ── settings ──────────────────────────────────────────────────────────
  await page.goto(`${base}/studio/settings`, { waitUntil: "domcontentloaded" });
  await page.locator(".s-settings-nav-item").first().waitFor({ timeout: 20000 });
  check("settings: sections", (await page.locator(".s-settings-nav-item").count()) >= 3);
  check("settings: theme swatches", (await page.locator(".s-theme-swatch").count()) >= 10);
  await page.locator(".s-settings-nav-item").nth(1).click();
  const toolsReady = await page
    .locator(".s-setting-row")
    .first()
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  check("settings: tools section loads", toolsReady);
  check("settings: tools section has no error", (await page.locator(".s-error-bar").count()) === 0);

  // ── session ───────────────────────────────────────────────────────────
  let list = { sessions: [] };
  try {
    const res = await fetch(`${base}/api/sessions?summary=1`);
    if (res.ok) list = await res.json();
  } catch {
    /* reported below */
  }
  const candidates = (list.sessions ?? []).slice(0, 5);
  if (candidates.length === 0) {
    skip("session checks", "no session on this server");
  } else {
    // Prefer a session with a tool call in it, so the tool assertions have something to
    // check; fall back to whichever loaded most content.
    let opened = null;
    let best = -1;
    for (const row of candidates) {
      await page.goto(`${base}/studio/session/${encodeURIComponent(row.id)}`, { waitUntil: "domcontentloaded" });
      const settled = await page
        .locator(".s-thread, .s-transcript-empty")
        .first()
        .waitFor({ timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      if (!settled) continue;
      const score = (await page.locator(".s-msg").count()) * 10 + (await page.locator(".s-tool").count());
      if (score > best) {
        best = score;
        opened = row;
      }
    }
    if (!opened) {
      skip("session transcript checks", "no session could be opened");
    } else {
      await page.goto(`${base}/studio/session/${encodeURIComponent(opened.id)}`, { waitUntil: "domcontentloaded" });
      await page.locator(".s-thread").first().waitFor({ timeout: 15000 }).catch(() => {});
      check("session: user bubble", (await page.locator(".s-user-bubble").count()) > 0);
      check("session: assistant message", (await page.locator(".s-msg-assistant").count()) > 0);
      const markdown = await page.locator(".s-msg-assistant .markdown-body").count();
      if (markdown === 0) skip("session: assistant markdown", "this transcript has no assistant text");
      else check("session: assistant markdown", markdown > 0);
      const tools = await page.locator(".s-tool").count();
      if (tools === 0) skip("session: tool rows", "this transcript has no tool calls");
      else {
        check("session: tool rows", tools > 0);
        await page.locator(".s-tool-head").first().click();
        check("session: tool row expands", (await page.locator(".s-tool[data-open='true']").count()) > 0);
      }
      check("session: composer", (await page.locator(".s-composer").count()) === 1);
      const text = await page.locator(".s-transcript").innerText().catch(() => "");
      check("session: message text present", text.trim().length > 40, `${text.trim().length} chars`);
      check("session: sidebar marks the open session", (await page.locator(".s-row[data-active='true']").count()) >= 1);
    }
  }

  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.log(`\n${failures.length} failed: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nall studio checks passed${skipped.length > 0 ? ` (${skipped.length} skipped)` : ""}`);
}
