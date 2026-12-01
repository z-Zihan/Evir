import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/utils";

/** Click once to arm, click again within 2.5 s to confirm (same as the HTML version). */
export function TwoStepDelete({
  title,
  onConfirm,
  className,
}: {
  title: string;
  onConfirm: () => void;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 2500);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={title}
      aria-label={title}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      className={cn("text-muted hover:text-foreground", armed && "text-warning", className)}
    >
      {armed ? "?" : <Trash2 className="size-3" />}
    </Button>
  );
}
