"use client";

// The window's title bar, drawn by the page because the shell is frameless. It is a
// drag strip with the three controls at the right; in a browser there is no window to
// control, so nothing renders and the layout does not reserve the space.
import { useEffect, useState } from "react";

interface LucasWindow {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
  isElectron: boolean;
}

declare global {
  interface Window {
    lucasWindow?: LucasWindow;
  }
}

// `-webkit-app-region` is non-standard: JS `getComputedStyle` does not expose it, so it
// is asserted through CDP's computed style instead (scripts/check-desktop.mjs).
export function TitleBar({ title }: { title?: string }) {
  const [api, setApi] = useState<LucasWindow | null>(null);
  const [maximized, setMaximized] = useState(false);

  // The preload script is present only in the desktop shell; reading it in an effect
  // keeps the server render and the browser identical.
  useEffect(() => {
    const bridge = window.lucasWindow;
    if (!bridge?.isElectron) return;
    setApi(bridge);
    return bridge.onMaximizedChange(setMaximized);
  }, []);

  // The preload is the only marker of the desktop shell; in a browser there is nothing
  // to control, so nothing is drawn and the page keeps its full height.
  if (api === null) return null;

  // No double-click handler here: whether a `-webkit-app-region: drag` strip reports a
  // double click differs between Electron versions and platforms, so the bar does not
  // rely on it. The maximize button is the way.
  return (
    <div className="s-titlebar">
      <span className="s-titlebar-name">{title ?? ""}</span>
      <div className="s-titlebar-controls">
        <button type="button" className="s-winctl" aria-label="最小化" title="最小化" onClick={() => api?.minimize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 5h6" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button
          type="button"
          className="s-winctl"
          aria-label={maximized ? "还原" : "最大化"}
          title={maximized ? "还原" : "最大化"}
          onClick={() => api?.toggleMaximize()}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <rect x="2.5" y="3.5" width="4.5" height="4.5" fill="none" stroke="currentColor" strokeWidth="1" />
              <path d="M4 3.5V2.5h4v4H7" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <rect x="2.5" y="2.5" width="5" height="5" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>
        <button type="button" className="s-winctl s-winctl-close" aria-label="关闭" title="关闭" onClick={() => api?.close()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
      </div>
    </div>
  );
}
