import React from "react";
import { cn } from "../../lib/cn";
import { Switch } from "../ui/Switch";

export interface SettingsPageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const SettingsPageHeader: React.FC<SettingsPageHeaderProps> = ({
  title,
  description,
  action,
  className,
}) => (
  <header
    className={cn(
      "flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-[var(--dc-border)] pb-4",
      className,
    )}
  >
    <div className="min-w-0 flex-1">
      <h1 className="text-[21px] font-semibold leading-tight tracking-[-0.015em] text-[var(--dc-text)]">
        {title}
      </h1>
      {description ? (
        <p className="mt-1.5 max-w-[70ch] text-[13px] leading-5 text-[var(--dc-muted)]">{description}</p>
      ) : null}
    </div>
    {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
  </header>
);

export interface SettingsSectionProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

export const SettingsSection: React.FC<SettingsSectionProps> = ({
  title,
  description,
  action,
  className,
  children,
}) => (
  <section className={cn("mt-7", className)}>
    <div className="mb-2 flex items-end justify-between gap-3 px-0.5">
      <div className="min-w-0">
        <h2 className="text-[13px] font-semibold leading-5 text-[var(--dc-text-2)]">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-[12px] leading-[1.5] text-[var(--dc-muted)]">{description}</p>
        ) : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
    {children}
  </section>
);

export interface SettingsGroupProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
}

/**
 * Grouped settings card with hairline row dividers.
 * Intentionally avoids `overflow-hidden` so dropdown menus inside rows are never clipped.
 */
export const SettingsGroup: React.FC<SettingsGroupProps> = ({
  title,
  description,
  action,
  className,
  children,
  ...rest
}) => (
  <div
    {...rest}
    className={cn(
      "rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-card)] divide-y divide-[var(--dc-border)]",
      className,
    )}
  >
    {title || action ? (
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0">
          {title ? (
            <div className="text-[13px] font-semibold leading-5 text-[var(--dc-text)]">{title}</div>
          ) : null}
          {description ? (
            <p className="mt-0.5 text-[12px] leading-[1.5] text-[var(--dc-muted)]">{description}</p>
          ) : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
    ) : null}
    {children}
  </div>
);

export interface SettingsRowProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  layout?: "inline" | "stack";
  footer?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

export const SettingsRow: React.FC<SettingsRowProps> = ({
  title,
  description,
  layout = "inline",
  footer,
  className,
  children,
}) => (
  <div className={cn("px-4 py-3.5", className)}>
    <div
      className={cn(
        layout === "stack"
          ? "flex flex-col gap-2.5"
          : "flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium leading-5 text-[var(--dc-text)]">{title}</div>
        {description ? (
          <div className="mt-0.5 text-[12px] leading-[1.5] text-[var(--dc-muted)]">{description}</div>
        ) : null}
      </div>
      {children ? (
        <div className={cn("shrink-0", layout === "stack" && "w-full")}>{children}</div>
      ) : null}
    </div>
    {footer ? <div className="mt-2.5">{footer}</div> : null}
  </div>
);

export interface SettingsSwitchRowProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export const SettingsSwitchRow: React.FC<SettingsSwitchRowProps> = ({
  title,
  description,
  checked,
  onChange,
  disabled,
  className,
}) => (
  <SettingsRow title={title} description={description} className={className}>
    <Switch checked={checked} onChange={onChange} disabled={disabled} />
  </SettingsRow>
);

export const SettingsBlock: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  children,
  ...rest
}) => (
  <div {...rest} className={cn("px-4 py-3.5", className)}>
    {children}
  </div>
);
