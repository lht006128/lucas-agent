"use client";

// Popovers, menus, dialogs and toasts. One positioning routine serves all of them so a
// menu opened at the bottom of the sidebar flips up instead of running off screen.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@/components/SidebarIcons";
import { Button } from "./controls";

type Align = "start" | "end";

interface PopoverProps {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  align?: Align;
  /** Preferred side; it flips when there is no room. */
  side?: "bottom" | "top";
  children: ReactNode;
  width?: number;
  className?: string;
}

export function Popover({ anchor, open, onClose, align = "start", side = "bottom", children, width, className = "" }: PopoverProps) {
  // `useLayoutEffect` on the server only warns and does nothing: the measuring is client
  // work, so the server pass uses `useEffect`.
  const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
  const box = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  const place = useCallback(() => {
    const target = anchor.current;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const node = box.current;
    const w = width ?? node?.offsetWidth ?? 200;
    const gap = 6;
    const margin = 8;
    let left = align === "end" ? rect.right - w : rect.left;
    left = Math.max(margin, Math.min(left, viewportW - w - margin));

    // Room on each side decides the side, and the height is capped by that room: a
    // panel taller than the space below it would otherwise run off the screen.
    const below = viewportH - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const prefer = side;
    const useAbove = prefer === "top" ? above >= Math.min(below, 240) : below < Math.min(above, 240);
    // The floor keeps a tiny panel usable; the ceiling keeps it on screen either way.
    const maxHeight = Math.min(Math.max(120, useAbove ? above : below), viewportH - margin * 2, viewportH * 0.6);
    // `scrollHeight` is the panel's natural height; `offsetHeight` would report the height
    // the previous inline `maxHeight` already clamped it to.
    const natural = node ? Math.max(node.scrollHeight, node.offsetHeight) : 0;
    const measured = Math.min(natural, maxHeight);
    const rawTop = useAbove ? rect.top - gap - measured : rect.bottom + gap;
    // The ceiling uses the panel's own height, not the room: clamping by the room would
    // yank a short panel to the far edge of the viewport.
    const ceiling = Math.max(margin, viewportH - margin - measured);
    const top = Math.min(Math.max(margin, rawTop), ceiling);
    setPos({ left, top, maxHeight });
  }, [anchor, align, side, width]);

  // A client component is still server-rendered; measuring can wait for the effect there.
  useIsoLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    place();
  }, [open, place, children]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const node = box.current;
      if (!node) return;
      if (node.contains(event.target as Node)) return;
      if (anchor.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const onScrollOrResize = () => place();
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, onClose, anchor, place]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={box}
      className={`s-pop s-layer ${className}`.trim()}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        maxHeight: pos?.maxHeight,
        ...(width ? { width } : {}),
        visibility: pos ? "visible" : "hidden",
      }}
      role="presentation"
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItemSpec {
  id: string;
  label: string;
  icon?: ReactNode;
  keyHint?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A heading above this group of items. */
  title?: string;
  separatorBefore?: boolean;
  onSelect?: () => void;
}

export function Menu({
  items,
  onClose,
  ...popover
}: Omit<PopoverProps, "children"> & { items: MenuItemSpec[]; onClose: () => void }) {
  // The hints a menu shows are real shortcuts: while it is open, the letter runs the item.
  // Never while a field has focus — the search box can stay focused under an open menu,
  // and then a typed letter must be a letter, not a command.
  useEffect(() => {
    if (!popover.open) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.length !== 1) return;
      const wanted = event.key.toLowerCase();
      const item = items.find((candidate) => candidate.keyHint?.toLowerCase() === wanted);
      if (!item || item.disabled) return;
      event.preventDefault();
      item.onSelect?.();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [items, onClose, popover.open]);

  return (
    <Popover {...popover} onClose={onClose}>
      {items.map((item) => (
        <div key={item.id}>
          {item.separatorBefore && <div className="s-menu-sep" />}
          {item.title && <div className="s-menu-title">{item.title}</div>}
          <button
            type="button"
            className="s-menu-item"
            data-danger={item.danger ? "true" : undefined}
            disabled={item.disabled}
            onClick={() => {
              item.onSelect?.();
              onClose();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.keyHint && <span className="s-menu-key">{item.keyHint}</span>}
          </button>
        </div>
      ))}
    </Popover>
  );
}

export function Dialog({
  open,
  title,
  children,
  onClose,
  footer,
  width,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  /** A wider dialog for forms with labelled inputs; 460px otherwise. */
  width?: number;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !mounted) return null;
  return createPortal(
    <div className="s-dialog-backdrop s-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="s-dialog" role="dialog" aria-modal aria-label={title} style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}>
        <h2 className="s-dialog-title">{title}</h2>
        {children !== undefined && <div className="s-dialog-body">{children}</div>}
        <div className="s-dialog-actions">{footer ?? <Button onClick={onClose}>关闭</Button>}</div>
      </div>
    </div>,
    document.body,
  );
}

/** A dialog that asks before doing something it cannot undo. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "确定",
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}

/* ── toasts ───────────────────────────────────────────────────────────── */

type ToastItem = { id: number; text: string; kind: "info" | "error"; action?: { label: string; onSelect: () => void } };

const ToastContext = createContext<{
  push: (
    text: string,
    options?: { kind?: "info" | "error"; action?: ToastItem["action"]; /** Keeps a message with an action on screen as long as the action is valid. */ ttlMs?: number },
  ) => void;
}>({
  push: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [mounted, setMounted] = useState(false);
  const seq = useRef(0);

  useEffect(() => setMounted(true), []);

  const push = useCallback(
    (text: string, options?: { kind?: "info" | "error"; action?: ToastItem["action"]; ttlMs?: number }) => {
      const id = ++seq.current;
      setItems((was) => [...was, { id, text, kind: options?.kind ?? "info", action: options?.action }]);
      // Errors stay longer than confirmations; a message carrying an action stays as long
      // as the action is still valid, or the button would vanish before it can be used.
      const ttl = options?.ttlMs ?? (options?.kind === "error" ? 9000 : 4500);
      window.setTimeout(() => setItems((was) => was.filter((item) => item.id !== id)), ttl);
    },
    [],
  );

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {mounted &&
        createPortal(
          <div className="s-toasts s-layer" aria-live="polite">
            {items.map((item) => (
              <div key={item.id} className="s-toast" data-kind={item.kind}>
                <span>{item.text}</span>
                {item.action && (
                  <Button size="sm" variant="ghost" onClick={item.action.onSelect}>
                    {item.action.label}
                  </Button>
                )}
                <button
                  type="button"
                  className="s-icon-btn"
                  data-size="sm"
                  aria-label="关闭提示"
                  onClick={() => setItems((was) => was.filter((other) => other.id !== item.id))}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  );
}
