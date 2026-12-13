import type { ReactNode } from "react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** Bundled app artwork only (for example "/genres/audiobooks.webp"). Event data is never accepted here. */
const LOCAL_ARTWORK = /^\/genres\/[a-z0-9-]+\.webp$/;

/**
 * Page header with optional wide artwork behind the text. A gradient fades over
 * the image so the copy stays readable. If the image fails, the plain gradient remains.
 */
export function PageBanner({ artwork, className, children }: { artwork?: string; className?: string; children: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const src = !failed && artwork && LOCAL_ARTWORK.test(artwork) ? artwork : undefined;
  return (
    <header className={cn("relative overflow-hidden rounded-xl p-6 sm:p-8", className)}>
      {src && (
        <>
          <img src={src} alt="" aria-hidden="true" loading="eager" decoding="async" onError={() => setFailed(true)} className="pointer-events-none absolute inset-0 size-full object-cover object-right" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/80 via-black/50 to-black/20" />
        </>
      )}
      <div className={cn("relative", src && "text-white [text-shadow:0_2px_12px_rgb(0_0_0/0.5)]")}>{children}</div>
    </header>
  );
}
