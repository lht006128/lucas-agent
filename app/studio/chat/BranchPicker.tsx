"use client";

// Branch navigation: pi keeps the whole tree in the session file, and a turn can be
// followed by several different continuations. This lists the forks on the path to the
// leaf the transcript shows, and switches to another branch by navigating to its leaf.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BranchIcon, ChevronIcon } from "@/components/SidebarIcons";
import { Popover } from "../ui/overlay";

interface TreeNode {
  entry: { id: string; type: string };
  children: TreeNode[];
  branchPreview?: { role?: string; text: string };
}

interface BranchPoint {
  /** The entry the branches diverge after. */
  fromId: string;
  /** The entry that continues this branch. */
  onPathId: string;
  alternatives: { id: string; leafId: string; preview: string; role: string }[];
}

/** The path from the root to a tree entry, by id. */
function pathToLeaf(trees: TreeNode[], leafId: string): TreeNode[] | null {
  for (const node of trees) {
    if (node.entry.id === leafId) return [node];
    const below = pathToLeaf(node.children, leafId);
    if (below) return [node, ...below];
  }
  return null;
}

/** The entry a subtree ends at, deepest first: what a click navigates to. */
function deepestLeaf(node: TreeNode): string {
  let current = node;
  while (current.children.length > 0) current = current.children[current.children.length - 1];
  return current.entry.id;
}

export function BranchPicker({
  sessionId,
  onNavigate,
  disabled,
}: {
  sessionId: string;
  onNavigate: (entryId: string) => Promise<boolean>;
  disabled?: boolean;
}) {
  const [tree, setTree] = useState<TreeNode[] | null>(null);
  const [leafId, setLeafId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?tree=summary&tail=1`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { tree?: TreeNode[]; leafId?: string | null };
      if (!res.ok) return;
      setTree(Array.isArray(body.tree) ? body.tree : []);
      setLeafId(body.leafId ?? null);
    } catch {
      /* the button stays hidden */
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const points = useMemo<BranchPoint[]>(() => {
    if (!tree || !leafId) return [];
    const path = pathToLeaf(tree, leafId);
    if (!path) return [];
    const found: BranchPoint[] = [];
    for (let index = 0; index < path.length - 1; index += 1) {
      const node = path[index];
      const next = path[index + 1];
      if (node.children.length < 2) continue;
      found.push({
        fromId: node.entry.id,
        onPathId: next.entry.id,
        alternatives: node.children
          .filter((child) => child.entry.id !== next.entry.id)
          .map((child) => ({
            id: child.entry.id,
            leafId: deepestLeaf(child),
            preview: child.branchPreview?.text?.replace(/\s+/g, " ").trim() ?? child.entry.type,
            role: child.branchPreview?.role ?? "",
          })),
      });
    }
    return found;
  }, [tree, leafId]);

  // Nothing forked in this session: no button, no noise.
  if (points.length === 0) return null;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-chip-btn"
        data-active={open ? "true" : undefined}
        disabled={disabled}
        title="切换分支"
        onClick={() => {
          void load();
          setOpen((was) => !was);
        }}
      >
        <BranchIcon size={13} />
        <span>{points.length} 处分支</span>
        <ChevronIcon size={10} />
      </button>

      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} align="end" width={320}>
        {points.map((point, index) => (
          <div key={point.fromId}>
            {index > 0 && <div className="s-menu-sep" />}
            <div className="s-menu-title">第 {index + 1} 处</div>
            {point.alternatives.map((alternative) => (
              <button
                key={alternative.id}
                type="button"
                className="s-menu-item"
                disabled={disabled}
                onClick={async () => {
                  const moved = await onNavigate(alternative.leafId);
                  if (moved) {
                    setOpen(false);
                    void load();
                  }
                }}
              >
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {alternative.preview || alternative.role || "另一分支"}
                </span>
              </button>
            ))}
          </div>
        ))}
      </Popover>
    </>
  );
}
