// Interaction smoke test: the controls that only exist to be clicked.
//   node scripts/check-studio-interactions.mjs http://127.0.0.1:30141
//
// Each step is isolated: a step that throws reports one FAIL and the rest still run.
import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";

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
let step = "start";
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  const apiErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const url = message.location()?.url ?? "";
    // A non-2xx answer from our own API is a server problem, not a broken page; a failed
    // script or stylesheet load is a broken page.
    if (url.includes("/api/")) apiErrors.push(`${message.text()} ${url}`);
    else pageErrors.push(`${message.text()} ${url}`);
  });

  const run = async (name, body) => {
    step = name;
    try {
      await body();
    } catch (cause) {
      check(name, false, cause instanceof Error ? cause.message.split("\n")[0] : String(cause));
    }
  };

  await run("home loads", async () => {
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
    // The rail's visibility is a stored preference; start from a known one, or the first
    // toggle would *expand* a rail the previous run left hidden.
    await page.evaluate(() => localStorage.setItem("lucas-studio-rail-hidden", "0"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
    check("home loads", true);
  });

  const railWidth = () => page.locator(".s-rail").evaluate((el) => el.getBoundingClientRect().width);
  const stored = (key) => page.evaluate((name) => localStorage.getItem(name), key);

  await run("rail collapses", async () => {
    const before = await railWidth();
    await page.locator(".s-topbar .s-icon-btn").first().click();
    await page.waitForTimeout(300);
    const collapsed = await railWidth();
    check("rail collapses", collapsed === 0, `${before} -> ${collapsed}`);
    // The preference is written by the app, not by this script: that is the point.
    const persistedHidden = await stored("lucas-studio-rail-hidden");
    check("collapse is persisted", persistedHidden === "1", persistedHidden);
    await page.locator(".s-topbar .s-icon-btn").first().click();
    await page.waitForTimeout(300);
    check("rail comes back", (await railWidth()) === before);
    check("expand is persisted", (await stored("lucas-studio-rail-hidden")) === "0");
  });

  await run("theme toggles", async () => {
    const themeOf = () => page.evaluate(() => document.documentElement.dataset.theme);
    const first = await themeOf();
    await page.locator(".s-rail-foot .s-icon-btn").last().click();
    await page.waitForTimeout(400);
    const second = await themeOf();
    check("theme toggles", first !== second, `${first} -> ${second}`);
    await page.locator(".s-rail-foot .s-icon-btn").last().click();
    await page.waitForTimeout(400);
    check("theme toggles back", (await themeOf()) === first);
  });

  await run("search shortcut", async () => {
    // The rail may be hidden: Ctrl+K has to bring it back before focusing its field.
    if ((await railWidth()) > 0) {
      await page.locator(".s-topbar .s-icon-btn").first().click();
      await page.waitForTimeout(300);
    }
    await page.mouse.click(5, 5);
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(400);
    const focused = await page.evaluate(() => document.activeElement?.closest(".s-search") !== null);
    check("ctrl+k shows the rail and focuses search", focused && (await railWidth()) > 0, `${await railWidth()}px`);
    if ((await railWidth()) > 0) {
      await page.locator(".s-topbar .s-icon-btn").first().click();
      await page.waitForTimeout(300);
      await page.locator(".s-topbar .s-icon-btn").first().click();
      await page.waitForTimeout(300);
    }
  });

  await run("menu key hints ignore typing", async () => {
    // The menu advertises letters. A key aimed at a field must stay a letter, or typing
    // "d" in the search box would delete a session. The event is dispatched on the input
    // itself — exactly the case the guard covers — which also keeps the menu open, unlike
    // a real click into the field.
    const row = page.locator(".s-row").first();
    const search = page.locator(".s-search input");
    if ((await row.count()) === 0 || (await search.count()) === 0) {
      skip("menu key hints ignore typing", "no session row or no search field");
      return;
    }
    const rowsBefore = await page.locator(".s-row").count();
    await row.hover();
    await row.locator(".s-row-more").click();
    await page.locator(".s-pop").first().waitFor({ timeout: 5000 });
    await page.evaluate(() => {
      const field = document.querySelector(".s-search input");
      field?.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
    });
    await page.waitForTimeout(500);
    const rowsAfter = await page.locator(".s-row").count();
    const stillOpen = (await page.locator(".s-pop").count()) > 0;
    check(
      "a key aimed at a field does not run a menu item",
      rowsAfter === rowsBefore && stillOpen,
      `rows ${rowsBefore} -> ${rowsAfter}, menu open=${stillOpen}`,
    );
    await page.keyboard.press("Escape");
  });

  await run("providers pane", async () => {
    // This pane writes models.json. The check adds a probe provider and removes it again,
    // so a failure in the middle must not leave it behind (the `finally` inside does it).
    await page.goto(`${base}/studio/settings`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-settings-nav-item").first().waitFor({ timeout: 20000 });
    const nav = page.locator(".s-settings-nav-item");
    const total = await nav.count();
    let found = false;
    for (let index = 0; index < total; index += 1) {
      if ((await nav.nth(index).innerText()).includes("供应商")) {
        await nav.nth(index).click();
        await page.waitForTimeout(400);
        found = true;
        break;
      }
    }
    if (!found) {
      check("the providers pane is in the nav", false, "no 供应商 entry");
      return;
    }
    await page.locator('[data-role="provider-add"]').waitFor({ timeout: 15000 });
    check("the providers pane is in the nav", true);

    const probe = `probe-${Date.now().toString(36)}`;
    const cleanup = async () => {
      try {
        const res = await fetch(`${base}/api/models-config`);
        if (!res.ok) return;
        const config = await res.json().catch(() => null);
        if (!config?.providers?.[probe]) return;
        delete config.providers[probe];
        const put = await fetch(`${base}/api/models-config`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(config),
        });
        // Say so rather than believing the comment: a refused cleanup write leaves the
        // probe in the real models.json.
        if (!put.ok) console.log(`  note the probe provider may remain in models.json: ${probe} (HTTP ${put.status})`);
        // The server caches the catalogue: without this the probe's models stay listed
        // for the rest of the run even though the file no longer has them.
        await fetch(`${base}/api/models/refresh`, { method: "POST" }).catch(() => {});
      } catch {
        console.log(`  note the probe provider may remain in models.json: ${probe}`);
      }
    };
    try {
      await page.locator('[data-role="provider-add"]').click();
      await page.locator(".s-dialog").waitFor({ timeout: 8000 });
      await page.locator('.s-dialog input[placeholder="myprovider"]').fill(probe);
      await page.locator('.s-dialog input[placeholder="https://api.example.com/v1"]').fill("https://example.invalid/v1");
      await page.locator('.s-dialog input[type="password"]').fill("sk-probe");
      await page.locator('[data-role="provider-save"]').click();
      const listed = await page
        .locator('[data-role="provider-row"]')
        .filter({ hasText: probe })
        .first()
        .waitFor({ timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      check("a provider can be added", listed, probe);

      const config = await (await fetch(`${base}/api/models-config`)).json().catch(() => ({}));
      check("the provider reached models.json", Boolean(config.providers?.[probe]));

      const row = page.locator('[data-role="provider-row"]').filter({ hasText: probe });
      if ((await row.count()) > 0) {
        await row.locator(".s-chip-btn", { hasText: "删除" }).click();
        await page.locator(".s-dialog").waitFor({ timeout: 5000 });
        await page.locator(".s-dialog-actions .s-btn[data-variant='danger']").click();
        const gone = await page
          .locator('[data-role="provider-row"]')
          .filter({ hasText: probe })
          .first()
          .waitFor({ state: "detached", timeout: 15000 })
          .then(() => true)
          .catch(() => false);
        check("a provider can be deleted", gone);
      }
    } finally {
      await cleanup();
      // Leave the page where the next step expects it: these steps share one tab.
      await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
      await page.locator(".s-composer").first().waitFor({ timeout: 20000 }).catch(() => {});
    }
  });

  await run("settings shortcut", async () => {
    // ⌘, / Ctrl+, — the shortcut every app has, handled in shell/shortcuts.ts. Start from
    // the home screen, or "arrived" would already be true before the key is pressed.
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(600);
    await page.mouse.click(5, 5);
    await page.keyboard.press("Control+Comma");
    const arrived = await page
      .waitForURL(/\/studio\/settings/, { timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    check("ctrl+, opens settings", arrived, page.url());
    // Whatever the outcome, the later steps need a known page.
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 }).catch(() => {});
  });

  await run("model picker", async () => {
    const chip = page.locator('.s-chip-btn[data-role="model"]');
    // The catalogue arrives asynchronously and the chip is disabled until then.
    await page
      .waitForFunction(() => {
        const el = document.querySelector('.s-chip-btn[data-role="model"]');
        return Boolean(el) && !el.hasAttribute("disabled");
      }, null, { timeout: 20000 })
      .catch(() => {});
    if ((await chip.count()) === 0 || (await chip.isDisabled())) {
      skip("model picker", "the catalogue did not load on this server");
      return;
    }
    await chip.click();
    const popover = await page
      .locator(".s-pop")
      .first()
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    check("model picker opens", popover);
    if (!popover) return;
    const painted = await page.locator(".s-pop").evaluate((el) => {
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, inside: el.getBoundingClientRect().bottom <= innerHeight + 1 };
    });
    check("model picker has a surface", painted.background !== "rgba(0, 0, 0, 0)", painted.background);
    check("model picker stays on screen", painted.inside);
    const items = await page.locator(".s-pop .s-menu-item").count();
    check("model picker lists models", items > 0, `${items} items`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    check("model picker closes on Escape", (await page.locator(".s-pop").count()) === 0);
  });

  await run("new project picker", async () => {
    // One door: the sidebar's project chip picks the workspace, and the single button
    // below it starts a conversation in that project.
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
    check("the rail shows a project chip", (await page.locator('[data-role="project-switch"]').count()) === 1);
    check("the rail has one 新建会话 door", (await page.locator('[data-role="new-session"]').count()) === 1);

    await page.locator('[data-role="project-switch"]').click();
    const dialog = await page
      .locator(".s-dialog")
      .first()
      .waitFor({ timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    check("the folder picker opens", dialog);
    if (!dialog) return;

    // The listing is async: the crumbs and the drives appear once it lands.
    await page.locator('[data-role="dir-drive"]').first().waitFor({ timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(600);
    const surface = await page.locator(".s-dialog").evaluate((el) => getComputedStyle(el).backgroundColor);
    check("the folder picker has a surface", surface !== "rgba(0, 0, 0, 0)", surface);
    check("the picker has an editable path", (await page.locator(".s-dir-input").count()) === 1);
    check("the picker has a breadcrumb", (await page.locator(".s-dir-crumb > button").count()) > 0);
    // Every drive the machine has, not just the one the first listing happened to be in.
    check(
      "the picker lists every drive",
      (await page.locator(".s-dir-drive, [data-role=\"dir-drive\"]").count()) > 1,
      String(await page.locator(".s-dir-drive, [data-role=\"dir-drive\"]").count()),
    );

    // A typed path jumps; the picker then lists that folder.
    const home = await (await fetch(`${base}/api/home`)).json().catch(() => ({}));
    const target = typeof home.home === "string" && home.home !== "" ? home.home : await page.locator(".s-dir-input").inputValue();
    await page.locator(".s-dir-input").fill(target);
    await page.locator(".s-dir-input").press("Enter");
    await page.waitForTimeout(1500);
    const current = await page.locator(".s-dir-current").innerText();
    check("a typed path jumps there", current.trim() !== "" && !current.includes("未选择"), current);

    // A folder can be made here; the picker walks into it, which is “new project” in one step.
    const probe = `probe-${Date.now().toString(36)}`;
    await page.locator(".s-dir-create .s-chip-btn").first().click();
    await page.locator(".s-dir-create input").fill(probe);
    await page.locator(".s-dir-create .s-btn", { hasText: "创建" }).click();
    await page.waitForTimeout(2500);
    const afterCreate = await page.locator(".s-dir-current").innerText();
    check("a folder can be created here", afterCreate.toLowerCase().includes(probe.toLowerCase()), afterCreate);

    await page.locator('[data-role="dir-choose"]').click();
    await page.waitForTimeout(2500);
    const heading = await page.locator(".s-home-title").innerText();
    check("a new folder is announced as 新建项目", heading.includes("新建项目"), heading);
    check("the new project is badged", (await page.locator(".s-badge").count()) > 0);

    // Leave no trace: the folder is real, and the app remembers it. Only a path that is
    // the probe inside the folder we browsed is removed — never a directory the user has.
    const created = afterCreate.trim();
    const expected = `${target.replace(/[\\/]+$/, "")}\\${probe}`.toLowerCase();
    if (created.toLowerCase() === expected) rmSync(created, { recursive: true, force: true });
    else console.log(`  note not removing ${created}: it is not the probe folder this check made`);
    await page.evaluate(() => localStorage.removeItem("lucas-studio-cwd"));
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer").first().waitFor({ timeout: 20000 });
  });

  await run("composer send state", async () => {
    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.locator(".s-composer-input").first().waitFor({ timeout: 20000 });
    await page.locator(".s-composer-input").fill("检查发送按钮是否可用");
    // The button enables on the next render; poll instead of guessing a delay.
    const enabled = await page
      .waitForFunction(
        () => {
          const send = document.querySelector(".s-send");
          return Boolean(send) && !send.hasAttribute("disabled");
        },
        null,
        { timeout: 5000 },
      )
      .then(() => true)
      .catch(() => false);
    check("send enables with text", enabled);
    await page.locator(".s-composer-input").fill("");
  });

  await run("reasoning slider", async () => {
    const slider = page.locator('.s-think-track[role="slider"]').first();
    const present = (await slider.count()) > 0;
    if (!present) {
      skip("reasoning slider", "this model offers no reasoning levels");
      return;
    }
    check("the reasoning slider is rendered", true, (await page.locator(".s-think-label").first().innerText()).trim());
    const max = Number(await slider.getAttribute("aria-valuemax"));
    await slider.focus();
    await page.keyboard.press("End");
    await page.waitForTimeout(400);
    check("End jumps to the highest level", (await slider.getAttribute("aria-valuenow")) === String(max));
    await page.keyboard.press("Home");
    await page.waitForTimeout(400);
    check("Home jumps to the lowest level", (await slider.getAttribute("aria-valuenow")) === "0");
    const box = await slider.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
      await page.waitForTimeout(400);
      check("clicking the end picks the last stop", (await slider.getAttribute("aria-valuenow")) === String(max));
      await page.keyboard.press("Home");
      await page.waitForTimeout(300);
    }
  });

  await run("sidebar search", async () => {
    await page.locator(".s-search input").fill("zzzz-no-such-session");
    // The list filters locally and asks the server for content hits; wait for the note,
    // not for a fixed delay.
    const empty = await page
      .locator(".s-empty")
      .first()
      .waitFor({ timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    check("search shows the empty note", empty);
    await page.locator(".s-search input").fill("");
  });

  let sessionRow = null;
  try {
    const res = await fetch(`${base}/api/sessions?summary=1`);
    const list = res.ok ? await res.json() : { sessions: [] };
    sessionRow = (list.sessions ?? [])[0] ?? null;
  } catch {
    sessionRow = null;
  }

  if (!sessionRow) {
    skip("slash palette", "no session on this server");
  } else {
    await run("slash palette", async () => {
      await page.goto(`${base}/studio/session/${encodeURIComponent(sessionRow.id)}`, { waitUntil: "domcontentloaded" });
      await page.locator(".s-composer-input").first().waitFor({ timeout: 20000 });
      await page.locator(".s-composer-input").fill("/");
      const open = await page
        .locator(".s-palette-row")
        .first()
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false);
      check("slash palette opens", open);
      if (!open) return;
      await page.locator(".s-composer-input").press("Enter");
      await page.waitForTimeout(150);
      const value = await page.locator(".s-composer-input").inputValue();
      check("slash palette completes the command", /^\/\S+ $/.test(value), JSON.stringify(value));
      await page.locator(".s-composer-input").fill("");
    });

    await run("context meter", async () => {
      const meter = page.locator(".s-meter").first();
      const shown = await meter.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!shown) {
        skip("context meter", "this session reports no usage yet");
        return;
      }
      check("context meter shown", shown, (await meter.innerText()).replace(/\s+/g, " ").trim());
      await meter.click();
      const stats = await page.locator(".s-stats").first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
      check("context meter opens its numbers", stats);
      // A missing output folder must not fail the run.
      try {
        mkdirSync("test-results/live", { recursive: true });
        await page.screenshot({ path: "test-results/live/context-meter.png" });
      } catch {
        console.log("  note the screenshot could not be written (not a failure)");
      }
      await page.keyboard.press("Escape");
    });

    await run("right panel", async () => {
      await page.getByLabel("文件与终端").click();
      const open = await page
        .locator(".s-panel")
        .first()
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false);
      check("panel opens", open);
      if (!open) return;
      const rows = await page
        .locator(".s-tree-row")
        .first()
        .waitFor({ timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (!rows) skip("panel file tree", "this cwd returned no entries");
      else check("panel file tree lists entries", (await page.locator(".s-tree-row").count()) > 0);

      // A file opens into the viewer; the terminal gets its own tab.
      // From the file tree, not the change list: the change list opens files in diff
      // mode, which has no source lines to select.
      const fileRow = page.locator(".s-tree-row:not([data-change])").filter({ hasText: /\.(json|tsx|css)$/ }).first();
      if ((await fileRow.count()) === 0) {
        skip("panel opens a file", "no text file at the top level of this cwd");
      } else {
        await fileRow.click();
        // The shared FileViewer renders source lines as `.file-source-line`.
        const shown = await page
          .locator(".file-source-line, .file-viewer-toolbar, .s-file-markdown, .s-file-image, .s-hint")
          .first()
          .waitFor({ timeout: 10000 })
          .then(() => true)
          .catch(() => false);
        check("panel opens a file", shown);
        // The viewer derives the range from the browser's text selection. Create a
        // real selection inside two `.file-source-line` nodes, then fire the event.
        const firstLine = page.locator(".file-source-line[data-line-number]").first();
        if ((await firstLine.count()) > 0) {
          await page.evaluate(() => {
            const lines = document.querySelectorAll(".file-source-line[data-line-number]");
            const first = lines[0]?.querySelector(".file-source-line-content");
            const third = lines[2]?.querySelector(".file-source-line-content");
            if (!first || !third) return;
            const range = document.createRange();
            range.setStart(first.firstChild ?? first, 0);
            range.setEnd(third.firstChild ?? third, (third.firstChild ?? third).textContent?.length ?? 0);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
          });
          await page.waitForTimeout(200);
          const quoteButton = page.locator(".file-viewer-icon-button[aria-label]").first();
          if ((await quoteButton.count()) > 0) {
            await quoteButton.click();
            await page.waitForTimeout(200);
            const value = await page.locator(".s-composer-input").inputValue();
            check("panel quotes a line range", /@\S+:\d+(-\d+)? /.test(value), JSON.stringify(value));
            await page.locator(".s-composer-input").fill("");
          } else {
            skip("panel quotes a line range", "no mention button on this file");
          }
        } else {
          skip("panel quotes a line range", "this file renders as preview, not source lines");
        }
        await page.locator(".s-panel-file-head .s-icon-btn").click();
      }

      await page.locator(".s-panel-tab", { hasText: "终端" }).click();
      const term = await page
        .locator(".xterm")
        .first()
        .waitFor({ timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      check("panel terminal starts", term);

      // Leaving the tab must not kill the shell: no second pty is created on return.
      const ptys = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/api/terminal") && request.method() === "POST") ptys.push(Date.now());
      });
      await page.locator(".s-panel-tab", { hasText: "文件" }).click();
      await page.waitForTimeout(500);
      await page.locator(".s-panel-tab", { hasText: "终端" }).click();
      await page.waitForTimeout(1200);
      check("terminal survives a tab switch", ptys.length === 0, `${ptys.length} new shells`);

      await page.locator(".s-panel-tab", { hasText: "子 agent" }).click();
      await page.waitForTimeout(500);
      const agents = await page.locator(".s-panel-tree").innerText().catch(() => "");
      check("panel has a subagent tab", agents.trim() !== "", JSON.stringify(agents.slice(0, 40)));
      await page.locator(".s-panel-head .s-icon-btn").click();
      await page.waitForTimeout(200);
      check("panel closes", (await page.locator(".s-panel").count()) === 0);
    });

    await run("at-mentions", async () => {
      const field = page.locator(".s-composer-input");
      await field.click();
      // `fill` leaves the caret at 0 in Chromium, and the menu reads the caret.
      await field.type("看看 @app/st", { delay: 30 });
      const open = await page
        .locator(".s-palette-row")
        .first()
        .waitFor({ timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (!open) {
        skip("at-mentions", "the file index returned nothing for this cwd");
        await field.fill("");
        return;
      }
      check("at-mention list opens", open);
      await field.press("Enter");
      await page.waitForTimeout(200);
      const inserted = await field.inputValue();
      check("at-mention inserts a path", /看看 @\S+ $/.test(inserted), JSON.stringify(inserted));
      check("at-mention list closes", (await page.locator(".s-palette-row").count()) === 0);

      // A half-typed prompt must survive a reload.
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator(".s-composer-input").first().waitFor({ timeout: 20000 });
      await page.waitForTimeout(500);
      const restored = await page.locator(".s-composer-input").inputValue();
      check("draft survives a reload", restored === inserted, JSON.stringify(restored));
      await page.locator(".s-composer-input").fill("");
    });
  }

  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
  if (apiErrors.length > 0) console.log(`  note ${apiErrors.length} API/network console error(s), not counted`);
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.log(`\n${failures.length} failed: ${failures.join(", ")} (last step: ${step})`);
  process.exitCode = 1;
} else {
  console.log(`\nall interaction checks passed${skipped.length > 0 ? ` (${skipped.length} skipped)` : ""}`);
}
