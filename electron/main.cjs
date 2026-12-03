// LUCAS desktop shell: the Next server is the app, this is the window around it.
// It starts the server on a free port, waits until it answers, then loads it.
// Closing the window stops the server, so no orphan process keeps the port.

const { app, BrowserWindow, ipcMain, shell, Menu } = require("electron");
const { spawn } = require("node:child_process");
const { cpSync, existsSync, rmSync } = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

// The user-facing name decides `app.getPath("userData")`, and that path holds the
// agent directory (sessions, prompts, credentials). Without this it is read from
// package.json, which is this fork's package name — data would land in
// `%APPDATA%\@agegr\pi-web` and a rename later would look like a wipe.
app.setName("LUCAS");

// In a packaged build the app lives in resources/app (asar is off, see
// electron-builder.yml); in the repo it is the folder above this one.
const ROOT = app.isPackaged ? path.join(process.resourcesPath, "app") : path.join(__dirname, "..");
const IS_DEV = process.argv.includes("--dev") || process.env.LUCAS_DEV === "1";
const configuredPort = Number(process.env.LUCAS_PORT);
const FIRST_PORT = Number.isInteger(configuredPort) && configuredPort > 1024 ? configuredPort : 30141;
const START_TIMEOUT_MS = IS_DEV ? 240_000 : 120_000;

/**
 * The packaged app keeps its data in the user's own folder, never inside the install:
 * an upgrade replaces `resources/app`, so sessions, prompts and credentials written
 * there would be deleted by the very next install. A repo run (`--dev`) keeps using
 * `runtime/agent` next to the sources, so it shares data with `npm run dev`.
 */
function dataDir() {
  return app.isPackaged && !IS_DEV ? app.getPath("userData") : null;
}

/**
 * Move a previous build's `runtime/agent` out of the install folder, once. Earlier
 * versions wrote sessions there; losing them on upgrade is the bug this prevents.
 */
function migrateOldData(userDataDir) {
  if (!userDataDir) return;
  const legacy = path.join(ROOT, "runtime", "agent");
  const target = path.join(userDataDir, "agent");
  if (!existsSync(legacy) || path.resolve(legacy) === path.resolve(target)) return;
  // Only when the new location has nothing yet: an existing folder is the user's.
  if (existsSync(target)) return;
  try {
    cpSync(legacy, target, { recursive: true });
    // A copy, then delete: a rename fails across volumes, and the install folder
    // must not keep a second, silently resurrectable copy of the user's data.
    rmSync(legacy, { recursive: true, force: true });
    console.info(`[lucas] moved agent data from ${legacy} to ${target}`);
  } catch (error) {
    // A half-copied folder would look complete to the check above and hide the
    // intact original forever, so a failure leaves nothing behind.
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      /* the next launch tries again */
    }
    console.error(`[lucas] cannot copy ${legacy}: ${error.message}`);
  }
}
function freePort(start) {
  return new Promise((resolve, reject) => {
    const attempt = (port) => {
      const server = net.createServer();
      server.once("error", () => (port < start + 40 ? attempt(port + 1) : reject(new Error(`no free port from ${start}`))));
      server.once("listening", () => server.close(() => resolve(port)));
      server.listen(port, "127.0.0.1");
    };
    attempt(start);
  });
}

/** Resolve once the app answers, reject on a stalled connection or the deadline. */
function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`server did not answer within ${timeoutMs / 1000}s`)), timeoutMs);
    const poll = () => {
      if (settled) return;
      const request = http.get(url, (response) => {
        response.resume();
        clearTimeout(timer);
        finish();
      });
      // Without this a server that accepts the connection and then stalls (the
      // first `next dev` compile does exactly that) hangs the shell forever.
      request.setTimeout(10_000, () => request.destroy(new Error("no answer")));
      request.on("error", () => {
        if (settled) return;
        if (Date.now() > deadline) {
          clearTimeout(timer);
          finish(new Error(`server did not answer: ${url}`));
        } else {
          setTimeout(poll, 300);
        }
      });
    };
    poll();
  });
}

/** Run `next` as a child; reports a startup failure instead of polling for it. */
function startServer(port) {
  // Electron's own binary behaves as Node when this is set, so the packaged app
  // needs no separate Node install.
  const data = dataDir();
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT: String(port), NODE_ENV: IS_DEV ? "development" : "production", LUCAS_APP_ROOT: ROOT };
  if (data) env.LUCAS_DATA_DIR = data;
  if (!IS_DEV && !existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    return { failure: "no production build in " + ROOT + "; run `npm run build` first (or `npm run desktop:dev`)" };
  }
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const args = [nextBin, IS_DEV ? "dev" : "start", "-H", "127.0.0.1", "-p", String(port)];
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => process.stdout.write(`[next] ${chunk}`));
  child.stderr.on("data", (chunk) => process.stderr.write(`[next] ${chunk}`));
  // Without this a spawn that never starts (EPERM, a missing binary) throws out of
  // the main process and no 'exit' ever follows.
  child.on("error", (error) => {
    console.error(`[lucas] cannot start the app server: ${error.message}`);
    app.quit();
  });
  return child;
}

let server = null;
let window = null;
let quitting = false;

/**
 * The window controls for a page that does not draw its own. It uses the same
 * `lucasWindow` bridge the preload exposes, so nothing new crosses the boundary.
 */
