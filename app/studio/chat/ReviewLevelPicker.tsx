"use client";

// Per-project verification level. A small chip in the composer, expanding into a
// three-choice popover — the same click-to-float shape as the thinking slider so the
// composer bar stays compact. Stored by cwd through /api/review-level; `max` is the
// shipped behavior and the default for a project that never chose a level.
import { useCallback, useEffect, useRef, useState } from "react";
import { Menu } from "../ui/overlay";

export type ReviewLevel = "low" | "mid" | "max";

const SHORT: Record<ReviewLevel, string> = { low: "低", mid: "中（推荐）", max: "最高" };
const LABEL: Record<ReviewLevel, string> = { low: "低", mid: "中·推荐", max: "最高" };
const HINT: Record<ReviewLevel, string> = {
  low: "不强制逐步审查；末尾审查交给模型判断，系统不再强制",
  mid: "逐步与末尾审查都执行，但由模型判断是否需要，系统不强制",
  max: "每轮首改后强制 review，结束后强制 audit（默认）",
};

export function ReviewLevelPicker({ cwd, disabled }: { cwd: string; disabled?: boolean }) {
  const [level, setLevel] = useState<ReviewLevel>("max");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (cwd === "") return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/review-level?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
        const body = (await res.json()) as { level?: ReviewLevel; error?: string };
        if (!cancelled && res.ok && ["low", "mid", "max"].includes(body.level ?? "")) setLevel(body.level!);
      } catch {
        /* offline: keep the default */
      }
    })();
    return () => { cancelled = true; };
  }, [cwd]);

  const choose = useCallback(
    (next: ReviewLevel) => {
      setOpen(false);
      if (next === level || cwd === "") return;
      setBusy(true);
      void (async () => {
        try {
          const res = await fetch("/api/review-level", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd, level: next }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          setLevel(next);
        } catch {
          /* keep the previous level on a failed write */
        } finally {
          setBusy(false);
        }
      })();
    },
    [cwd, level],
  );

  if (cwd === "") return null;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-think-chip"
        data-role="review-level-chip"
        data-open={open ? "true" : undefined}
        data-level={level}
        disabled={disabled || busy}
        title={`审查档位：${HINT[level]}`}
        aria-label={`审查档位：${LABEL[level]}`}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="s-think-chip-icon" aria-hidden>✦</span>
        审查 {LABEL[level]}
      </button>
      <Menu
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        side="top"
        items={(["low", "mid", "max"] as ReviewLevel[]).map((option) => ({
          id: option,
          label: `${SHORT[option]}${option === level ? " · 当前" : ""}`,
          onSelect: () => choose(option),
        }))}
      />
    </>
  );
}
