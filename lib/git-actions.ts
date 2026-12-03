import { execFile } from "child_process";
import fs from "fs";
import { promisify } from "util";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
  isWindowsAbsolutePath,
} from "@/lib/file-access";
import { projectGitEnvironment } from "@/lib/git-environment";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

export interface GitBranchesResponse {
  isGit: boolean;
  current: string | null;
  branches: string[];
  remotes: string[];
}

export interface GitActionResult {
  ok: boolean;
  output: string;
}

/** How a failure should be answered: the route maps this to a status code. */
export type GitFailureKind = "bad-request" | "denied" | "not-found" | "server";

export class GitActionError extends Error {
  readonly stderr: string;
  readonly stdout: string;
  readonly kind: GitFailureKind;

  constructor(error: unknown, kind: GitFailureKind = "bad-request") {
    const stderr = extractOutput(error, "stderr");
    const stdout = extractOutput(error, "stdout");
    // A spawn failure's own message embeds argv and the absolute cwd; never echo it.
    const fallback = kind === "server" ? "git 执行失败" : gitOutputText(errorMessage(error)) || "git failed";
    const message = stderr || stdout || fallback;
    super(message, error instanceof Error ? { cause: error } : undefined);
    this.name = "GitActionError";
    this.stderr = stderr;
    this.stdout = stdout;
    this.kind = kind;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

function extractOutput(error: unknown, key: "stdout" | "stderr"): string {
  const candidate = error instanceof GitActionError ? error.cause : error;
  if (!(candidate instanceof Error)) return "";
  const output = (candidate as Error & { stdout?: unknown; stderr?: unknown })[key];
  if (typeof output === "string") return gitOutputText(output);
  if (output instanceof Buffer) return gitOutputText(output.toString("utf8"));
  return "";
}

/** Git's own exit: message is what git wrote, not the argv or the cwd. */
export function gitErrorMessage(error: unknown): string {
  if (error instanceof GitActionError) return error.stderr || error.stdout || error.message;
  if (!(error instanceof Error)) return String(error);
  const output = extractOutput(error, "stderr") || extractOutput(error, "stdout");
  if (output !== "") return output;
  // A spawn failure carries no git output, and Node's own message embeds the absolute
  // cwd ("Command failed: git -C /home/me/project …"), which the API would leak.
  const code = (error as NodeJS.ErrnoException).code;
  const signal = (error as { killed?: boolean; signal?: string }).signal;
  if (code === "ENOENT") return "找不到 git 命令";
  // A timeout kills the child: `code` is unset and `signal` carries SIGTERM.
  if (code === "ETIMEDOUT" || signal !== undefined) return "git 执行超时";
  return "git 执行失败";
}

async function git(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync("git", ["-C", cwd, ...args], {
      env: projectGitEnvironment(),
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      // No shell: branch names and commit messages are separate argv entries.
    });
  } catch (error) {
    if (error instanceof GitActionError) throw error;
    // Preserve stderr from git's exit; a spawn failure has none, and its Node message
    // embeds argv + the absolute cwd — that one is a server fault, not a bad request.
    const spawnFailure = extractOutput(error, "stderr") === "" && extractOutput(error, "stdout") === "";
    throw new GitActionError(error, spawnFailure ? "server" : "bad-request");
  }
}

function gitOutputText(value: string): string {
  return value.trim();
}

async function gitOrNull(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).stdout;
  } catch {
    return null;
  }
}

/** Same gate as /api/git/status and /api/worktrees: allowed, existing directory. */
export async function requireGitCwd(cwd: unknown): Promise<string> {
  if (typeof cwd !== "string" || cwd === "" || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
    throw new GitActionError(new Error("cwd must be an absolute path"));
  }

  const allowedRoots = await getAllowedFileRoots();
  if (!isFilePathAllowed(cwd, allowedRoots)) {
    throw new GitActionError(new Error("Access denied"), "denied");
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(cwd);
  } catch {
    throw new GitActionError(new Error("Directory not found"), "not-found");
  }
  if (!stat.isDirectory()) {
    throw new GitActionError(new Error("Not a directory"));
  }
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    throw new GitActionError(new Error("Access denied"), "denied");
  }
  return cwd;
}

