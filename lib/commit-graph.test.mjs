import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { commitGraph } = await jiti.import("./commit-graph.ts");

/** Newest-first list of {hash, parents}. */
const c = (hash, ...parents) => ({ hash, parents });

test("a linear history keeps one lane", () => {
  const rows = commitGraph([c("a", "b"), c("b", "c"), c("c")]);
  assert.deepEqual(rows.map((row) => row.lane), [0, 0, 0]);
  assert.deepEqual(rows.map((row) => row.lanes), [1, 1, 1]);
  assert.deepEqual(rows[0].edges, [[0, 0]]);
  assert.deepEqual(rows[2].edges, []);
});

test("a merge opens a lane for its second parent", () => {
  // m merges b (first parent) with the side tip x; both end at the shared base c.
  const rows = commitGraph([c("m", "b", "x"), c("x", "c"), c("b", "c"), c("c")]);
  assert.equal(rows[0].lane, 0);
  assert.equal(rows[0].lanes, 2, "the merge needs a lane for x");
  assert.deepEqual(rows[0].edges, [[0, 0], [0, 1]]);
  assert.equal(rows[1].lane, 1, "x continues in the side lane");
  assert.deepEqual(rows[1].edges, [[1, 1]]);
  // b's first parent c is already expected in lane 1: the line joins it and lane 0
  // is released instead of running a duplicate line.
  assert.deepEqual(rows[2].edges, [[0, 1]]);
  assert.equal(rows[3].lane, 1);
});

test("two tips that share a base take one lane each, then join", () => {
  const rows = commitGraph([c("c2", "c1"), c("c3", "c1"), c("c1")]);
  assert.equal(rows[0].lane, 0);
  assert.equal(rows[1].lane, 1, "a second tip takes the next lane");
  assert.deepEqual(rows[1].edges, [[1, 0]], "and joins the shared base in lane 0");
  assert.equal(rows[1].lanes, 2, "while the second tip is drawn, the graph is two columns");
  assert.equal(rows[2].lane, 0);
  assert.equal(rows[2].lanes, 1, "once nothing is pending, the phantom column is gone");
});

test("an empty list has no rows", () => {
  assert.deepEqual(commitGraph([]), []);
});
