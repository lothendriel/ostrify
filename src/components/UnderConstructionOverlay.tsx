import { Construction } from "lucide-react";
import { cn } from "@/lib/utils";

interface UnderConstructionOverlayProps {
  description: string;
  className?: string;
}

/** Covers a positioned panel with a prominent under-construction notice. */
export function UnderConstructionOverlay({ description, className }: UnderConstructionOverlayProps) {
  return (
    <div
      role="status"
      aria-label={`Under construction: ${description}`}
      className={cn(
        "absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] border border-dashed border-primary/40 bg-background/90 p-5 text-center backdrop-blur-sm sm:p-8",
        className,
      )}
    >
      <div className="max-w-md space-y-3">
        <p className="flex items-center justify-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
          <Construction className="size-7 shrink-0 text-primary sm:size-8" aria-hidden="true" />
          Under construction
        </p>
        <p className="text-sm text-muted-foreground sm:text-base">{description}</p>
      </div>
    </div>
  );
}
