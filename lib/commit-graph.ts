// Lane layout for the commit graph. Git's own `--graph` output is ASCII art meant for a
// terminal; this computes the columns from `parents` instead, so the panel can draw them
// with plain elements and the rule stays testable.

export interface GraphCommit {
  hash: string;
  parents: string[];
}

export interface GraphRow {
  /** Column of this commit's node. */
  lane: number;
  /** How many lanes the graph has at this row. */
  lanes: number;
  /** Edges leaving this row towards its parents: [fromLane, toLane]. */
  edges: [number, number][];
}

/**
 * Lay out a newest-first commit list.
 *
 * A lane holds the hash it is still waiting for. The first parent continues in the
 * commit's own lane unless it is already expected elsewhere (then the line joins that
 * lane and this one is freed); extra parents take a free lane or an existing one.
 */
export function commitGraph(commits: readonly GraphCommit[]): GraphRow[] {
  /** Lane → the commit hash that lane is waiting for, or null when free. */
  const pending: (string | null)[] = [];
  const rows: GraphRow[] = [];

  const laneOf = (hash: string): number => pending.findIndex((entry) => entry === hash);
  const freeLane = (): number => {
    const empty = pending.findIndex((entry) => entry === null);
    if (empty >= 0) return empty;
    pending.push(null);
    return pending.length - 1;
  };

  for (const commit of commits) {
    let lane = laneOf(commit.hash);
    if (lane < 0) {
      // A tip nobody has claimed yet: the leftmost free lane.
      lane = freeLane();
    }
    // This row consumes the lane's expectation; parents re-register below.
    pending[lane] = null;

    const edges: [number, number][] = [];
    commit.parents.forEach((parent, index) => {
      let target = laneOf(parent);
      if (target < 0) {
        target = index === 0 ? lane : freeLane();
        pending[target] = parent;
      }
      edges.push([lane, target]);
    });

    rows.push({
      lane,
      // A column is real only while it holds a node or a pending parent: a phantom lane
      // would widen the graph for the rest of the page.
      lanes: lastLane(lane, pending),
      edges,
    });
  }

  return rows;
}

/** How many columns this row needs, given its node lane and what is still pending. */
function lastLane(nodeLane: number, pending: readonly (string | null)[]): number {
  let last = nodeLane;
  for (let index = 0; index < pending.length; index += 1) {
    if (pending[index] !== null) last = Math.max(last, index);
  }
  return last + 1;
}
