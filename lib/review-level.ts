// Per-project verification level. The shipped review/audit loop is deliberately at its
// strongest setting (`max`); an operator can dial it down for a folder without touching
// the shipped profiles or the seeding rule that keeps them alive.
//
// This is pi-web state, not something pi writes into a session's `.jsonl`: the same rule
// as `lib/session-ui-state.ts`, stored in one small JSON in the agent dir and keyed by
// the project's cwd (the same identity worktrees share through `projectIdentityKey`).
//
// The vocabulary lives in `lib/review-level-shared.ts` so the picker can use it too.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { projectIdentityKey } from "./project-identity";
import { DEFAULT_REVIEW_LEVEL, REVIEW_LEVELS, isReviewLevel, type ReviewLevel } from "./review-level-shared";

export {
  DEFAULT_REVIEW_LEVEL,
  REVIEW_LEVELS,
  REVIEW_LEVEL_CHIP,
  REVIEW_LEVEL_HINT,
  REVIEW_LEVEL_SHORT,
  isReviewLevel,
  type ReviewLevel,
} from "./review-level-shared";

interface ReviewLevelFile {
  version: 1;
  /** cwd (normalized) → level. Only explicitly chosen projects appear. */
  projects: Record<string, ReviewLevel>;
}

function statePath(agentDir: string = getAgentDir()): string {
  return join(agentDir, "pi-web-review-levels.json");
}

/** The same project identity the sidebar and trust use. */
export function projectKeyOf(cwd: string): string {
  return projectIdentityKey(cwd);
}

function readFile(agentDir: string): { data: ReviewLevelFile; corrupt: boolean } {
  const path = statePath(agentDir);
  if (!existsSync(path)) return { data: { version: 1, projects: {} }, corrupt: false };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as Partial<ReviewLevelFile>;
    if (parsed?.version !== 1 || typeof parsed.projects !== "object" || parsed.projects === null) {
      return { data: { version: 1, projects: {} }, corrupt: true };
    }
    const projects: Record<string, ReviewLevel> = {};
    for (const [key, value] of Object.entries(parsed.projects)) {
      if (isReviewLevel(value)) projects[key] = value;
    }
    return { data: { version: 1, projects }, corrupt: false };
  } catch {
    return { data: { version: 1, projects: {} }, corrupt: true };
  }
}

export function readReviewLevel(cwd: string, agentDir: string = getAgentDir()): ReviewLevel {
  return readFile(agentDir).data.projects[projectKeyOf(cwd)] ?? DEFAULT_REVIEW_LEVEL;
}

export function writeReviewLevel(cwd: string, level: ReviewLevel, agentDir: string = getAgentDir()): ReviewLevel {
  if (!(REVIEW_LEVELS as readonly string[]).includes(level)) throw new Error(`Invalid review level: ${level}`);
  const { data, corrupt } = readFile(agentDir);
  // A file that could not be read is not ours to replace: writing an empty state over
  // it would silently erase every project's choice. Let the operator fix the file.
  if (corrupt) throw new Error(`Cannot update review levels: ${statePath(agentDir)} is unreadable or corrupt`);
  const key = projectKeyOf(cwd);
  if (level === DEFAULT_REVIEW_LEVEL) delete data.projects[key];
  else data.projects[key] = level;
  const path = statePath(agentDir);
  mkdirSync(dirname(path), { recursive: true });
  // Atomic replace: two app processes choosing a level must not leave truncated JSON.
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
  return level;
}