const FALLBACK_BAR_JS = `
(function () {
  var existing = document.querySelector('.lucas-fallback-bar');
  // Studio draws its own bar, and this runs again on in-page navigation.
  var wanted = location.pathname.indexOf('/studio') !== 0;
  if (!wanted) {
    if (existing) existing.remove();
    document.documentElement.style.paddingTop = '';
    return;
  }
  if (!window.lucasWindow || existing) return;
  var bar = document.createElement('div');
  bar.className = 'lucas-fallback-bar';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;height:34px;z-index:2147483647;display:flex;align-items:center;justify-content:flex-end;gap:2px;padding:0 6px;-webkit-app-region:drag;background:rgba(127,127,127,0.06);';
  var mk = function (label, action, color) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = label;
    b.style.cssText = 'width:34px;height:26px;border:0;border-radius:6px;background:transparent;color:' + color + ';font:14px/1 system-ui;cursor:pointer;-webkit-app-region:no-drag;';
    b.onmouseenter = function () { b.style.background = 'rgba(127,127,127,0.18)'; };
    b.onmouseleave = function () { b.style.background = 'transparent'; };
    b.onclick = function () { window.lucasWindow[action](); };
    return b;
  };
  var color = getComputedStyle(document.body).color || '#333';
  bar.appendChild(mk('\u2013', 'minimize', color));
  bar.appendChild(mk('\u25a1', 'toggleMaximize', color));
  bar.appendChild(mk('\u00d7', 'close', color));
  document.body.appendChild(bar);
  // Reserve the strip instead of covering the page with it.
  document.documentElement.style.paddingTop = '34px';
  document.documentElement.style.boxSizing = 'border-box';
})();
`;

function fail(message) {
  console.error(`[lucas] ${message}`);
  if (server && typeof server.kill === "function" && !server.killed) server.kill();
  app.quit();
}

async function main() {
  // A frameless window whose preload did not ship has no drag region and no buttons:
  // say so instead of opening a window only Alt+F4 can close.
  const preloadPath = path.join(__dirname, "preload.cjs");
  if (!existsSync(preloadPath)) {
    fail(`the window controls' preload is missing from this build: ${preloadPath}`);
    return;
  }
  const port = await freePort(FIRST_PORT);
  const url = `http://127.0.0.1:${port}`;
  migrateOldData(dataDir());
  const started = startServer(port);
  if (started.failure) {
    fail(started.failure);
    return;
  }
  server = started;
  // The server dying later leaves the window on a dead page; say so instead.
  server.on("exit", (code) => {
    // Quitting kills the child on purpose; that is not a crash.
    if (quitting) return;
    console.error(`[lucas] the app server exited with ${code}`);
  });

  // A child that dies immediately (no `.next` build, a port already taken by
  // another dev server) must say so now, not after the timeout.
  const exited = new Promise((_resolve, reject) => {
    server.once("exit", (code) => reject(new Error(`the app server exited with ${code}`)));
  });

  try {
    await Promise.race([waitForServer(url, START_TIMEOUT_MS), exited]);
  } catch (error) {
    fail(error.message);
    return;
  }

  const origin = new URL(url).origin;
  const createWindow = () => {
    window = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 900,
      minHeight: 600,
      backgroundColor: "#fcfcfd",
      title: "LUCAS",
      // The page draws the whole window, title bar included: no system chrome, and the
      // menu is set to null below. The page's own bar provides the drag region.
      frame: false,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });
    window.loadURL(`${url}/studio`);
    // `frame: false` means the page must draw the window controls. Studio does; any
    // other page that can appear here (the browser-password login screen, an error
    // page) does not, and a frameless window with no buttons is closable only with
    // Alt+F4. The script is idempotent and runs again on in-page navigation, so
    // moving between the two kinds of page adds or removes the strip.
    const syncWindowControls = () => {
      if (!window || window.isDestroyed()) return;
      void window.webContents.executeJavaScript(FALLBACK_BAR_JS, true).catch(() => {
        /* a page that cannot run script gets no bar; nothing else to do here */
      });
    };
    window.webContents.on("did-finish-load", syncWindowControls);
    window.webContents.on("did-navigate-in-page", syncWindowControls);
    // Compared by origin, not by prefix: `http://127.0.0.1:30141@evil.com` starts
    // with the same characters and is a different site.
    window.webContents.setWindowOpenHandler(({ url: target }) => {
      try {
        if (new URL(target).origin === origin) return { action: "allow" };
      } catch {
        /* not a URL: treat as external */
      }
      void shell.openExternal(target);
      return { action: "deny" };
    });
    window.on("closed", () => {
      window = null;
    });
    // The page's buttons say what they want to happen; the window owns the state.
    const sendMaximized = () => {
      if (window && !window.isDestroyed()) window.webContents.send("lucas:maximized", window.isMaximized());
    };
    window.on("maximize", sendMaximized);
    window.on("unmaximize", sendMaximized);
  };

  Menu.setApplicationMenu(null);
  createWindow();
}

// One channel for the title bar's three buttons: the page never names a window handle.
ipcMain.on("lucas:window", (event, action) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  if (!target) return;
  if (action === "minimize") target.minimize();
  else if (action === "close") target.close();
  else if (action === "toggle-maximize") {
    if (target.isMaximized()) target.unmaximize();
    else target.maximize();
  }
});

ipcMain.on("lucas:window-state", (event) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  if (target) event.sender.send("lucas:maximized", target.isMaximized());
});

app.on("second-instance", () => {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(main).catch((error) => fail(error instanceof Error ? error.message : String(error)));

app.on("window-all-closed", () => app.quit());

app.on("before-quit", () => {
  quitting = true;
  if (!server || server.killed) return;
  server.kill();
  server = null;
});
