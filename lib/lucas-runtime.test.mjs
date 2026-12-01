import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  defaultRuntimeAgentDir,
  ensureRuntimeAgentDir,
  normalizeAgentDir,
  runtimeAgentDir,
  seedRuntimeAgentDir,
  seedSettings,
} = await jiti.import("./lucas-runtime.ts");

function tempDir(name) {
  const dir = mkdtempSync(join(tmpdir(), `lucas-${name}-`));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("an explicit PI_CODING_AGENT_DIR wins over everything else", () => {
  assert.equal(
    runtimeAgentDir({ PI_CODING_AGENT_DIR: "/explicit/agent", LUCAS_AGENT_DIR: "/lucas/agent" }),
    "/explicit/agent",
  );
});

test("LUCAS_AGENT_DIR is used when pi's own variable is unset", () => {
  assert.equal(runtimeAgentDir({ LUCAS_AGENT_DIR: "/lucas/agent" }), "/lucas/agent");
});

test("with neither variable the app keeps its data in its own folder", () => {
  assert.equal(runtimeAgentDir({}), defaultRuntimeAgentDir());
  assert.match(defaultRuntimeAgentDir(), /runtime[\\/]agent$/);
});

test("~, file:// and Git-Bash drive paths resolve the way pi resolves them", () => {
  assert.equal(normalizeAgentDir("~"), homedir());
  assert.equal(normalizeAgentDir("~/pi/agent"), join(homedir(), "pi/agent"));
  assert.match(normalizeAgentDir("file:///tmp/x"), /tmp[\\/]x$/);
  assert.equal(normalizeAgentDir("/c/users/x", "win32"), "C:/users/x");
});

test("a POSIX path that merely starts with a drive letter is left alone", () => {
  assert.equal(normalizeAgentDir("/c", "linux"), "/c");
  assert.equal(normalizeAgentDir("/c", "win32"), "/c", "no trailing segment, so not a drive path");
});

test("settings are deltas, so pi's default tools survive", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    for (const entry of seedSettings(platform).defaultTools) {
      assert.match(entry, /^[+-]/, `${entry} must be a delta, not a plain name`);
    }
  }
  assert.ok(seedSettings("win32").defaultTools.includes("-bash"), "Windows has no usable bash");
  for (const platform of ["linux", "darwin"]) {
    assert.ok(!seedSettings(platform).defaultTools.includes("-bash"), `${platform} needs its shell`);
  }
});

test("seeding writes the profiles and a platform-aware settings.json", () => {
  const { dir, done } = tempDir("seed");
  try {
    seedRuntimeAgentDir(dir, "win32");
    assert.ok(existsSync(join(dir, "APPEND_SYSTEM.md")), "the global rules are seeded");
    assert.ok(existsSync(join(dir, "agents", "review.md")), "the review profile is seeded");
    assert.ok(existsSync(join(dir, "agents", "audit.md")), "the audit profile is seeded");
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.deepEqual(settings.defaultTools, seedSettings("win32").defaultTools);
  } finally {
    done();
  }
});

test("seeding twice changes nothing the second time", () => {
  const { dir, done } = tempDir("again");
  try {
    seedRuntimeAgentDir(dir, "linux");
    const before = readFileSync(join(dir, "settings.json"), "utf8");
    const written = seedRuntimeAgentDir(dir, "linux");
    assert.deepEqual(written, [], "nothing left to write on a second seed");
    assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), before);
  } finally {
    done();
  }
});

test("an existing settings.json keeps its own keys", () => {
  const { dir, done } = tempDir("keep");
  try {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultModel: "keep-me" }));
    seedRuntimeAgentDir(dir, "linux");
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.equal(settings.defaultModel, "keep-me");
    assert.deepEqual(settings.defaultTools, seedSettings("linux").defaultTools);
  } finally {
    done();
  }
});

test("a settings.json with defaultTools already set is not rewritten", () => {
  const { dir, done } = tempDir("tools");
  try {
    const mine = { defaultTools: ["read"] };
    writeFileSync(join(dir, "settings.json"), JSON.stringify(mine));
    seedRuntimeAgentDir(dir, "linux");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")), mine);
  } finally {
    done();
  }
});

test("a broken setting falls back to the app dir and seeds it there", () => {
  const { dir, done } = tempDir("fallback");
  // `file://host/x` fails on every platform (`ERR_INVALID_FILE_URL_HOST`), unlike
  // `file:///tmp/x`, which only fails on Windows.
  const broken = "file://example.com/x";
  try {
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: broken });
    assert.equal(used, join(dir, "runtime", "agent"));
    assert.ok(existsSync(join(used, "APPEND_SYSTEM.md")), "the fallback is seeded too");
    assert.ok(existsSync(join(used, "agents", "review.md")));
    assert.equal(process.env.PI_CODING_AGENT_DIR, used);
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
    done();
  }
});

test("an unconvertible path never reaches the environment", () => {
  const { dir, done } = tempDir("unconvertible");
  try {
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: "file://example.com/x" });
    assert.doesNotMatch(used, /^file:/);
    assert.doesNotMatch(process.env.PI_CODING_AGENT_DIR ?? "", /^file:/);
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
    done();
  }
});

test("a configured directory is used as given and not seeded", () => {
  const { dir, done } = tempDir("explicit");
  try {
    const used = ensureRuntimeAgentDir({ PI_CODING_AGENT_DIR: dir });
    assert.equal(used, dir);
    assert.equal(existsSync(join(dir, "APPEND_SYSTEM.md")), false, "not ours to seed");
  } finally {
    done();
  }
});

test("templates are taken from the env's app root when it has them", () => {
  const { dir, done } = tempDir("templates");
  try {
    mkdirSync(join(dir, "lucas-setup", "agents"), { recursive: true });
    writeFileSync(join(dir, "lucas-setup", "APPEND_SYSTEM.md"), "sentinel-rules");
    for (const name of ["review", "audit"]) {
      writeFileSync(join(dir, "lucas-setup", "agents", `${name}.md`), `sentinel-${name}`);
    }
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: "file://example.com/x" });
    assert.equal(readFileSync(join(used, "APPEND_SYSTEM.md"), "utf8"), "sentinel-rules");
    assert.equal(readFileSync(join(used, "agents", "review.md"), "utf8"), "sentinel-review");
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
    done();
  }
});
