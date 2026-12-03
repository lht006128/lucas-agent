"use client";

// Model picker. A native <select> cannot be styled consistently on Windows, so this is a
// popover on the shared primitive. The reasoning level is not here: it is a slider beside
// the composer (chat/ThinkingSlider.tsx), where it is one gesture instead of two.
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, SparkIcon } from "./ui/icons";
import { Popover } from "./ui/overlay";
import type { ModelRow } from "./use-models";

export function ModelPicker({
  rows,
  choice,
  onModel,
  disabled,
}: {
  rows: ModelRow[];
  choice: { provider: string; modelId: string } | null;
  onModel: (provider: string, modelId: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const anchor = useRef<HTMLButtonElement | null>(null);

  const current = choice ? rows.find((row) => row.provider === choice.provider && row.id === choice.modelId) : undefined;
  const name = current?.name ?? choice?.modelId ?? "选择模型";

  const shown = useMemo(() => {
    const text = filter.trim().toLowerCase();
    if (text === "") return rows;
    return rows.filter((row) => `${row.name} ${row.providerName} ${row.id}`.toLowerCase().includes(text));
  }, [rows, filter]);

  // A filter typed against one catalogue must not follow the picker to another, and the
  // box that could clear it only exists while the list is long.
  useEffect(() => {
    setFilter("");
  }, [rows]);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="s-chip-btn"
        data-role="model"
        onClick={() => setOpen((was) => {
          if (!was) setFilter("");
          return !was;
        })}
        disabled={disabled || rows.length === 0}
        title={choice ? `${choice.provider} / ${choice.modelId}` : "选择模型"}
      >
        <SparkIcon size={13} />
        <span>{name}</span>
        <ChevronDownIcon size={11} />
      </button>

      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} align="end" side="top" width={300}>
        {rows.length > 8 && (
          <input
            className="s-input"
            style={{ marginBottom: 4 }}
            autoFocus
            value={filter}
            placeholder="筛选模型"
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        <div className="s-menu-title">模型</div>
        {shown.length === 0 && <div className="s-empty">没有匹配的模型</div>}
        {shown.map((row) => {
          const active = choice?.provider === row.provider && choice?.modelId === row.id;
          return (
            <button
              key={`${row.provider}:${row.id}`}
              type="button"
              className="s-menu-item"
              style={active ? { background: "var(--s-accent-soft)", color: "var(--s-accent)" } : undefined}
              onClick={() => {
                onModel(row.provider, row.id);
                setOpen(false);
              }}
            >
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{row.name}</span>
              <span className="s-menu-key">{row.providerName}</span>
            </button>
          );
        })}
      </Popover>
    </>
  );
}
