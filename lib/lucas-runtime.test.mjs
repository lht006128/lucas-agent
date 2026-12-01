import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  defaultRuntimeAgentDir,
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
    assert.deepEqual(written, ["settings.json"], "only the settings file can still need a retry");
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
