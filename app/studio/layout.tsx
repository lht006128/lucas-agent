"use client";

// The studio's frame: theme-aware styles, the session catalog, toasts, and the shell.
import type { ReactNode } from "react";
import { SessionsProvider } from "./data/sessions";
import { StudioShell } from "./shell/StudioShell";
import { ProjectPickerProvider } from "./shell/project-picker";
import { ToastProvider } from "./ui/overlay";
import { I18nProvider } from "@/hooks/useI18n";
import "./studio.css";
import "./studio-chat.css";
import "./studio-settings.css";
import "./studio-panel.css";

export default function StudioLayout({ children }: { children: ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>
        <SessionsProvider>
          <ProjectPickerProvider>
            <StudioShell>{children}</StudioShell>
          </ProjectPickerProvider>
        </SessionsProvider>
      </ToastProvider>
    </I18nProvider>
  );
}
