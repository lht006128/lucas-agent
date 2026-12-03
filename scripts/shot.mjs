// Screenshots for eyeballing the studio UI. Temporary dev helper.
//   node scripts/shot.mjs http://127.0.0.1:30141 out-dir
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const base = (process.argv[2] ?? "http://127.0.0.1:30141").replace(/\/$/, "");
const dir = process.argv[3] ?? "test-results/shots";
mkdirSync(dir, { recursive: true });

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  const shoot = async (name, path, waitMs = 900) => {
    await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(waitMs);
    await page.screenshot({ path: `${dir}/${name}.png` });
    console.log("saved", `${dir}/${name}.png`);
  };

  await shoot("studio-home", "/studio");
  await shoot("studio-settings", "/studio/settings");

  const res = await fetch(`${base}/api/sessions?summary=1`);
  const list = res.ok ? await res.json() : { sessions: [] };
  const row = (list.sessions ?? [])[0];
  if (row) {
    await shoot("studio-session", `/studio/session/${encodeURIComponent(row.id)}`, 2500);

    // The same screens in a dark palette.
    await page.evaluate(() => {
      localStorage.setItem("pi-theme", "slate");
      document.documentElement.dataset.theme = "slate";
      document.documentElement.classList.add("dark");
    });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/studio-session-dark.png` });
    console.log("saved", `${dir}/studio-session-dark.png`);

    await page.goto(`${base}/studio`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${dir}/studio-home-dark.png` });
    console.log("saved", `${dir}/studio-home-dark.png`);
    await page.evaluate(() => localStorage.setItem("pi-theme", "lucas"));
  }

  if (errors.length) console.log("errors:", errors.slice(0, 6));
} finally {
  await browser.close();
}
