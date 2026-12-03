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

/**
 * A seeder that never looks at the developer's real `~/.pi/agent`: the model choice is
 * copied from a "previous install", and the tests must not inherit this machine's.
 */
const LEGACY = { LUCAS_LEGACY_AGENT_DIR: join(tmpdir(), "lucas-no-such-legacy-install") };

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
    seedRuntimeAgentDir(dir, "win32", LEGACY);
    assert.ok(existsSync(join(dir, "APPEND_SYSTEM.md")), "the global rules are seeded");
    assert.ok(existsSync(join(dir, "agents", "review.md")), "the review profile is seeded");
    assert.ok(existsSync(join(dir, "agents", "audit.md")), "the audit profile is seeded");
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.deepEqual(settings.defaultTools, seedSettings("win32").defaultTools);
  } finally {
    done();
  }
});

test("the subagent switch is on, or the shipped review profiles cannot be used", () => {
  const { dir, done } = tempDir("subagents");
  try {
    seedRuntimeAgentDir(dir, "linux", LEGACY);
    const settings = JSON.parse(readFileSync(join(dir, "agents", "settings.json"), "utf8"));
    assert.equal(settings.builtInEnabled, true, "without this the subagent tool is never offered");
    // An operator's own decision is not overwritten.
    writeFileSync(join(dir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: false }));
    seedRuntimeAgentDir(dir, "linux", LEGACY);
    assert.equal(
      JSON.parse(readFileSync(join(dir, "agents", "settings.json"), "utf8")).builtInEnabled,
      false,
      "off is a decision, not a missing default",
    );
    // A deleted file comes back: an install that silently lost the review loop is the
    // worse outcome. Turning the feature off is `builtInEnabled: false`, not deletion.
    rmSync(join(dir, "agents", "settings.json"));
    seedRuntimeAgentDir(dir, "linux", LEGACY);
    assert.equal(existsSync(join(dir, "agents", "settings.json")), true, "a missing switch is seeded again");
    assert.equal(
      JSON.parse(readFileSync(join(dir, "agents", "settings.json"), "utf8")).builtInEnabled,
      true,
      "and it is on",
    );
  } finally {
    done();
  }
});

test("the seeded default model comes from the same previous install as the credentials", () => {
  const { dir, done } = tempDir("legacy-model");
  const { dir: legacy, done: doneLegacy } = tempDir("legacy-src");
  try {
    writeFileSync(join(legacy, "settings.json"), JSON.stringify({ defaultProvider: "workbuddy", defaultModel: "cn:deepseek-v4-pro" }));
    seedRuntimeAgentDir(dir, "linux", { LUCAS_LEGACY_AGENT_DIR: legacy });
    const seeded = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.equal(seeded.defaultProvider, "workbuddy");
    assert.equal(seeded.defaultModel, "cn:deepseek-v4-pro");
  } finally {
    done();
    doneLegacy();
  }
});

test("seeding twice changes nothing the second time", () => {
  const { dir, done } = tempDir("again");
  try {
    seedRuntimeAgentDir(dir, "linux", LEGACY);
    const before = readFileSync(join(dir, "settings.json"), "utf8");
    const written = seedRuntimeAgentDir(dir, "linux", LEGACY);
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
    seedRuntimeAgentDir(dir, "linux", LEGACY);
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
    seedRuntimeAgentDir(dir, "linux", LEGACY);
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
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: broken, ...LEGACY });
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
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: "file://example.com/x", ...LEGACY });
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

test("the app's own directory is seeded however its path is spelled", () => {
  // A user (or a launcher) writing the same directory with a trailing separator must
  // still get the profiles: string equality would miss it and leave the review loop
  // silently dead, which is the one failure this seeding exists to prevent.
  const { dir, done } = tempDir("spelled");
  try {
    const spelled = `${join(dir, "runtime", "agent")}/`;
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: spelled, ...LEGACY });
    assert.equal(used, spelled, "the configured spelling is kept");
    assert.ok(existsSync(join(dir, "runtime", "agent", "APPEND_SYSTEM.md")), "seeded in place");
    assert.ok(existsSync(join(dir, "runtime", "agent", "agents", "review.md")));
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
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
    const used = ensureRuntimeAgentDir({ LUCAS_APP_ROOT: dir, PI_CODING_AGENT_DIR: "file://example.com/x", ...LEGACY });
    assert.equal(readFileSync(join(used, "APPEND_SYSTEM.md"), "utf8"), "sentinel-rules");
    assert.equal(readFileSync(join(used, "agents", "review.md"), "utf8"), "sentinel-review");
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
    done();
  }
});
