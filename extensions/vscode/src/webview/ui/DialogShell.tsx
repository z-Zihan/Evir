import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "./primitives";

/** Opens a dialog by id (the header / composer call this). Exported for the QA harness too. */
export function openDialog(id: string): void {
  const dialog = document.getElementById(id) as HTMLDialogElement | null;
  if (dialog && !dialog.open) dialog.showModal();
}

export function DialogShell({
  id,
  closeId,
  titleId,
  title,
  onClose,
  children,
  wide,
}: {
  id: string;
  closeId: string;
  titleId: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <dialog
      id={id}
      aria-labelledby={titleId}
      className={
        wide
          ? "w-[min(520px,calc(100vw-24px))] rounded-lg border border-border bg-surface-elevated p-0 text-foreground shadow-2xl backdrop:bg-black/35"
          : "w-[min(440px,calc(100vw-24px))] rounded-lg border border-border bg-surface-elevated p-0 text-foreground shadow-2xl backdrop:bg-black/35"
      }
    >
      <div className="flex items-center justify-between border-b border-border py-2.5 pl-4 pr-2.5 text-[13px] font-semibold">
        <span id={titleId}>{title}</span>
        <Button
          id={closeId}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close"
          title="Close"
          onClick={onClose}
          className="text-muted hover:text-foreground"
        >
          <X className="size-4" />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
