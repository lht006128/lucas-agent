import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A LUCAS build keeps everything it needs inside its own folder: settings, the
// `review` / `audit` profiles, and the sessions it produces. pi reads all of that
// from one directory (`getAgentDir()`), so pointing `PI_CODING_AGENT_DIR` at
// `<app>/runtime/agent` is the whole mechanism — no install step, no copies into
// `~/.pi/agent`, and uninstalling is deleting the folder.
//
// An explicit `PI_CODING_AGENT_DIR` or `LUCAS_AGENT_DIR` always wins. Docker
// mounts one, the e2e suites point one at a fixture, and a user who set one has
// said where their data goes; this file only fills the gap when nobody did.
//
// The default files are seeded on first start and never overwritten afterwards:
// after that the folder is the user's, and an upgrade that silently replaced
// their rules or profiles would be a bug.

/**
 * The app directory. `import.meta.url` resolves into `.next/server/...` once
 * webpack has bundled this module, so the working directory — the project root
 * for both `next start` and the Electron shell — is the reliable answer, with
 * this file's own location only as a fallback.
 */
const APP_ROOT = process.env.LUCAS_APP_ROOT?.trim()
  ? resolve(process.env.LUCAS_APP_ROOT.trim())
  : process.cwd();

/** A second candidate for APP_ROOT, for a launcher that runs from elsewhere. */
const MODULE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Template directory, found next to the app root or, failing that, next to this file. */
function seedDir(): string {
  for (const root of [APP_ROOT, MODULE_ROOT]) {
    const candidate = join(root, "lucas-setup");
    if (existsSync(candidate)) return candidate;
  }
  return join(APP_ROOT, "lucas-setup");
}

/** `~/x`, `file:///x` and (on Windows) Git-Bash `/c/x` mean what they mean to pi. */
export function normalizeAgentDir(value: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = value.trim();
  if (trimmed === "") return trimmed;
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      // A file URL that does not fit this platform (a POSIX one on Windows, say)
      // is left as written rather than crashing the boot.
      return trimmed;
    }
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return join(homedir(), trimmed.slice(2));
  // Only on Windows, and only for a drive-shaped path: `/x` is a legitimate
  // directory name on Linux and must not become `X:/`. The three prefixes are the
  // ones pi itself accepts (Git-Bash, WSL, Cygwin).
  if (platform === "win32") {
    const drive = /^(?:\/([a-zA-Z])|\/mnt\/([a-zA-Z])|\/cygdrive\/([a-zA-Z]))\/(.+)$/.exec(trimmed);
    if (drive) return `${(drive[1] ?? drive[2] ?? drive[3]).toUpperCase()}:/${drive[4]}`;
  }
  return trimmed;
}

/** Where this build keeps its agent data, unless the environment says otherwise. */
export function defaultRuntimeAgentDir(): string {
  return join(APP_ROOT, "runtime", "agent");
}

export function runtimeAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.PI_CODING_AGENT_DIR?.trim();
  if (explicit) return normalizeAgentDir(explicit);
  const lucas = env.LUCAS_AGENT_DIR?.trim();
  if (lucas) return normalizeAgentDir(lucas);
  return defaultRuntimeAgentDir();
}

/** Files pi reads on start that this build ships defaults for. */
const SEEDED_FILES = ["APPEND_SYSTEM.md", join("agents", "review.md"), join("agents", "audit.md")];

/**
 * `settings.json` is written rather than copied: `defaultTools` needs the platform
 * rules (Windows has no usable `bash` — it needs WSL) and pi treats a plain name
 * as a replacement for its whole default set, so the entries are `+name` deltas.
 */
export function seedSettings(platform: NodeJS.Platform = process.platform): { defaultTools: string[] } {
  const tools = platform === "win32"
    ? ["-bash", "+powershell", "+grep", "+find", "+ls"]
    : ["+powershell", "+grep", "+find", "+ls"];
  return { defaultTools: tools };
}

function seed(agentDir: string, platform: NodeJS.Platform = process.platform): string[] {
  const written: string[] = [];
  const seedDirPath = seedDir();
  for (const relative of SEEDED_FILES) {
    const source = join(seedDirPath, relative);
    const target = join(agentDir, relative);
    if (existsSync(target)) continue;
    if (!existsSync(source)) {
      // A missing template is a broken build, not a quiet default: say so, or the
      // app runs with no review/audit profile and nothing explains why.
      console.warn(`[lucas] seed file missing from the build: ${relative}`);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(source));
    written.push(relative);
  }
  const settings = join(agentDir, "settings.json");
  if (!existsSync(settings)) {
    writeFileSync(settings, `${JSON.stringify(seedSettings(platform), null, 2)}\n`);
    written.push("settings.json");
  } else {
    // An existing file is merged only where it would otherwise break: see
    // scripts/setup-lucas.mjs for the same rule outside the app.
    try {
      const current = JSON.parse(readFileSync(settings, "utf8").replace(/^\uFEFF/, "")) as { defaultTools?: unknown };
      if (current.defaultTools === undefined) {
        current.defaultTools = seedSettings(platform).defaultTools;
        writeFileSync(settings, `${JSON.stringify(current, null, 2)}\n`);
        written.push("settings.json (defaultTools)");
      }
    } catch {
      /* not ours to repair: pi reports a broken settings.json itself */
    }
  }
  return written;
}

/** Seed one directory, whether or not the app owns it. Exported for tests. */
export function seedRuntimeAgentDir(agentDir: string, platform: NodeJS.Platform = process.platform): string[] {
  mkdirSync(agentDir, { recursive: true });
  return seed(agentDir, platform);
}

/**
 * Point pi at this app's own agent directory, creating and seeding it on first
 * run. An explicitly configured directory is left alone and not seeded: it
 * belongs to whoever configured it.
 *
 * Must run before anything imports the pi SDK: `getAgentDir()` reads the
 * environment when it is called, and every path in the app goes through it.
 */
export function ensureRuntimeAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  let agentDir: string;
  try {
    agentDir = runtimeAgentDir(env);
  } catch (error) {
    // A malformed value (a broken `file://` URL, say) must not abort boot.
    agentDir = defaultRuntimeAgentDir();
    console.error(`[lucas] unusable agent dir setting, falling back to ${agentDir}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const ownsDirectory = !env.PI_CODING_AGENT_DIR?.trim() && !env.LUCAS_AGENT_DIR?.trim();
  let seeded: string[] = [];
  try {
    mkdirSync(agentDir, { recursive: true });
    if (ownsDirectory) seeded = seed(agentDir);
  } catch (error) {
    // A read-only or permission-denied location must not abort server boot: pi
    // then reads whatever the directory already holds, and the log says why the
    // defaults are not there.
    console.error(`[lucas] cannot prepare agent dir ${agentDir}: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.env.PI_CODING_AGENT_DIR = agentDir;

  // A pi user switching to this build has sessions and credentials in
  // ~/.pi/agent. Pointing them somewhere else is the point of a self-contained
  // app, but it must not look like their history vanished.
  const legacy = join(homedir(), ".pi", "agent");
  if (ownsDirectory && seeded.length > 0 && existsSync(join(legacy, "auth.json"))) {
    console.warn(`[lucas] using ${agentDir}; the previous pi data in ${legacy} is not read by this build`);
  }
  if (seeded.length > 0) {
    console.info(`[lucas] agent dir: ${agentDir} (seeded ${seeded.join(", ")})`);
  }
  return agentDir;
}
