"use client";

// The studio's controls. They exist so every clickable thing on this screen has the
// same four states (rest / hover / active / disabled), the same height and the same
// focus ring — the reason the old screen's buttons read as decoration.
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "default" | "primary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

export function Button({
  variant = "default",
  size = "md",
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button type="button" className={`s-btn ${className}`.trim()} data-variant={variant} data-size={size} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({
  label,
  size,
  active,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: "sm" | "md"; active?: boolean }) {
  return (
    <button
      type="button"
      className={`s-icon-btn ${className}`.trim()}
      title={label}
      aria-label={label}
      data-size={size === "sm" ? "sm" : undefined}
      data-active={active ? "true" : undefined}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="s-switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div className="s-seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return <span className={`s-spinner ${className}`.trim()} aria-hidden />;
}

/** One labelled row of a settings page: title and hint on the left, the control on the right. */
export function SettingRow({ title, hint, children, align = "center" }: { title: string; hint?: ReactNode; children?: ReactNode; align?: "center" | "start" }) {
  return (
    <div className="s-setting-row" data-align={align}>
      <div className="s-setting-text">
        <div className="s-label">{title}</div>
        {hint !== undefined && <div className="s-hint">{hint}</div>}
      </div>
      {children !== undefined && <div className="s-setting-control">{children}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="s-kbd">{children}</kbd>;
}
