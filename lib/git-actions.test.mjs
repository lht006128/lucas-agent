import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getGitCommit, getGitLog, parseCommits, unquoteGitPath, GitActionError, runGitAction } = await jiti.import("./git-actions.ts");
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" },
  });
  return stdout;
}

test("the documented GET and POST actions are exactly the ones the route accepts", () => {
  // Both lists are copies: the route forwards `body.action` straight to `runGitAction`
  // (whose switch is the POST list) and checks GET against a literal array. A copy and
  // its source drift silently — a documented action the code rejects 400s at runtime
  // and nothing else notices.
  const here = dirname(fileURLToPath(import.meta.url));
  const implementation = readFileSync(join(here, "git-actions.ts"), "utf8");
  const postActions = [...implementation.matchAll(/^\s+case "([a-z-]+)":/gm)].map((match) => match[1]);
  assert.ok(postActions.length > 0, "the switch is where POST actions are listed");

  const route = readFileSync(join(here, "..", "app", "api", "git", "actions", "route.ts"), "utf8");
  const getActions = JSON.parse(/\["([a-z"', ]+)"\]\.includes\(action\)/.exec(route)?.[0]?.replace(".includes(action)", "") ?? "[]");
  assert.ok(getActions.length > 0, "the route lists its GET actions");

  const index = readFileSync(join(here, "..", "AGENTS.md"), "utf8");
  const line = index.split("\n").find((text) => text.includes("git/actions/route.ts"));
  assert.ok(line, "AGENTS.md still documents the route");
  const documentedGet = (line.match(/GET ([a-z|]+)/)?.[1] ?? "").split("|").filter(Boolean);
  const documentedPost = (line.match(/POST ([a-z/-]+)/)?.[1] ?? "").split("/").filter(Boolean);
  assert.ok(documentedGet.length > 0, "the route line lists its GET actions");
  assert.ok(documentedPost.length > 0, "the route line lists its POST actions");

  assert.deepEqual([...documentedGet].sort(), [...getActions].sort(), "GET actions");
  assert.deepEqual([...documentedPost].sort(), [...postActions].sort(), "POST actions");
});

async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "git-actions-"));
  await git(dir, ["init", "-q", "-b", "main"]);
  await writeFile(join(dir, "a.txt"), "one\n");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-qm", "first"]);
  await writeFile(join(dir, "a.txt"), "two\n");
  await git(dir, ["commit", "-qam", "second"]);
  return dir;
}

test("parseCommits reads the record format git writes", () => {
  // Seven fields, exactly what `git log --pretty` writes: hash, short hash, author,
  // ISO date, refs, parents, subject. A fixture with fewer would leave `parents` and
  // `subject` at their `?? ""` defaults, so the test would pass even if `%P` / `%s`
  // were dropped from the format — the two fields this test exists to pin.
  const field = "\u001f";
  const record = "\u001e";
  const line = (values) => values.join(field);
  const output =
    line(["abc123", "abc", "Ada", "2024-01-02T03:04:05+00:00", "HEAD -> main, tag: v1", "parent1 parent2", "fix the thing"]) +
    record +
    line(["def456", "def", "Bo", "2024-01-01T00:00:00+00:00", "", "", "first commit"]) +
    record;
  const commits = parseCommits(output);
  assert.equal(commits.length, 2);
  assert.equal(commits[0].hash, "abc123");
  assert.equal(commits[0].author, "Ada");
  assert.equal(commits[0].date, "2024-01-02T03:04:05+00:00");
  assert.deepEqual(commits[0].refs, ["main", "tag: v1"]);
  assert.deepEqual(commits[0].parents, ["parent1", "parent2"]);
  assert.equal(commits[0].subject, "fix the thing");
  // A root commit has no parents and refs is empty; `%s` still arrives.
  assert.deepEqual(commits[1].parents, []);
  assert.deepEqual(commits[1].refs, []);
  assert.equal(commits[1].subject, "first commit");
  assert.equal(commits[1].shortHash, "def");
});

test("unquoteGitPath decodes git's C quoting", () => {
  assert.equal(unquoteGitPath("a/plain.txt"), "a/plain.txt");
  assert.equal(unquoteGitPath('"a/my file"'), "a/my file");
  assert.equal(unquoteGitPath('"a/quo\\"te"'), 'a/quo"te');
  assert.equal(unquoteGitPath('"a/back\\\\slash"'), "a/back\\slash");
  assert.equal(unquoteGitPath('"a/\\344\\270\\255"'), "a/中");
});

test("getGitLog rejects a ref that would be read as an option", async () => {
  const dir = await repo();
  try {
    await assert.rejects(() => getGitLog(dir, 10, "--all"), GitActionError);
    await assert.rejects(() => getGitLog(dir, 10, "--output=x"), GitActionError);
    await assert.rejects(() => getGitLog(dir, 10, "a b"), GitActionError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("getGitLog lists newest first and reports the branch", async () => {
  const dir = await repo();
  try {
    const log = await getGitLog(dir, 10);
    assert.equal(log.isGit, true);
    assert.equal(log.current, "main");
    assert.deepEqual(log.commits.map((commit) => commit.subject), ["second", "first"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("getGitCommit returns that commit's files with their own patch", async () => {
  const dir = await repo();
  try {
    const [head] = (await getGitLog(dir, 1)).commits;
    const detail = await getGitCommit(dir, head.hash);
    assert.equal(detail.commit.subject, "second");
    assert.deepEqual(detail.files.map((file) => file.path), ["a.txt"]);
    assert.match(detail.files[0].patch, /^-one$/m);
    assert.match(detail.files[0].patch, /^\+two$/m);
    // A hash is never a git option.
    await assert.rejects(() => getGitCommit(dir, "--all"), GitActionError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file whose name has a space still matches its patch", async () => {
  const dir = await repo();
  try {
    await writeFile(join(dir, "my file.txt"), "hello\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-qm", "spaced"]);
    const [head] = (await getGitLog(dir, 1)).commits;
    const detail = await getGitCommit(dir, head.hash);
    const file = detail.files.find((entry) => entry.path === "my file.txt");
    assert.ok(file, `files: ${JSON.stringify(detail.files.map((entry) => entry.path))}`);
    assert.match(file.patch, /hello/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkout understands a remote-tracking ref and reuses an existing local branch", async () => {
  const dir = await repo();
  const remote = await mkdtemp(join(tmpdir(), "git-remote-"));
  try {
    await git(remote, ["init", "-q", "--bare", "-b", "main"]);
    await git(dir, ["remote", "add", "origin", remote]);
    await git(dir, ["push", "-q", "origin", "main"]);
    await git(dir, ["checkout", "-qb", "feature"]);
    await writeFile(join(dir, "b.txt"), "x\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-qm", "feature work"]);
    await git(dir, ["push", "-q", "origin", "feature"]);
    await git(dir, ["checkout", "-q", "main"]);
    await git(dir, ["branch", "-qD", "feature"]);
    await git(dir, ["fetch", "-q", "origin"]);

    // No local `feature`: a branch is created from origin/feature.
    await runGitAction(dir, "checkout", { branch: "origin/feature" });
    assert.equal((await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(), "feature");
    assert.equal((await git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])).trim(), "origin/feature");

    // With local `feature` already present, the same request must not fail with
    // "already exists" — it checks the existing branch out.
    await git(dir, ["checkout", "-q", "main"]);
    await runGitAction(dir, "checkout", { branch: "origin/feature" });
    assert.equal((await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(), "feature");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(remote, { recursive: true, force: true });
  }
});
