"use client";

// The model and thinking-level control, used by both studio screens. A native
// <select> would be unstyleable on Windows, so this is a small popover.
import { useEffect, useRef, useState } from "react";
import type { ModelRow } from "./use-models";

const LEVEL_LABEL: Record<string, string> = {
  off: "关闭思考",
  minimal: "极少思考",
  low: "轻度思考",
  medium: "中等思考",
  high: "深度思考",
  xhigh: "极深思考",
  max: "最大思考",
};

export function ModelPicker({
  rows,
  choice,
  levels,
  onModel,
  onLevel,
  disabled,
}: {
  rows: ModelRow[];
  choice: { provider: string; modelId: string; thinkingLevel: string } | null;
  levels: string[];
  onModel: (provider: string, modelId: string) => void;
  onLevel: (level: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const name = choice
    ? rows.find((row) => row.provider === choice.provider && row.id === choice.modelId)?.name ?? choice.modelId
    : "选择模型";

  return (
    <div className="st-picker" ref={box}>
      <button
        className="st-model"
        onClick={() => setOpen((was) => !was)}
        disabled={disabled || rows.length === 0}
        title={choice ? `${choice.provider} / ${choice.modelId}` : "选择模型"}
      >
        <span>{name}</span>
        <span className="st-dim">{choice ? LEVEL_LABEL[choice.thinkingLevel] ?? choice.thinkingLevel : ""}</span>
        <span className="st-caret-sm">▾</span>
      </button>

      {open && (
        <div className="st-pop" role="dialog">
          <div className="st-pop-title">模型</div>
          <div className="st-pop-list">
            {rows.map((row) => {
              const active = choice?.provider === row.provider && choice?.modelId === row.id;
              return (
                <button
                  key={`${row.provider}:${row.id}`}
                  className={`st-pop-item${active ? " is-active" : ""}`}
                  onClick={() => {
                    onModel(row.provider, row.id);
                    setOpen(false);
                  }}
                >
                  <span className="st-pop-name">{row.name}</span>
                  <span className="st-pop-sub">{row.providerName}</span>
                </button>
              );
            })}
          </div>
          {levels.length > 0 && (
            <>
              <div className="st-pop-title">思考程度</div>
              <div className="st-pop-list">
                {levels.map((level) => (
                  <button
                    key={level}
                    className={`st-pop-item${choice?.thinkingLevel === level ? " is-active" : ""}`}
                    onClick={() => {
                      onLevel(level);
                      setOpen(false);
                    }}
                  >
                    <span className="st-pop-name">{LEVEL_LABEL[level] ?? level}</span>
                    <span className="st-pop-sub">{level}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
