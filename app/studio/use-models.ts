"use client";

// The model catalogue and the operator's choice of model + thinking level, shared by the
// two studio screens. The choice survives a reload; the server remains the source of
// truth for what exists.
import { useCallback, useEffect, useMemo, useState } from "react";

export type ModelRow = {
  id: string;
  name: string;
  provider: string;
  providerName: string;
};

export type Choice = { provider: string; modelId: string; thinkingLevel: string };

const STORE_KEY = "lucas-studio-model";

/** The levels the server accepts on a prompt command. */
const VALID_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function readStored(): Partial<Choice> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Choice>;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export function useModels(cwd: string, scopeAll = false) {
  const [rows, setRows] = useState<ModelRow[]>([]);
  const [levels, setLevels] = useState<Record<string, string[]>>({});
  const [choice, setChoice] = useState<Choice | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (cwd === "") {
      setRows([]);
      setLevels({});
      setChoice(null);
      setError("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const params = new URLSearchParams();
        if (scopeAll) params.set("scope", "all");
        params.set("cwd", cwd);
        const res = await fetch(`/api/models?${params.toString()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`models: HTTP ${res.status}`);
        const body = (await res.json()) as {
          modelList?: ModelRow[];
          thinkingLevels?: Record<string, string[]>;
          defaultModel?: { provider?: string; modelId?: string } | null;
          defaultThinkingLevel?: string;
          modelError?: string;
        };
        if (cancelled) return;
        const list = Array.isArray(body.modelList) ? body.modelList : [];
        setRows(list);
        setLevels(body.thinkingLevels ?? {});
        if (list.length === 0) {
          // The route answers 200 with an empty list when the runtime failed; say why
          // rather than pretending there is nothing to choose.
          setChoice(null);
          setError(body.modelError ?? "没有可用模型：先在设置里配置一个 provider");
          return;
        }
        const stored = readStored();
        const storedOk = list.some((row) => row.provider === stored.provider && row.id === stored.modelId);
        const fallback = body.defaultModel?.provider && body.defaultModel?.modelId
          ? { provider: body.defaultModel.provider, modelId: body.defaultModel.modelId }
          : { provider: list[0].provider, modelId: list[0].id };
        const pick = storedOk
          ? { provider: stored.provider as string, modelId: stored.modelId as string }
          : fallback;
        const key = `${pick.provider}:${pick.modelId}`;
        const available = body.thinkingLevels?.[key] ?? [];
        // A level the model does not offer is dropped; the server keeps its own default
        // when nothing is chosen, so an empty list stays empty.
        const wanted = stored.thinkingLevel && available.includes(stored.thinkingLevel)
          ? stored.thinkingLevel
          : body.defaultThinkingLevel && available.includes(body.defaultThinkingLevel)
            ? body.defaultThinkingLevel
            : undefined;
        const level = wanted && VALID_LEVELS.has(wanted) ? wanted : "";
        setChoice({ ...pick, thinkingLevel: level });
      } catch (cause) {
        if (cancelled) return;
        // A failed load must not leave the previous directory's choice on screen: the
        // picker would offer a model that belongs to another project.
        setRows([]);
        setLevels({});
        setChoice(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd, scopeAll]);

  const remember = useCallback((next: Choice) => {
    setChoice(next);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(next));
    } catch {
      /* a blocked store only costs the preference */
    }
  }, []);

  const currentLevels = useMemo(
    () => (choice ? levels[`${choice.provider}:${choice.modelId}`] ?? [] : []),
    [choice, levels],
  );

  /** The level list of a specific model, for a picker that shows another one as active. */
  const levelsFor = useCallback(
    (provider: string, modelId: string) => levels[`${provider}:${modelId}`] ?? [],
    [levels],
  );

  const selectModel = useCallback((provider: string, modelId: string) => {
    if (!choice) return;
    const available = levels[`${provider}:${modelId}`] ?? [];
    // Keep the thinking level only if the new model offers it; otherwise let the
    // server decide.
    const level = available.includes(choice.thinkingLevel) ? choice.thinkingLevel : "";
    remember({ provider, modelId, thinkingLevel: level });
  }, [choice, levels, remember]);

  const selectLevel = useCallback((thinkingLevel: string) => {
    if (!choice) return;
    remember({ ...choice, thinkingLevel });
  }, [choice, remember]);

  return { rows, levels: currentLevels, levelsFor, choice, selectModel, selectLevel, remember, loading, error };
}
