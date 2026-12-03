"use client";

// The reasoning-level control: a horizontal track with one stop per level, dragged or
// clicked, with the level's name beside it. It replaces a menu entry because the level is
// something people change often and mid-sentence, and a two-level choice buried in a
// popover is a choice nobody makes.
//
// Keyboard is a first-class path: ←/→ step one level, Home/End jump to the ends.
import { useCallback, useRef, useState } from "react";

const LEVEL_LABEL: Record<string, string> = {
  off: "关闭",
  minimal: "极少",
  low: "轻度",
  medium: "中等",
  high: "深度",
  xhigh: "极深",
  max: "最大",
};

/** A short label for the chip beside the track; unknown levels show as written. */
export function levelLabel(level: string): string {
  return LEVEL_LABEL[level] ?? level;
}

export function ThinkingSlider({
  levels,
  value,
  onChange,
  disabled,
}: {
  /** The levels this model offers, in order. One or none renders nothing. */
  levels: string[];
  value: string;
  onChange: (level: string) => void;
  disabled?: boolean;
}) {
  const track = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  // The value the parent last took: during a drag the prop lags one render behind, and
  // without this every move across the same stop would send another write.
  const sent = useRef(value);
  sent.current = value;

  const found = levels.indexOf(value);
  /** -1 when the session's level is not one this model lists (pi falls back to its own). */
  const index = found;
  const last = Math.max(0, levels.length - 1);

  const pick = useCallback(
    (clientX: number) => {
      const node = track.current;
      if (!node || levels.length === 0) return;
      const rect = node.getBoundingClientRect();
      const ratio = rect.width === 0 ? 0 : Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const next = levels[Math.round(ratio * last)];
      if (next !== undefined && next !== sent.current) {
        sent.current = next;
        onChange(next);
      }
    },
    [levels, last, onChange],
  );
  if (levels.length < 2) return null;

  const position = index < 0 ? null : last === 0 ? 0 : index / last;

  return (
    <div className="s-think" data-disabled={disabled ? "true" : undefined} data-dragging={dragging ? "true" : undefined}>
      <span className="s-think-label">{index < 0 ? "默认" : levelLabel(levels[index] ?? "")}</span>
      <div
        ref={track}
        className="s-think-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="思考程度"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index < 0 ? undefined : index}
        aria-valuetext={index < 0 ? "默认" : levelLabel(levels[index] ?? "")}
        aria-disabled={disabled ? true : undefined}
        onPointerDown={(event) => {
          // Left button only: a right click opens the context menu, it does not set a level.
          if (disabled || event.button !== 0) return;
          // Focus first: preventDefault below stops the browser's own focus step, and the
          // keyboard path is only reachable from here for a mouse user.
          event.currentTarget.focus();
          event.preventDefault();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setDragging(true);
          pick(event.clientX);
        }}
        onPointerMove={(event) => {
          if (!dragging) return;
          pick(event.clientX);
        }}
        onPointerUp={(event) => {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          setDragging(false);
        }}
        onPointerCancel={() => setDragging(false)}
        // A pointer released outside the window never sends pointerup: the drag has to
        // end with the capture.
        onLostPointerCapture={() => setDragging(false)}
        onKeyDown={(event) => {
          if (disabled) return;
          const step = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
          if (step !== 0) {
            event.preventDefault();
            // Unknown level: the first press moves to the end the key points at — right
            // goes up, left goes down — instead of both landing on the first stop.
            const target = index < 0 ? (step > 0 ? last : 0) : Math.min(last, Math.max(0, index + step));
            const next = levels[target];
            if (next !== undefined && next !== sent.current) {
              sent.current = next;
              onChange(next);
            }
            return;
          }
          if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            const next = event.key === "Home" ? levels[0] : levels[last];
            if (next !== undefined && next !== sent.current) {
              sent.current = next;
              onChange(next);
            }
          }
        }}
      >
        <span className="s-think-rail" aria-hidden />
        <span className="s-think-fill" style={{ width: `${(position ?? 0) * 100}%` }} aria-hidden />
        {levels.map((level, stop) => (
          <span
            key={level}
            className="s-think-tick"
            data-on={index >= 0 && stop <= index ? "true" : undefined}
            style={{ left: `${(last === 0 ? 0 : stop / last) * 100}%` }}
            aria-hidden
          />
        ))}
        {position !== null && <span className="s-think-knob" style={{ left: `${position * 100}%` }} aria-hidden />}
      </div>
    </div>
  );
}
