"use client";

// The conversation header's companion: one chip that says how many subagent runs this
// session has, with a hover/click list of them. Picking one opens it in the side panel,
// which keeps the main conversation on screen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BranchIcon, ChevronIcon } from "@/components/SidebarIcons";
import { Popover } from "../ui/overlay";
import { Spinner } from "../ui/controls";
import { useSessions } from "../data/sessions";

interface CompanionRun {
  id: string;
  label: string;
  status: string;
  running: boolean;
  profile: string;
}

export function SubagentCompanion({
  sessionId,
  onOpen,
}: {
  sessionId: string;
  onOpen: (id: string) => void;
}) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const { rows, running } = useSessions();

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);
  /** Closing waits a beat: the popover sits a few pixels below the chip. */
  const closeSoon = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setOpen(false);
    }, 220);
  }, [cancelClose]);

  const runs = useMemo<CompanionRun[]>(() => {
    return rows
      .filter((row) => row.id !== sessionId)
      .filter((row) => row.relation?.kind === "subagent" || row.relation?.kind === "side")
      // Only this session's own children: a sibling of a subagent is not one of its runs.
      .filter((row) => row.parentSessionId === sessionId)
      .sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""))
      .map((row) => {
        const profile = row.relation?.kind === "subagent" ? row.relation.profile : row.relation?.kind === "side" ? "侧聊" : "";
        const description = row.relation && "description" in row.relation ? String(row.relation.description ?? "") : "";
        const label = profile === "review" ? "自动复查"
          : profile === "audit" ? "结束审计"
          : description.trim() || row.name?.trim() || profile || row.id.slice(0, 8);
        // Several review/audit runs in one session would otherwise all read the same;
        // the description (or the id's tail) is what tells them apart.
        const detail = description.trim() || row.name?.trim() || row.id.slice(0, 8);
        return {
          id: row.id,
          label: label === detail ? label : `${label} · ${detail}`,
          profile,
          status: row.relation?.kind === "subagent" ? row.relation.status : "",
          running: running.has(row.id),
        };
      });
  }, [rows, running, sessionId]);

  /** True once a click pinned the panel: hover no longer opens or closes it. */
  const pinned = useRef(false);
  const openPanel = useCallback(() => {
    if (pinned.current) return;
    cancelClose();
    setOpen(true);
  }, [cancelClose]);
  const closePanel = useCallback(() => {
    cancelClose();
    pinned.current = false;
    setOpen(false);
  }, [cancelClose]);
  // Nothing may fire after the header unmounts (switching sessions).
  useEffect(() => cancelClose, [cancelClose]);

  if (runs.length === 0) return null;

  const active = runs.filter((run) => run.running).length;
  // The chip's list holds subagent runs *and* side chats; say each count so the label
  // matches what it opens.
  const subagentCount = runs.filter((run) => run.profile !== "侧聊").length;
  const sideCount = runs.length - subagentCount;
  const summary = [
    subagentCount > 0 ? `${subagentCount} 个子 agent` : "",
    sideCount > 0 ? `${sideCount} 个侧聊` : "",
  ].filter(Boolean).join(" · ");

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-phase s-companion"
        data-role="subagent-companion"
        title={active > 0 ? `${summary}（${active} 个运行中）` : summary}
        onMouseEnter={openPanel}
        onMouseLeave={() => { if (!pinned.current) closeSoon(); }}
        onClick={() => {
          cancelClose();
          if (pinned.current) {
            // A pinned panel is closed by the next click, not by the pointer moving.
            closePanel();
            return;
          }
          pinned.current = true;
          setOpen(true);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {active > 0 ? <Spinner /> : <BranchIcon size={11} />}
        <span>{summary}</span>
        <ChevronIcon size={9} />
      </button>

      <Popover anchor={anchor} open={open} onClose={closePanel} align="end" width={260}>
        <div
          className="s-companion-list"
          onMouseEnter={cancelClose}
          onMouseLeave={() => { if (!pinned.current) closeSoon(); }}
        >
          {runs.map((run) => (
            <button
              key={run.id}
              type="button"
              className="s-menu-item"
              data-role="subagent-companion-row"
              title={run.profile || run.label}
              onClick={() => {
                onOpen(run.id);
                closePanel();
              }}
            >
              <span className="s-change" data-state={run.running ? "modified" : "added"} style={{ width: 12 }}>
                {run.running ? "●" : "○"}
              </span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {run.label}
              </span>
              <span className="s-change-count">{run.status}</span>
            </button>
          ))}
        </div>
      </Popover>
    </>
  );
}
