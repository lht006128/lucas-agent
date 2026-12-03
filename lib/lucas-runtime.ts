import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A LUCAS build keeps its own data in one directory: settings, the `review` /
// `audit` profiles, and the sessions it produces. pi reads all of that from one
// directory (`getAgentDir()`), so pointing `PI_CODING_AGENT_DIR` at it is the whole
// mechanism — no install step, no copies into `~/.pi/agent`.
//
// Which directory depends on how the build runs. A source checkout uses
// `<app>/runtime/agent`; the installed desktop client uses `<userData>/agent`
// (`%APPDATA%\LUCAS\agent` on Windows), because an install replaces `resources/app`
// wholesale and data written there would not survive an upgrade.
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
function seedDir(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.LUCAS_APP_ROOT?.trim() ? resolve(env.LUCAS_APP_ROOT.trim()) : APP_ROOT;
  for (const candidate of [root, MODULE_ROOT]) {
    const dir = join(candidate, "lucas-setup");
    if (existsSync(dir)) return dir;
  }
  return join(root, "lucas-setup");
}

/** `~/x`, `file:///x` and (on Windows) Git-Bash `/c/x` mean what they mean to pi. */
export { defaultRuntimeAgentDir, normalizeAgentDir, ownsAgentDir, runtimeAgentDir } from "./agent-dir.mjs";
import { defaultRuntimeAgentDir, normalizeAgentDir, ownsAgentDir, runtimeAgentDir } from "./agent-dir.mjs";

/** Files pi reads on start that this build ships defaults for. */
const SEEDED_FILES = ["APPEND_SYSTEM.md", join("agents", "review.md"), join("agents", "audit.md")];

/**
 * `agents/settings.json` is what makes the shipped profiles reachable: without it
 * `builtInEnabled` reads false and pi never offers the `Agent` tool, so a directory
 * with `review.md` and `audit.md` in it still cannot use them — the review loop the
 * profiles exist for would be dead on arrival.
 *
 * It is written whenever it is missing, so an upgraded directory gets it too. Turning
 * the feature off is `builtInEnabled: false` in that file (Settings › 子 Agent writes
 * exactly that); a deleted file is treated as "never set up", because an install that
 * silently lost the review loop is the worse outcome.
 */
const SEEDED_SUBAGENT_SETTINGS = { version: 1, builtInEnabled: true, maxConcurrent: 10 } as const;

/**
 * Credentials and the model catalogue are the two things a fresh directory cannot
 * invent: without them every prompt fails with 401 and the model picker is empty.
 * They are copied from a previous pi install when one exists, never overwritten.
 *
 * `models.json` is the one that matters most: pi reads a provider's api key from
 * there, and `auth.json` only covers the providers that use the auth file.
 */
const SEEDED_FROM_HOME = ["auth.json", "models-store.json", "models.json"];

function sameDir(a: string, b: string): boolean {
  // `resolve` settles the forms a user actually writes — `runtime/agent` (relative to
  // the app root), `./runtime/agent/`, `C:/x` vs `c:\x` — because comparing the raw
  // strings would miss every one of them and silently skip seeding.
  try {
    const left = resolve(a);
    const right = resolve(b);
    return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  } catch {
    return a === b;
  }
}

function seedCredentials(agentDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  // `LUCAS_LEGACY_AGENT_DIR` exists for a pi install kept somewhere else, and for the
  // tests, which must not read the developer's real credentials.
  const legacy = env.LUCAS_LEGACY_AGENT_DIR?.trim()
    ? normalizeAgentDir(env.LUCAS_LEGACY_AGENT_DIR)
    : join(homedir(), ".pi", "agent");
  if (sameDir(legacy, agentDir)) return [];
  const written: string[] = [];
  for (const name of SEEDED_FROM_HOME) {
    const source = join(legacy, name);
    const target = join(agentDir, name);
    if (!existsSync(source)) continue;
    // Only a file that is not there yet is copied. A file that exists — even one the
    // operator emptied — is theirs, and overwriting it would resurrect credentials
    // they removed on purpose.
    if (existsSync(target)) continue;
    writeFileSync(target, readFileSync(source), { mode: 0o600 });
    try {
      chmodSync(target, 0o600);
    } catch {
      /* the mode is best effort on a filesystem that has none */
    }
    written.push(name);
  }
  return written;
}

/**
 * `settings.json` is written rather than copied: `defaultTools` needs the platform
 * rules (Windows has no usable `bash` — it needs WSL) and pi treats a plain name
 * as a replacement for its whole default set, so the entries are `+name` deltas.
 *
 * The default model travels with it. A directory without one falls back to whatever
 * the catalogue offers first, which is usually a provider nobody has a key for —
 * every prompt then fails with 401.
 */
export function seedSettings(
  platform: NodeJS.Platform = process.platform,
  legacy: { defaultProvider?: string; defaultModel?: string; defaultThinkingLevel?: string } = {},
): { defaultTools: string[]; defaultProvider?: string; defaultModel?: string; defaultThinkingLevel?: string } {
  const tools = platform === "win32"
    ? ["-bash", "+powershell", "+grep", "+find", "+ls"]
    : ["+grep", "+find", "+ls"];
  return {
    defaultTools: tools,
    ...(legacy.defaultProvider ? { defaultProvider: legacy.defaultProvider } : {}),
    ...(legacy.defaultModel ? { defaultModel: legacy.defaultModel } : {}),
    ...(legacy.defaultThinkingLevel ? { defaultThinkingLevel: legacy.defaultThinkingLevel } : {}),
  };
}

