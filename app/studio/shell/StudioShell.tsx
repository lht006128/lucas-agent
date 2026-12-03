"use client";

// The window: a rail that can be resized, hidden, or slid in as a drawer, and the pane
// the page fills. Everything the two screens share lives here, so a page never has to
// know how the rail is sized.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { TitleBar } from "./TitleBar";
import { useStudioShortcuts } from "./shortcuts";
import { PanelLeftIcon } from "../ui/icons";
import { IconButton } from "../ui/controls";

const WIDTH_KEY = "lucas-studio-rail-width";
const HIDDEN_KEY = "lucas-studio-rail-hidden";
const NARROW = 860;
const MIN_W = 208;
const MAX_W = 420;

interface ShellValue {
  railHidden: boolean;
  toggleRail: () => void;
  /** Show the rail without toggling: a drawer that is already open stays open. */
  ensureRailVisible: () => void;
}

const ShellContext = createContext<ShellValue>({ railHidden: false, toggleRail: () => {}, ensureRailVisible: () => {} });

export function useShell(): ShellValue {
  return useContext(ShellContext);
}

function readWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(raw) && raw >= MIN_W && raw <= MAX_W ? raw : 264;
  } catch {
    return 264;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* a blocked store only costs the preference */
  }
}

export function StudioShell({ children }: { children: ReactNode }) {
  const [width, setWidth] = useState(264);
  const [railHidden, setRailHidden] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  /** Where inside the rail's edge the drag started, so the first move does not snap it. */
  const grabOffsetRef = useRef(0);
  /** The width the user last chose, for the write on pointerup. */
  const widthRef = useRef(264);
  const [narrow, setNarrow] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useStudioShortcuts();

  // Read the stored geometry after mount: the server has no access to it, and a
  // mismatched first paint would shift the whole window.
  useEffect(() => {
    const stored = readWidth();
    widthRef.current = stored;
    setWidth(stored);
    try {
      setRailHidden(localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      /* a blocked store only costs the preference */
    }
    setHydrated(true);
  }, []);

  // Persist after the stored value has been adopted, never before: an early write would
  // overwrite the preference the read above is about to restore.
  useEffect(() => {
    if (!hydrated) return;
    store(HIDDEN_KEY, railHidden ? "1" : "0");
  }, [railHidden, hydrated]);

  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth <= NARROW;
      setNarrow(next);
      // A drawer left open while the window widens becomes an in-flow grid child.
      if (!next) setDrawer(false);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const toggleRail = useCallback(() => {
    if (window.innerWidth <= NARROW) {
      setDrawer((was) => !was);
      return;
    }
    setRailHidden((was) => !was);
  }, []);

  const ensureRailVisible = useCallback(() => {
    if (window.innerWidth <= NARROW) {
      setDrawer(true);
      return;
    }
    setRailHidden(false);
  }, []);

  const commitWidth = useCallback((next: number) => {
    const clamped = Math.max(MIN_W, Math.min(MAX_W, next));
    widthRef.current = clamped;
    setWidth(clamped);
    store(WIDTH_KEY, String(clamped));
  }, []);

  // Dragging the rail's edge. Pointer capture keeps the drag alive when the cursor
  // leaves the 6px strip, and pointercancel closes it if the browser takes the pointer.
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      if (!draggingRef.current) return;
      // The grab offset matters: the strip is 6px wide and starts a few px from the
      // rail's edge, so taking clientX alone would snap the rail on the first move.
                    const next = Math.max(MIN_W, Math.min(MAX_W, event.clientX - grabOffsetRef.current));
      widthRef.current = next;
      setWidth(next);
    };
    const end = () => {
      draggingRef.current = false;
      setDragging(false);
      // Persisted here, outside the state updater: an updater must stay pure.
      store(WIDTH_KEY, String(widthRef.current));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  // Esc closes the drawer before it reaches anything else: a dialog on top of it keeps
  // its own Escape, so this runs in the capture phase and only while a drawer is open.
  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      // Something modal is in front of the drawer: its Escape must win.
      if (document.querySelector(".s-dialog-backdrop, .s-pop")) return;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      event.stopPropagation();
      setDrawer(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawer]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest("input, textarea, [contenteditable='true']"));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        // ⌘B belongs to the field being edited while one has focus.
        if (typing) return;
        event.preventDefault();
        toggleRail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleRail]);

  return (
    <ShellContext.Provider value={{ railHidden, toggleRail, ensureRailVisible }}>
      <div
        className="st-root"
        data-rail={railHidden ? "hidden" : undefined}
        data-drawer={drawer ? "open" : undefined}
        data-narrow={narrow ? "true" : undefined}
        style={{ ["--s-rail-w" as string]: railHidden || (narrow && !drawer) ? "0px" : `${width}px`, ["--s-drawer-w" as string]: `${width}px` }}
      >
        {/* The desktop shell is frameless: this bar is the window's drag region and its
            controls. In a browser it renders nothing and takes no space. */}
        <TitleBar title="LUCAS" />
        <div className="st-body">
        {/* A hidden rail must leave the tab order, or Tab walks into off-screen buttons. */}
        <aside className="s-rail" inert={narrow ? !drawer : railHidden}>
          <Sidebar onNavigate={() => setDrawer(false)} />
          <div
            className="s-rail-resize"
            data-dragging={dragging ? "true" : undefined}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧栏宽度"
            aria-valuemin={MIN_W}
            aria-valuemax={MAX_W}
            aria-valuenow={width}
            tabIndex={0}
            onPointerDown={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
              grabOffsetRef.current = event.clientX - widthRef.current;
              draggingRef.current = true;
              setDragging(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                commitWidth(width - 16);
              }
              if (event.key === "ArrowRight") {
                event.preventDefault();
                commitWidth(width + 16);
              }
            }}
          />
        </aside>
        {drawer && <div className="s-scrim" onClick={() => setDrawer(false)} />}
        <div className="s-main">{children}</div>
        </div>
      </div>
    </ShellContext.Provider>
  );
}

/** The bar at the top of the pane: the rail toggle, the title, and the page's actions. */
export function PageHeader({
  title,
  meta,
  actions,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  const { toggleRail } = useShell();
  return (
    <header className="s-topbar">
      <IconButton label="侧栏（⌘B）" onClick={toggleRail}>
        <PanelLeftIcon size={15} />
      </IconButton>
      <div className="s-topbar-title">
        <span className="s-topbar-name">{title}</span>
        {meta !== undefined && <span className="s-topbar-meta">{meta}</span>}
      </div>
      {actions}
    </header>
  );
}
