"use client";

// Switching projects lives in one place. Both the sidebar and the composer's project chip
// open this picker, and a pick becomes the window's project: the home screen (a new
// session there), never a second, parallel "new project" flow.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { DirectoryDialog } from "../ui/DirectoryDialog";
import { useToast } from "../ui/overlay";
import { useSessions } from "../data/sessions";

interface ProjectPickerValue {
  /** Open the folder picker; the chosen folder becomes this window's project. */
  open: () => void;
  /** The project the window is on, as a name and a path. */
  current: { name: string; path: string };
  /** Projects that already have sessions, newest first. */
  recent: { name: string; path: string }[];
  /** The screen knows better than storage (an open session's folder): say so. */
  setCurrent: (path: string) => void;
}

const ProjectPickerContext = createContext<ProjectPickerValue | null>(null);

export function useProjectPicker(): ProjectPickerValue {
  const value = useContext(ProjectPickerContext);
  if (!value) throw new Error("useProjectPicker must be used inside <ProjectPickerProvider>");
  return value;
}

const STORE_KEY = "lucas-studio-cwd";

function readStored(): string {
  try {
    return localStorage.getItem(STORE_KEY) ?? "";
  } catch {
    return "";
  }
}

async function validate(cwd: string): Promise<string> {
  const res = await fetch("/api/cwd/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd }),
  });
  const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
  if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.cwd ?? cwd;
}

function projectName(path: string): string {
  if (path === "") return "";
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function ProjectPickerProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { push } = useToast();
  const { rows } = useSessions();
  const [open, setOpen] = useState(false);
  // Read after mount: the server has no storage, and a stored value in the first render
  // would make the hydration mismatched for the sidebar's project chip.
  const [picked, setPicked] = useState("");
  useEffect(() => setPicked(readStored()), []);

  const recent = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      const root = row.projectRoot?.trim();
      if (!root) continue;
      const key = root.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
      if (!seen.has(key)) seen.set(key, root);
    }
    return [...seen.values()].slice(0, 8).map((path) => ({ name: projectName(path), path }));
  }, [rows]);

  const openPicker = useCallback(() => setOpen(true), []);
  const setCurrent = useCallback((path: string) => {
    setPicked((was) => (was === path ? was : path));
    try {
      localStorage.setItem(STORE_KEY, path);
    } catch {
      /* a blocked store only costs the preference */
    }
  }, []);

  const value = useMemo<ProjectPickerValue>(
    () => ({ open: openPicker, current: { name: projectName(picked), path: picked }, recent, setCurrent }),
    [openPicker, picked, recent, setCurrent],
  );

  return (
    <ProjectPickerContext.Provider value={value}>
      {children}
      <DirectoryDialog
        open={open}
        initialPath={picked}
        recent={recent}
        onClose={() => setOpen(false)}
        onSelect={(path) => {
          void (async () => {
            try {
              const resolved = await validate(path);
              setCurrent(resolved);
              // Same destination either way: a new session in that project.
              router.push(`/studio?cwd=${encodeURIComponent(resolved)}&new=1`);
            } catch (cause) {
              push(cause instanceof Error ? cause.message : String(cause), { kind: "error" });
            }
          })();
        }}
      />
    </ProjectPickerContext.Provider>
  );
}