/**
 * A remote-tracking ref may be reported as `origin/HEAD -> origin/main`;
 * both the alias and the arrow are removed from the selector's list.
 */
function parseRemoteBranches(output: string): string[] {
  const branches: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    let name = gitOutputText(line);
    if (name === "") continue;
    const arrow = /^(.*?)\s+->\s+(.*)$/.exec(name);
    if (arrow) name = gitOutputText(arrow[2]);
    // `origin/HEAD` is a symbolic alias, not a branch the user can check out.
    if (name === "" || /(^|\/)HEAD$/.test(name)) continue;
    if (!branches.includes(name)) branches.push(name);
  }
  return branches;
}

function parseLocalBranches(output: string): { current: string | null; branches: string[] } {
  const branches: string[] = [];
  let current: string | null = null;
  for (const line of output.split(/\r?\n/)) {
    const raw = line.trim();
    if (raw === "") continue;
    const isCurrent = raw.startsWith("*");
    // `*` marks this worktree's branch, `+` marks one checked out in another worktree.
    const name = raw.replace(/^[+*]+\s*/, "").trim();
    // Detached HEAD is shown as `* (HEAD detached at …)`, not a real branch.
    if (name === "" || name === "(no branch)" || /^\(HEAD detached(?: at| from) .*\)$/.test(name)) continue;
    if (isCurrent) current = name;
    branches.push(name);
  }
  return { current, branches };
}

