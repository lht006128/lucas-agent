"use client";

// Per-project verification level. A small chip in the composer, expanding into a
// three-choice popover — the same click-to-float shape as the thinking slider so the
// composer bar stays compact. Stored by cwd through /api/review-level.
//
// `max` is the shipped behavior and the default for a project that never chose a level.
// Below `max` the harness dispatches nothing: the system prompt tells the model it owns
// that decision, so the labels say "按需" rather than naming a mechanism.
import { useCallback, useEffect, useRef, useState } from "react";
import { Menu, useToast } from "../ui/overlay";
import {
  DEFAULT_REVIEW_LEVEL,
  REVIEW_LEVEL_CHIP,
  REVIEW_LEVEL_HINT,
  REVIEW_LEVEL_SHORT,
  REVIEW_LEVELS,
  type ReviewLevel,
} from "@/lib/review-level-shared";

export function ReviewLevelPicker({ cwd, disabled }: { cwd: string; disabled?: boolean }) {
  const { push } = useToast();
  // `null` means "not read yet for this cwd". It is not the default: showing `最高` while
  // the GET is in flight would make `choose("max")` look like a no-op and drop a click.
  const [level, setLevel] = useState<ReviewLevel | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The read failed, so `level` is a guess: a click must still be allowed to write it. */
  const [guessed, setGuessed] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  /** Guards a write that belongs to a project the user has since left. */
  const current = useRef(cwd);
  current.current = cwd;
  /** Orders writes so a stale one cannot clear the busy flag of a newer one. */
  const writeId = useRef(0);

  useEffect(() => {
    setLevel(null);
    setOpen(false);
    setGuessed(false);
    // Invalidate any write still in flight for the project the user just left.
    writeId.current += 1;
    setBusy(false);
    if (cwd === "") return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/review-level?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
        const body = res.ok ? ((await res.json()) as { level?: ReviewLevel }) : {};
        if (cancelled) return;
        // A refused read (a project outside the allowed roots) must not leave the chip
        // permanently disabled: fall back to the shipped default and remember that it is
        // only a guess, so choosing it still writes.
        setLevel(REVIEW_LEVELS.find((option) => option === body.level) ?? DEFAULT_REVIEW_LEVEL);
        setGuessed(!res.ok);
      } catch {
        if (cancelled) return;
        setLevel(DEFAULT_REVIEW_LEVEL);
        setGuessed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [cwd]);

  const choose = useCallback(
    (next: ReviewLevel) => {
      setOpen(false);
      if (cwd === "") return;
      // A guessed level is not evidence that the stored one already matches.
      if (next === level && !guessed) return;
      const written = cwd;
      const id = ++writeId.current;
      setBusy(true);
      void (async () => {
        try {
          const res = await fetch("/api/review-level", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: written, level: next }),
          });
          // A write that lands after the user switched projects must not paint the old
          // project's level onto the new one, nor report a project no longer on screen.
          if (current.current !== written) return;
          if (res.ok) {
            setLevel(next);
            setGuessed(false);
          } else {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            push(body.error ?? `保存失败（HTTP ${res.status}）`, { kind: "error" });
          }
        } catch (cause) {
          if (current.current === written) {
            push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
          }
        } finally {
          if (writeId.current === id) setBusy(false);
        }
      })();
    },
    [cwd, guessed, level, push],
  );

  if (cwd === "") return null;
  const label = level === null ? "…" : REVIEW_LEVEL_CHIP[level];

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-think-chip"
        data-role="review-level-chip"
        data-open={open ? "true" : undefined}
        data-level={level ?? undefined}
        disabled={disabled || busy || level === null}
        title={level === null ? "审查档位" : `审查档位：${REVIEW_LEVEL_HINT[level]}`}
        aria-label={`审查档位：${label}`}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="s-think-chip-icon" aria-hidden>✦</span>
        审查 {label}
      </button>
      <Menu
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        side="top"
        items={REVIEW_LEVELS.map((option) => ({
          id: option,
          label: `${REVIEW_LEVEL_SHORT[option]}${option === level ? " · 当前" : ""}`,
          onSelect: () => choose(option),
        }))}
      />
    </>
  );
}
