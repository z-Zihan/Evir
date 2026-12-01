/**
 * Evir-specific wrappers over the desktop's shadcn primitives. The only place that knows about
 * VS Code webview conventions: quiet icon buttons, round send button, native <select> styled
 * like Input (VS Code users expect the native dropdown; the QA drives it with selectOption).
 * Nothing here writes raw CSS — every class is a Tailwind utility shared with the desktop.
 */
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Label, Textarea } from "@/components/ui/input";
import { cn } from "@/components/ui/utils";
import type { ComponentProps } from "react";

export { Button, Checkbox, Input, Label, Textarea };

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

/** Native <select> with the Input look (keeps the platform dropdown and keyboard behaviour). */
export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-8 w-full min-w-0 cursor-pointer rounded-lg border border-border bg-surface px-2.5 py-1 text-[13px] text-foreground transition-colors select-none hover:border-border-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/25 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

/** Quiet inline variant of Select for the composer toolbar (no border until hovered). */
export function SelectInline({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-7 cursor-pointer rounded-md border border-transparent bg-transparent px-2 text-[12px] text-muted select-none hover:border-border hover:text-foreground focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

/** Caption + control, the form row used by every dialog. */
export function Field({
  caption,
  htmlFor,
  children,
  className,
}: {
  caption: string;
  htmlFor?: string | undefined;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1", className)}>
      <Label htmlFor={htmlFor} className="text-muted">
        {caption}
      </Label>
      {children}
    </div>
  );
}

/** Two-step destructive confirm: first click arms, second within 2.5 s confirms. */
export { TwoStepDelete } from "./TwoStepDelete";