/** The model choice of a previous pi install, so a seeded directory starts usable. */
function legacyModelChoice(
  agentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): { defaultProvider?: string; defaultModel?: string; defaultThinkingLevel?: string } {
  // The same "previous install" `seedCredentials` reads: a credential copied from an
  // override directory must not be paired with a model chosen in the default one.
  const legacy = env.LUCAS_LEGACY_AGENT_DIR?.trim()
    ? normalizeAgentDir(env.LUCAS_LEGACY_AGENT_DIR)
    : join(homedir(), ".pi", "agent");
  if (sameDir(legacy, agentDir)) return {};
  const path = join(legacy, "settings.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
    return {
      defaultProvider: typeof parsed.defaultProvider === "string" ? parsed.defaultProvider : undefined,
      defaultModel: typeof parsed.defaultModel === "string" ? parsed.defaultModel : undefined,
      defaultThinkingLevel: typeof parsed.defaultThinkingLevel === "string" ? parsed.defaultThinkingLevel : undefined,
    };
  } catch {
    return {};
  }
}

function seed(agentDir: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const written: string[] = [];
  const seedDirPath = seedDir(env);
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
  const subagentSettings = join(agentDir, "agents", "settings.json");
  if (!existsSync(subagentSettings)) {
    mkdirSync(dirname(subagentSettings), { recursive: true });
    // Private, like every other writer of this file: it decides which subagents may run.
    writeFileSync(subagentSettings, `${JSON.stringify(SEEDED_SUBAGENT_SETTINGS, null, 2)}\n`, { mode: 0o600 });
    written.push(join("agents", "settings.json"));
  }
  const settings = join(agentDir, "settings.json");
  if (!existsSync(settings)) {
    writeFileSync(settings, `${JSON.stringify(seedSettings(platform, legacyModelChoice(agentDir, env)), null, 2)}\n`);
    written.push("settings.json");
  } else {
    // An existing file is merged only where it would otherwise break: see
    // scripts/setup-lucas.mjs for the same rule outside the app.
    try {
      const parsed: unknown = JSON.parse(readFileSync(settings, "utf8").replace(/^\uFEFF/, ""));
      // Only a plain object can carry `defaultTools`; an array or a primitive is
      // someone else's file, and writing into it would drop the key silently.
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const current = parsed as { defaultTools?: unknown };
        if (current.defaultTools === undefined) {
          current.defaultTools = seedSettings(platform).defaultTools;
          writeFileSync(settings, `${JSON.stringify(current, null, 2)}\n`);
          written.push("settings.json (defaultTools)");
        }
      } else {
        // Not a JSON object, so there is nowhere to put `defaultTools` and the file
        // is not ours to rewrite. Say it: otherwise the tool deltas never apply and
        // nothing explains why.
        console.warn("[lucas] settings.json is not a JSON object; defaultTools not applied");
      }
    } catch {
      /* not ours to repair: pi reports a broken settings.json itself */
    }
  }
  return written;
}

/** Seed one directory, whether or not the app owns it. Exported for tests. */
export function seedRuntimeAgentDir(
  agentDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  mkdirSync(agentDir, { recursive: true });
  return seed(agentDir, platform, env);
}

/**
 * Point pi at this app's own agent directory, creating and seeding it on first
 * run. A configured directory is used as given and is not seeded, except when it is
 * this build's own directory — that one always gets the defaults, whichever way it
 * was reached.
 *
 * Must run before anything imports the pi SDK: `getAgentDir()` reads the
 * environment when it is called, and every path in the app goes through it.
 */
export function ensureRuntimeAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const appDir = defaultRuntimeAgentDir(env);
  const ownsDirectory = ownsAgentDir(env);
  let seeded: string[] = [];

  // Seed the app's own directory whether or not a caller configured something: a
  // configured path that turns out unusable falls back here, and that fallback is
  // still this build's directory, so it needs the profiles and rules too.
  const shouldSeed = (dir: string) => ownsDirectory || sameDir(dir, appDir);

  /** Create the directory (and seed it when it is ours); false when that fails. */
  const prepare = (dir: string): boolean => {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return false;
    }
    if (shouldSeed(dir)) {
      // The two steps are independent: credentials that cannot be copied must not
      // discard the files that were.
      try {
        seeded = seed(dir, process.platform, env);
      } catch (error) {
        console.error(`[lucas] cannot seed ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        seeded = [...seeded, ...seedCredentials(dir, env)];
      } catch (error) {
        console.error(`[lucas] cannot copy credentials into ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return true;
  };

  const configured = runtimeAgentDir(env);
  // `normalizeAgentDir` returns a `file://` value unchanged when it cannot convert
  // it (`file:///tmp/x` on Windows). pi's own normalizePath has no such guard and
  // throws on every call, so that path never leaves this function either.
  const convertible = !/^[a-z][a-z0-9+.-]*:\/\//i.test(configured);
  let agentDir = configured;
  const reason = convertible ? "" : `cannot convert ${configured} on this platform`;

  if (!convertible || !prepare(agentDir)) {
    if (appDir !== agentDir && prepare(appDir)) {
      console.error(`[lucas] using ${appDir} instead of ${configured}: ${reason || "not writable"}`);
      agentDir = appDir;
    } else {
      // Nothing usable anywhere. Do not hand pi a path it cannot read: drop the
      // variable so pi resolves its own default.
      console.error(`[lucas] no usable agent dir (${reason || configured}); letting pi choose its own`);
      delete env.PI_CODING_AGENT_DIR;
      if (env !== process.env) delete process.env.PI_CODING_AGENT_DIR;
      return "";
    }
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
