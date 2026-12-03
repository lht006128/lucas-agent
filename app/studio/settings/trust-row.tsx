"use client";

// Settings › trust, for the sections that depend on it. A project folder that declares
// its own MCP servers, extensions or skills is not used until it is trusted, so every
// section that reads project resources needs the same row and the same request.
import { useCallback, useEffect, useState } from "react";
import type { ProjectTrustStatus } from "@/lib/api-types";
import { useToast } from "../ui/overlay";

export type { ProjectTrustStatus };

/** The two refusals a trust decision actually produces, in the user's language. */
const REFUSAL: Record<string, string> = {
  "session-busy": "这个项目有会话正在运行，等它结束再信任。",
  "trust-not-required": "这个项目没有需要信任的内容。",
};

interface TrustState {
  status: ProjectTrustStatus | null;
  error: string;
  reload: () => void;
}

/** `GET /api/project-trust`, shared by the sections that show the row. */
export function useProjectTrust(cwd: string): TrustState {
  const [status, setStatus] = useState<ProjectTrustStatus | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (cwd === "") {
      setStatus(null);
      setError("");
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/project-trust?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as ProjectTrustStatus & { error?: string };
        if (cancelled) return;
        if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
        setStatus(body);
        setError("");
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd, tick]);

  return { status, error, reload: useCallback(() => setTick((was) => was + 1), []) };
}

export function TrustRow({
  cwd,
  status,
  error,
  onChanged,
}: {
  cwd: string;
  status: ProjectTrustStatus | null;
  /** Why the status could not be read, if it could not. */
  error?: string;
  onChanged: () => void;
}) {
  const { push } = useToast();
  const [busy, setBusy] = useState(false);

  if (error !== undefined && error !== "") {
    return (
      <div className="s-settings-list-row" data-role="project-trust">
        <div className="s-setting-text">
          <div className="s-label">读不到这个项目的信任状态</div>
          {/* The route's own words first: a locked trust.json reads differently from a
              folder the allow-list refuses, and guessing which one it is helps nobody. */}
          <div className="s-hint">{error}</div>
        </div>
      </div>
    );
  }

  // Nothing to decide, or already decided.
  if (!status || status.requiresTrust !== true || status.trusted === true) return null;

  const trust = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      if (!res.ok || body.error) {
        throw new Error((body.reason && REFUSAL[body.reason]) || body.error || `HTTP ${res.status}`);
      }
      push("已信任这个项目");
      onChanged();
    } catch (cause) {
      push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
    } finally {
      setBusy(false);
    }
  };

  // `decisionPath` is set for an exact decision on this folder too; only an inherited
  // one is a statement about a subtree that excludes this folder.
  const inheritedNo = status.inherited === true && status.decision === false && status.decisionPath !== undefined;

  return (
    <div className="s-settings-list-row" data-role="project-trust" style={{ alignItems: "flex-start" }}>
      <div className="s-setting-text">
        <div className="s-label">这个项目还没有被信任</div>
        <div className="s-hint">
          它声明了自己的 MCP 服务器与扩展，只有信任之后才会连上，也才能往里写配置。
          {inheritedNo ? `（${status.decisionPath} 的信任范围不含这里）` : ""}
        </div>
      </div>
      <button type="button" className="s-chip-btn" disabled={busy} onClick={() => void trust()}>
        {busy ? "信任中…" : "信任此项目"}
      </button>
    </div>
  );
}
