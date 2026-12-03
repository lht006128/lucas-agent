// Where pi keeps its agent data, resolved once and shared.
//
// Two callers need this exact rule: the app (lib/lucas-runtime.ts, TypeScript)
// and the setup script (scripts/setup-lucas.mjs, plain Node). A second copy in
// the script would drift, and drifting means `npm run setup:lucas` installs into
// one directory while the app reads another — the configs then silently do
// nothing. So the rule lives here, in plain JS both can import.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where this build keeps its own agent data.
 *
 * `LUCAS_DATA_DIR` is the desktop shell's: a packaged app must keep its sessions
 * outside the install folder, or every upgrade — and every rebuild of the unpacked
 * folder — deletes them. The shell passes Electron's per-user `userData`.
 *
 * Otherwise `process.cwd()` is the app root for `next start` and for a repo run;
 * `LUCAS_APP_ROOT` pins it when a launcher runs from somewhere else.
 */
export function defaultRuntimeAgentDir(env = process.env) {
  const dataDir = env.LUCAS_DATA_DIR?.trim();
  if (dataDir) return join(resolve(dataDir), "agent");
  const root = env.LUCAS_APP_ROOT?.trim();
  const appRoot = root ? resolve(root) : process.cwd();
  return join(appRoot, "runtime", "agent");
}

/** `~`, `file://` and (on Windows) Git-Bash / WSL / Cygwin drive paths. */
export function normalizeAgentDir(value, platform = process.platform) {
  const trimmed = value.trim();
  if (trimmed === "") return trimmed;
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      // A file URL that does not fit this platform is left as written.
      return trimmed;
    }
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return join(homedir(), trimmed.slice(2));
  if (platform === "win32") {
    const drive = /^(?:\/([a-zA-Z])|\/mnt\/([a-zA-Z])|\/cygdrive\/([a-zA-Z]))\/(.+)$/.exec(trimmed);
    if (drive) return `${(drive[1] ?? drive[2] ?? drive[3]).toUpperCase()}:/${drive[4]}`;
  }
  return trimmed;
}

/** `PI_CODING_AGENT_DIR` beats `LUCAS_AGENT_DIR` beats the built-in directory. */
export function runtimeAgentDir(env = process.env) {
  const explicit = env.PI_CODING_AGENT_DIR?.trim();
  if (explicit) return normalizeAgentDir(explicit);
  const lucas = env.LUCAS_AGENT_DIR?.trim();
  if (lucas) return normalizeAgentDir(lucas);
  return defaultRuntimeAgentDir(env);
}

/** True when nobody configured a directory, so this app owns and seeds it. */
export function ownsAgentDir(env = process.env) {
  return !env.PI_CODING_AGENT_DIR?.trim() && !env.LUCAS_AGENT_DIR?.trim();
}
