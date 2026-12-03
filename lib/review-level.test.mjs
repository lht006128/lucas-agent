import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { readReviewLevel, writeReviewLevel, projectKeyOf } = await jiti.import("./review-level.ts");

test("review levels are per project, default max, and keyed like project identity", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-level-"));
  try {
    const a = join(dir, "project-a");
    const b = join(dir, "project-b");
    mkdirSync(a);
    mkdirSync(b);
    assert.equal(readReviewLevel(a, dir), "max");
    assert.equal(readReviewLevel(b, dir), "max");

    writeReviewLevel(a, "low", dir);
    writeReviewLevel(b, "mid", dir);
    assert.equal(readReviewLevel(a, dir), "low");
    assert.equal(readReviewLevel(b, dir), "mid", "the other project keeps its own level");

    // A write to a must not clear b's stored choice.
    writeReviewLevel(a, "max", dir);
    assert.equal(readReviewLevel(a, dir), "max");
    assert.equal(readReviewLevel(b, dir), "mid", "resetting a leaves b alone");
    writeReviewLevel(b, "max", dir);

    // A trailing separator must be one key on every platform; projectIdentityKey
    // normalizes separators with the host's rules.
    const trailing = a.endsWith(sep) ? a : a + sep;
    assert.equal(projectKeyOf(trailing), projectKeyOf(a));
    // On Windows the filesystem is case-insensitive, so case is folded too.
    if (process.platform === "win32") {
      assert.equal(projectKeyOf(a.toUpperCase()), projectKeyOf(a));
    }
    writeReviewLevel(a, "mid", dir);
    assert.equal(readReviewLevel(trailing, dir), "mid");

    // Setting max removes the override, returning to the shipped behavior.
    writeReviewLevel(a, "max", dir);
    assert.equal(readReviewLevel(a, dir), "max");
    const saved = JSON.parse(readFileSync(join(dir, "pi-web-review-levels.json"), "utf8"));
    assert.equal(Object.keys(saved.projects).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt review-level file is never silently overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-level-"));
  try {
    mkdirSync(join(dir, "p"));
    writeFileSync(join(dir, "pi-web-review-levels.json"), "not json at all");
    assert.equal(readReviewLevel(join(dir, "p"), dir), "max", "reads as default");
    assert.throws(() => writeReviewLevel(join(dir, "p"), "low", dir), /corrupt/i);
    assert.equal(readFileSync(join(dir, "pi-web-review-levels.json"), "utf8"), "not json at all", "file untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
