/**
 * Evir-specific wrappers over the desktop's shadcn primitives: the only place that knows about
 * VS Code conventions (quiet icon buttons, round send button, webview-safe focus).
 */
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/utils";
import type { ComponentProps } from "react";

/** Quiet icon button for the header row (history / new / rename / delete / settings). */
export function IconButton({
  className,
  label,
  ...props
}: ComponentProps<"button"> & { label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={cn("text-muted hover:text-foreground", className)}
      {...props}
    />
  );
}

/** Round filled icon button for the composer (send). */
export function SendButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <Button
      type="button"
      variant="primary"
      size="icon-sm"
      className={cn("rounded-full", className)}
      {...props}
    />
  );
}
