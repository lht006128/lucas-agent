// Checks the frameless desktop shell over CDP: the page draws its own title bar, the
// window controls reach the main process, and Chromium's own computed `app-region` says
// the bar drags and the buttons do not.
//
// The window has to expose a debugging port first:
//
//   dist/win-unpacked/LUCAS.exe --remote-debugging-port=9222
//   node scripts/check-desktop.mjs            # or: npm run check:desktop
//
// Only the maximize control is exercised against the real window: minimize would hide
// the window the check is inspecting, and close would end it.
import { chromium } from "playwright";

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
let code = 0;
const ok = (name, detail = "") => console.log(`  ok   ${name}${detail ? ` — ${detail}` : ""}`);
const fail = (name, detail = "") => {
  console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  code = 1;
};

let browser;
try {
  browser = await chromium.connectOverCDP(endpoint);
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((candidate) => candidate.url().includes("/studio"));
  if (!page) {
    fail("the app page is reachable over CDP", `no /studio page among ${pages.length} (${pages.map((p) => p.url()).join(", ")})`);
  } else {
    const painted = await page
      .waitForSelector(".st-root", { timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    if (painted) ok("the app page is reachable over CDP", page.url());
    else fail("the studio page painted", "no .st-root within 30s");

    if (painted) {
      const bridge = await page.evaluate(() => Boolean(window.lucasWindow?.isElectron)).catch(() => false);
      if (bridge) ok("the preload bridge is exposed");
      else fail("the preload bridge is exposed");

      // The bar mounts once the bridge is read, so wait for it rather than counting now.
      const bar = page.locator(".s-titlebar");
      const shown = await bar.first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      if (shown) ok("the page draws a title bar");
      else fail("the page draws a title bar", "no .s-titlebar within 10s");

      if (shown) {
        if (await bar.first().isVisible()) ok("the bar is visible");
        else fail("the bar is visible");

        // `-webkit-app-region` is invisible to `getComputedStyle` in JS, but CDP's
        // computed style does carry it (`app-region`), so this asserts what Chromium
        // actually applied rather than what some stylesheet happens to contain.
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("DOM.enable");
        await cdp.send("CSS.enable");
        const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
        const regionOf = async (selector) => {
          const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
          if (!nodeId) return null;
          const { computedStyle } = await cdp.send("CSS.getComputedStyleForNode", { nodeId });
          return computedStyle.find((entry) => entry.name === "app-region")?.value ?? null;
        };
        const barRegion = await regionOf(".s-titlebar").catch(() => null);
        const controlsRegion = await regionOf(".s-titlebar-controls").catch(() => null);
        const buttonRegion = await regionOf(".s-winctl").catch(() => null);
        await cdp.detach().catch(() => {});
        if (barRegion === "drag") ok("the bar is a window drag region");
        else fail("the bar is a window drag region", `app-region=${barRegion}`);
        if (controlsRegion === "no-drag") ok("the controls opt out of dragging");
        else fail("the controls opt out of dragging", `app-region=${controlsRegion}`);
        if (buttonRegion === "none" || buttonRegion === "no-drag") ok("a button is not inside a drag region", `app-region=${buttonRegion}`);
        else fail("a button is not inside a drag region", `app-region=${buttonRegion}`);

        const controls = page.locator(".s-winctl");
        const count = await controls.count();
        if (count === 3) ok("three window controls", `${count}`);
        else fail("three window controls", `${count}`);

        // What the buttons claim is wired: the bridge must actually carry the methods the
        // title bar calls (the click path itself is exercised for maximize below).
        const labels = await page.evaluate(() => ({
          minimize: typeof window.lucasWindow?.minimize,
          close: typeof window.lucasWindow?.close,
          toggle: typeof window.lucasWindow?.toggleMaximize,
          min: document.querySelectorAll(".s-winctl")[0]?.getAttribute("aria-label"),
          max: document.querySelectorAll(".s-winctl")[1]?.getAttribute("aria-label"),
          cls: document.querySelectorAll(".s-winctl")[2]?.getAttribute("aria-label"),
        }));
        if (labels.min === "最小化" && (labels.max === "最大化" || labels.max === "还原") && labels.cls === "关闭" && labels.minimize === "function" && labels.close === "function" && labels.toggle === "function") {
          ok("minimize, maximize and close are wired", `max label: ${labels.max}, bridge ok`);
        } else {
          fail("minimize, maximize and close are wired", JSON.stringify(labels));
        }

        await page
          .screenshot({ path: "test-results/demo/desktop-frameless.png", timeout: 8000 })
          .catch(() => console.log("  note the screenshot could not be written (not a failure)"));

        // Maximize and back. A window that is already maximized (a small display, or a
        // previous run) restores first, so both directions are exercised either way.
        if (count !== 3) {
          fail("the window controls respond", "not three controls to click");
        } else {
          let before = await page.evaluate(() => window.outerWidth);
          await controls.nth(1).click();
          await page.waitForTimeout(900);
          let after = await page.evaluate(() => window.outerWidth);
          if (after < before - 40) {
            // It was maximized already: that click restored it, so `after` is the normal
            // width. Grow from here instead of clicking again.
            console.log("  note the window was already maximized; measuring from the restored width");
            before = after;
            await controls.nth(1).click();
            await page.waitForTimeout(900);
            after = await page.evaluate(() => window.outerWidth);
          }
          if (after > before + 40) ok("maximize grows the window", `${before} -> ${after}`);
          else fail("maximize grows the window", `${before} -> ${after}`);
          await controls.nth(1).click();
          await page.waitForTimeout(900);
          const back = await page.evaluate(() => window.outerWidth);
          if (Math.abs(back - before) <= 60) ok("restore returns the window", `${after} -> ${back} (was ${before})`);
          else fail("restore returns the window", `${after} -> ${back} (was ${before})`);
        }
      }
    }
  }
} catch (error) {
  fail("CDP session", String(error).slice(0, 200));
} finally {
  // Disconnect the client; the app was launched by someone else and keeps running.
  await browser?.close().catch(() => {});
}
process.exit(code);
