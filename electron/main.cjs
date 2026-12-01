// LUCAS desktop shell: the Next server is the app, this is the window around it.
// It starts the server on a free port, waits until it answers, then loads it.
// Closing the window stops the server, so no orphan process keeps the port.

const { app, BrowserWindow, shell, Menu } = require("electron");
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

// In a packaged build the app lives in resources/app (asar is off, see
// electron-builder.yml); in the repo it is the folder above this one.
const ROOT = app.isPackaged ? path.join(process.resourcesPath, "app") : path.join(__dirname, "..");
const IS_DEV = process.argv.includes("--dev") || process.env.LUCAS_DEV === "1";
const configuredPort = Number(process.env.LUCAS_PORT);
const FIRST_PORT = Number.isInteger(configuredPort) && configuredPort > 1024 ? configuredPort : 30141;
const START_TIMEOUT_MS = IS_DEV ? 240_000 : 120_000;

/** A port nobody is listening on, searched upward from `start`. */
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
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT: String(port), NODE_ENV: IS_DEV ? "development" : "production", LUCAS_APP_ROOT: ROOT };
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

function fail(message) {
  console.error(`[lucas] ${message}`);
  if (server && typeof server.kill === "function" && !server.killed) server.kill();
  app.quit();
}

async function main() {
  const port = await freePort(FIRST_PORT);
  const url = `http://127.0.0.1:${port}`;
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
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    window.loadURL(`${url}/studio`);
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
  };

  Menu.setApplicationMenu(null);
  createWindow();
}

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
