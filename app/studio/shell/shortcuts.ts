"use client";

// Studio-wide shortcuts. They live outside the shell's rail logic so a new one is one
// line, and the key matching itself is the old screen's helper — a shortcut that only
// works on some platforms is worse than none.
//
//   Ctrl + Alt + N   new session (macOS reports Option+N as a dead key; handled there)
//   ⌘/Ctrl + ,       settings
//   ⌘/Ctrl + B       the rail (handled in StudioShell, next to the rail's state)
//   ⌘/Ctrl + K       the sidebar's search (handled there, next to its input)
//
// Every one of them is ignored while a field has focus.
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { isNewSessionShortcut } from "@/hooks/useKeyboardShortcuts";

/** The home screen focuses its composer when it hears this. */
export const NEW_SESSION_EVENT = "studio:new-session";

function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function useStudioShortcuts(): void {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;

      // ⌘, — settings, as every app on both platforms does it.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === ",") {
        event.preventDefault();
        router.push("/studio/settings");
        return;
      }

      if (isNewSessionShortcut(event)) {
        event.preventDefault();
        // Already on the home screen: pushing the same URL would change nothing (and the
        // page would not re-run its focus effect), so the field is focused directly.
        if (pathname === "/studio") window.dispatchEvent(new Event(NEW_SESSION_EVENT));
        else router.push("/studio?new=1");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, pathname]);
}