export async function getGitBranches(cwd: string): Promise<GitBranchesResponse> {
  const insideWorkTree = await gitOrNull(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (insideWorkTree === null || gitOutputText(insideWorkTree) !== "true") {
    return { isGit: false, current: null, branches: [], remotes: [] };
  }

  const [branchOutput, remoteOutput] = await Promise.all([
    gitOrNull(cwd, ["branch"]),
    gitOrNull(cwd, ["branch", "-r"]),
  ]);
  if (branchOutput === null) {
    return { isGit: false, current: null, branches: [], remotes: [] };
  }

  const { current, branches } = parseLocalBranches(branchOutput);
  return {
    isGit: true,
    // Detached HEAD's `git branch` line has no `*` on a branch.
    current: current ?? null,
    branches,
    remotes: remoteOutput === null ? [] : parseRemoteBranches(remoteOutput),
  };
}

async function currentBranch(cwd: string): Promise<string> {
  const output = await gitOutputOrThrow(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = gitOutputText(output);
  if (branch === "" || branch === "HEAD") {
    throw new GitActionError(new Error("detached HEAD: no current branch"));
  }
  return branch;
}

async function gitOutputOrThrow(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).stdout;
}

async function localBranchExists(cwd: string, branch: string): Promise<boolean> {
  try {
    await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

async function checkout(cwd: string, branch: string): Promise<GitActionResult> {
  if (branch === "") throw new GitActionError(new Error("branch is required"));
  if (await localBranchExists(cwd, branch)) {
    const output = await gitOutputOrThrow(cwd, ["checkout", branch]);
    return { ok: true, output: gitOutputText(output) };
  }
  if (branch.startsWith("origin/")) {
    const local = branch.slice("origin/".length);
    if (local === "") throw new GitActionError(new Error("branch is required"));
    // A local branch of that name already existing is the normal case: check it out
    // instead of failing with "already exists".
    if (await localBranchExists(cwd, local)) {
      const output = await gitOutputOrThrow(cwd, ["checkout", local]);
      return { ok: true, output: gitOutputText(output) };
    }
    const output = await gitOutputOrThrow(cwd, ["checkout", "-b", local, branch]);
    return { ok: true, output: gitOutputText(output) };
  }
  // Any other remote-tracking ref (`upstream/feature`, …) gets a local branch too:
  // `git branch -r` offers every remote, so checkout must understand every remote.
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+$/.test(branch)) {
    const local = branch.slice(branch.indexOf("/") + 1);
    if (await gitOrNull(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${branch}`]) !== null) {
      if (await localBranchExists(cwd, local)) {
        const output = await gitOutputOrThrow(cwd, ["checkout", local]);
        return { ok: true, output: gitOutputText(output) };
      }
      const output = await gitOutputOrThrow(cwd, ["checkout", "-b", local, branch]);
      return { ok: true, output: gitOutputText(output) };
    }
  }
  throw new GitActionError(new Error(`本地不存在分支：${branch}`));
}

async function commit(cwd: string, message: string): Promise<GitActionResult> {
  if (message.trim() === "") throw new GitActionError(new Error("message is required"));
  await git(cwd, ["add", "-A"]);
  // No staged changes makes git commit exit non-zero; git's own output is
  // returned as the error (usually stdout, so both streams are preserved).
  const output = await gitOutputOrThrow(cwd, ["commit", "-m", message]);
  return { ok: true, output: gitOutputText(output) };
}

async function push(cwd: string): Promise<GitActionResult> {
  try {
    const output = await gitOutputOrThrow(cwd, ["push"]);
    return { ok: true, output: gitOutputText(output) };
  } catch (error) {
    // `git push` reports a missing upstream on stderr. Retry only for that case;
    // transport/auth failures and other errors must stay visible.
    if (error instanceof GitActionError) {
      const detail = error.stderr || error.stdout || error.message;
      // Only a genuinely missing upstream may retry: git also writes "The upstream
      // branch … does not match" for a misconfigured remote, and retrying that would
      // push the local branch to a different remote ref.
      if (/does not match/i.test(detail) || !/(has no upstream branch|no upstream configured|set-upstream)/i.test(detail)) {
        throw error;
      }
    } else if (!(error instanceof Error && /(has no upstream branch|no upstream configured)/i.test(errorMessage(error)))) {
      throw error;
    }
    const branch = await currentBranch(cwd);
    // Push to the repo's own default remote, not a hardcoded "origin".
    const remote = (await gitOrNull(cwd, ["config", "--get", "branch." + branch + ".remote"]))?.trim() || (await gitOrNull(cwd, ["remote"]))?.split(/\r?\n/)[0]?.trim() || "origin";
    const output = await gitOutputOrThrow(cwd, ["push", "-u", remote, branch]);
    return { ok: true, output: gitOutputText(output) };
  }
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  /** ISO 8601, as git writes it with %aI. */
  date: string;
  /** Branch and tag names pointing here (`%D`), as a list. */
  refs: string[];
  parents: string[];
}

export interface GitCommitFile {
  path: string;
  /** Old path for a rename/copy, when git reports one. */
  fromPath?: string;
  /** A/M/D/R/C/T, from `--name-status`. */
  status: string;
  /** This file's hunks out of the commit patch (empty for binary/mode-only). */
  patch: string;
  /** True when git could not show a text diff (binary, or a mode-only change). */
  binary?: boolean;
}

export interface GitCommitDetail {
  commit: GitCommit;
  files: GitCommitFile[];
}

export interface GitLogResponse {
  isGit: boolean;
  current: string | null;
  commits: GitCommit[];
  /** The branch/tag the list starts from (`HEAD`, or a ref the caller asked for). */
  ref: string;
  /** Older commits exist past this page. */
  hasMore: boolean;
}

const LOG_FIELD = "\u001f";
const LOG_RECORD = "\u001e";
/** Non-ASCII paths stay literal instead of git's octal-quoted form. */
const QUOTE_PATH_OFF = ["-c", "core.quotePath=false"];

function parseRefs(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    // `HEAD -> main` names the current branch: keep the branch, drop the arrow.
    .map((part) => part.replace(/^HEAD\s*->\s*/, ""))
    .filter((part) => part !== "" && part !== "HEAD");
}

export function parseCommits(output: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const record of output.split(LOG_RECORD)) {
    const line = record.replace(/^\r?\n/, "");
    if (line.trim() === "") continue;
    const [hash, shortHash, author, date, refs, parents, subject] = line.split(LOG_FIELD);
    if (!hash) continue;
    commits.push({
      hash,
      shortHash: shortHash ?? hash.slice(0, 7),
      subject: subject ?? "",
      author: author ?? "",
      date: date ?? "",
      refs: parseRefs(refs ?? ""),
      parents: (parents ?? "").split(" ").filter(Boolean),
    });
  }
  return commits;
}

function branchOrNull(raw: string | null): string | null {
  const name = raw === null ? "" : gitOutputText(raw);
  // A detached HEAD answers the literal "HEAD": that is no branch at all.
  return name === "" || name === "HEAD" ? null : name;
}

/** The commit list of one ref (default HEAD), newest first; `skip` pages older commits. */
export async function getGitLog(cwd: string, limit = 60, ref = "HEAD", skip = 0): Promise<GitLogResponse> {
  const inside = await gitOrNull(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside === null || gitOutputText(inside) !== "true") {
    return { isGit: false, current: null, commits: [], ref, hasMore: false };
  }
  const current = await gitOrNull(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 60;
  const safeSkip = Number.isFinite(skip) ? Math.max(0, Math.min(100_000, Math.floor(skip))) : 0;
  // A ref from a query string must never reach git as an option: `--output=<file>`
  // writes files. Restrict it to what a revision can look like.
  if (!/^[\p{L}0-9._/@~^:+-]+$/u.test(ref) || ref.startsWith("-") || ref.includes("..")) {
    throw new GitActionError(new Error("ref is not a valid revision"));
  }
  // An unborn HEAD is the only failure that means "no commits yet"; a ref that does
  // not resolve is the caller's mistake and must be reported as one.
  if ((await gitOrNull(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) === null) {
    if (ref !== "HEAD") throw new GitActionError(new Error(`找不到这个引用：${ref}`));
    return { isGit: true, current: branchOrNull(current), commits: [], ref, hasMore: false };
  }
  const format = ["%H", "%h", "%an", "%aI", "%D", "%P", "%s"].join(LOG_FIELD) + LOG_RECORD;
  const args = ["log", `--max-count=${safeLimit + 1}`, `--pretty=format:${format}`];
  if (safeSkip > 0) args.push(`--skip=${safeSkip}`);
  args.push(ref);
  const output = (await git(cwd, args)).stdout;
  const all = parseCommits(output);
  // One extra record is asked for so "there is more" is answered by git, not guessed.
  const hasMore = all.length > safeLimit;
  return {
    isGit: true,
    current: branchOrNull(current),
    commits: hasMore ? all.slice(0, safeLimit) : all,
    ref,
    hasMore,
  };
}

/** Git C-quotes a path containing a space, quote or backslash: `"a/my file"`. */
export function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  // Octal escapes are UTF-8 *bytes* (git writes \344\270\255 for 中), so collect them
  // and decode together instead of turning each byte into a Latin-1 char.
  const bytes: number[] = [];
  const flush = (): string => {
    if (bytes.length === 0) return "";
    const text = Buffer.from(bytes).toString("utf8");
    bytes.length = 0;
    return text;
  };
  let out = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== "\\") {
      out += flush() + char;
      continue;
    }
    const next = body[index + 1];
    if (next === undefined) break;
    if (next === "n") { out += flush() + "\n"; index += 1; continue; }
    if (next === "t") { out += flush() + "\t"; index += 1; continue; }
    if (next === "r") { out += flush() + "\r"; index += 1; continue; }
    if (next === "b") { out += flush() + "\b"; index += 1; continue; }
    if (next === "f") { out += flush() + "\f"; index += 1; continue; }
    if (next === "v") { out += flush() + "\v"; index += 1; continue; }
    if (next >= "0" && next <= "7") {
      const octal = /^[0-7]{1,3}/.exec(body.slice(index + 1))?.[0] ?? "";
      bytes.push(parseInt(octal, 8) & 0xff);
      index += octal.length;
      continue;
    }
    out += flush() + next;
    index += 1;
  }
  return out + flush();
}

/** One commit: the files it touched, each with its own hunks. */
export async function getGitCommit(cwd: string, hash: string): Promise<GitCommitDetail> {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) throw new GitActionError(new Error("hash must be a commit id"));
  // `core.quotePath=false`: non-ASCII paths come back literal, not as \"\\344...\"".
  const meta = await gitOutputOrThrow(cwd, [
    ...QUOTE_PATH_OFF,
    "show",
    "-s",
    `--pretty=format:${["%H", "%h", "%an", "%aI", "%D", "%P", "%s"].join(LOG_FIELD)}`,
    hash,
  ]);
  const [commit] = parseCommits(meta + LOG_RECORD);
  if (!commit) throw new GitActionError(new Error("commit not found"));

  // `-z` keeps a rename's two paths unambiguously separate.
  const names = await gitOutputOrThrow(cwd, [
    ...QUOTE_PATH_OFF,
    "show",
    "--name-status",
    "-z",
    "--format=",
    "--find-renames",
    // A merge shows nothing without this: compare against its first parent.
    "-m",
    "--first-parent",
    hash,
  ]);
  const statuses: { status: string; path: string; fromPath?: string }[] = [];
  const parts = names.split("\u0000");
  for (let index = 0; index < parts.length; index += 1) {
    const status = (parts[index] ?? "").trim();
    if (status === "") continue;
    const kind = status.charAt(0);
    if (kind === "R" || kind === "C") {
      const fromPath = parts[index + 1] ?? "";
      const path = parts[index + 2] ?? "";
      index += 2;
      if (path !== "") statuses.push({ status: kind, path, fromPath });
    } else {
      const path = parts[index + 1] ?? "";
      index += 1;
      if (path !== "") statuses.push({ status: kind, path });
    }
  }

  // The patch, split per file. Content lines always begin with ` `, `+`, `-` or `@@`,
  // so a real header is the only thing that matches `diff --git ` at column 0.
  const raw = await gitOutputOrThrow(cwd, [
    ...QUOTE_PATH_OFF,
    "show",
    "--no-color",
    "--no-ext-diff",
    "--unified=3",
    "--format=",
    "--find-renames",
    "-m",
    "--first-parent",
    hash,
  ]);
  const blocks = raw.split(/^diff --git /m).filter((block) => block.trim() !== "");
  const byPath = new Map<string, string>();
  for (const block of blocks) {
    const patch = `diff --git ${block}`;
    // Match by the file header lines, not the `a/x b/y` line: a path may contain
    // " b/" (ambiguous), and git quotes paths with spaces.
    for (const raw of patch.split(/\r?\n/)) {
      // git appends a tab after the path in `---`/`+++`; quoted paths keep their quotes.
      const line = raw.replace(/\t+$/, "").replace(/\r$/, "");
      // The header block ends where the first hunk starts.
      if (line.startsWith("@@")) break;
      // `--- a/x` / `+++ b/x`, or git's C-quoted `--- "a/x y"` when the path needs it.
      const oldPath = /^--- (?:"a\/(.*)"|a\/(.*))$/.exec(line);
      const newPath = /^\+\+\+ (?:"b\/(.*)"|b\/(.*))$/.exec(line);
      const oldName = oldPath ? unquoteGitPath(oldPath[1] !== undefined ? `"a/${oldPath[1]}"` : `a/${oldPath[2]}`) : "";
      const newName = newPath ? unquoteGitPath(newPath[1] !== undefined ? `"b/${newPath[1]}"` : `b/${newPath[2]}`) : "";
      // A rename-with-edits names both files; either name must find its hunks.
      if (oldName !== "" && !oldName.endsWith("/dev/null")) byPath.set(oldName.replace(/^a\//, ""), patch);
      if (newName !== "" && !newName.endsWith("/dev/null")) byPath.set(newName.replace(/^b\//, ""), patch);
    }
  }

  return {
    commit,
    files: statuses.map((entry) => {
      const patch = byPath.get(entry.path) ?? "";
      // No hunks at all means git had nothing text to show: binary or mode-only.
      const binary = patch.trim() === "" || /^Binary files /m.test(patch);
      return { ...entry, patch, ...(binary ? { binary: true } : {}) };
    }),
  };
}

async function stage(cwd: string, paths: string[]): Promise<GitActionResult> {
  const clean = sanitizePaths(paths);
  await gitOutputOrThrow(cwd, ["add", "--", ...clean]);
  return { ok: true, output: "" };
}

async function unstage(cwd: string, paths: string[]): Promise<GitActionResult> {
  const clean = sanitizePaths(paths);
  // `restore --staged` needs a HEAD; a repository without commits has none.
  const hasHead = (await gitOrNull(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])) !== null;
  if (hasHead) {
    await gitOutputOrThrow(cwd, ["restore", "--staged", "--", ...clean]);
  } else {
    await gitOutputOrThrow(cwd, ["rm", "--cached", "-r", "--quiet", "--", ...clean]);
  }
  return { ok: true, output: "" };
}

/**
 * Paths come from the client; they are repository-relative by contract. Reject the
 * shapes that would escape the working tree or turn into an option.
 */
function sanitizePaths(paths: unknown): string[] {
  if (!Array.isArray(paths) || paths.length === 0) throw new GitActionError(new Error("paths is required"));
  if (paths.length > 500) throw new GitActionError(new Error("too many paths"));
  const clean: string[] = [];
  for (const entry of paths) {
    if (typeof entry !== "string" || entry.trim() === "") throw new GitActionError(new Error("paths must be non-empty strings"));
    const path = entry.trim();
    if (path.startsWith("-") || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) {
      throw new GitActionError(new Error(`not a repository-relative path: ${path}`));
    }
    if (path.split(/[\\/]/).includes("..")) throw new GitActionError(new Error(`path may not leave the repository: ${path}`));
    clean.push(path);
  }
  return clean;
}

/** Detached checkout of a historical commit (`git switch --detach`). */
async function checkoutDetached(cwd: string, hash: string): Promise<GitActionResult> {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) throw new GitActionError(new Error("hash must be a commit id"));
  const output = await gitOutputOrThrow(cwd, ["checkout", "--detach", hash]);
  return { ok: true, output: gitOutputText(output) };
}

async function cherryPick(cwd: string, hash: string): Promise<GitActionResult> {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) throw new GitActionError(new Error("hash must be a commit id"));
  const output = await gitOutputOrThrow(cwd, ["cherry-pick", hash]);
  return { ok: true, output: gitOutputText(output) };
}

async function revertCommit(cwd: string, hash: string): Promise<GitActionResult> {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) throw new GitActionError(new Error("hash must be a commit id"));
  // A revert that conflicts leaves a half-done state the user must resolve; say so.
  const output = await gitOutputOrThrow(cwd, ["revert", "--no-edit", hash]);
  return { ok: true, output: gitOutputText(output) };
}

export async function runGitAction(
  cwd: string,
  action: string,
  extra: Record<string, unknown>,
): Promise<GitActionResult> {
  switch (action) {
    case "checkout": {
      const branch = extra.branch;
      if (typeof branch !== "string") throw new GitActionError(new Error("branch is required"));
      return checkout(cwd, gitOutputText(branch));
    }
    case "commit": {
      const message = extra.message;
      if (typeof message !== "string") throw new GitActionError(new Error("message is required"));
      return commit(cwd, message);
    }
    case "fetch": {
      const output = await gitOutputOrThrow(cwd, ["fetch", "--all", "--prune"]);
      return { ok: true, output: gitOutputText(output) };
    }
    case "pull": {
      const output = await gitOutputOrThrow(cwd, ["pull", "--ff-only"]);
      return { ok: true, output: gitOutputText(output) };
    }
    case "push":
      return push(cwd);
    case "stage":
      return stage(cwd, extra.paths as string[]);
    case "unstage":
      return unstage(cwd, extra.paths as string[]);
    case "checkout-detached": {
      const hash = extra.hash;
      if (typeof hash !== "string") throw new GitActionError(new Error("hash is required"));
      return checkoutDetached(cwd, hash);
    }
    case "cherry-pick": {
      const hash = extra.hash;
      if (typeof hash !== "string") throw new GitActionError(new Error("hash is required"));
      return cherryPick(cwd, hash);
    }
    case "revert": {
      const hash = extra.hash;
      if (typeof hash !== "string") throw new GitActionError(new Error("hash is required"));
      return revertCommit(cwd, hash);
    }
    default:
      throw new GitActionError(new Error(`Unknown action: ${action}`));
  }
}
