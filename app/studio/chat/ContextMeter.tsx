"use client";

// The session's own numbers, in the header: how much of the context window is used, and
// what the conversation has cost so far. Both come from the engine (`contextUsage`,
// `sessionStats`), so nothing here is estimated.
import { useRef, useState } from "react";
import { Popover } from "../ui/overlay";
import type { SessionStatsInfo } from "@/lib/pi-types";

function compact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function money(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function ContextMeter({
  usage,
  stats,
}: {
  usage: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  stats: SessionStatsInfo | null;
}) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  // Nothing measured yet: no meter, no noise.
  if (!usage && !stats) return null;

  const percent = usage?.percent ?? null;
  const level = percent === null ? "unknown" : percent >= 90 ? "full" : percent >= 70 ? "high" : "ok";
  const label = percent === null ? "上下文" : `${Math.round(percent)}%`;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-meter"
        data-level={level}
        title={
          usage
            ? `上下文 ${compact(usage.tokens ?? 0)} / ${compact(usage.contextWindow)}`
            : "上下文占用"
        }
        onClick={() => setOpen((was) => !was)}
      >
        <span className="s-meter-bar" aria-hidden>
          <span style={{ width: `${Math.min(100, Math.max(2, percent ?? 0))}%` }} />
        </span>
        <span className="s-meter-text">{label}</span>
      </button>

      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} align="end" width={260}>
        <div className="s-menu-title">这个会话</div>
        <div className="s-stats">
          {usage && (
            <>
              <span>上下文</span>
              <span>
                {compact(usage.tokens ?? 0)} / {compact(usage.contextWindow)}
              </span>
              <span>占比</span>
              <span>{percent === null ? "—" : `${Math.round(percent)}%`}</span>
            </>
          )}
          {stats && (
            <>
              <span>消息</span>
              <span>{stats.totalMessages}</span>
              <span>工具调用</span>
              <span>{stats.toolCalls}</span>
              <span>输入 / 输出</span>
              <span>
                {compact(stats.tokens.input)} / {compact(stats.tokens.output)}
              </span>
              <span>缓存读 / 写</span>
              <span>
                {compact(stats.tokens.cacheRead)} / {compact(stats.tokens.cacheWrite)}
              </span>
              <span>花费</span>
              <span>{money(stats.cost)}</span>
            </>
          )}
        </div>
      </Popover>
    </>
  );
}
