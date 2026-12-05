import { useEffect, useMemo, useRef } from "react";
import { activeLyricIndex, formatLyricTime, type ParsedLyrics } from "@/lib/lyrics";
import { cn } from "@/lib/utils";

interface SyncedLyricsProps {
  lyrics: ParsedLyrics;
  /** Current playback position in seconds. Only used for synced lyrics. */
  position: number;
  /** Seek the player to a line's start time. */
  onSeek?: (seconds: number) => void;
  /** Whether seeking by clicking a line is available. */
  canSeek?: boolean;
  /** Text colour theme; the listening room is dark, the track page follows the app theme. */
  tone?: "light" | "dark";
  className?: string;
}

/**
 * Lyrics display. Synced lines highlight with playback and scroll into view; plain lyrics render as text.
 * Lines are rendered as text nodes only, so event-sourced content is never interpreted as markup.
 */
export function SyncedLyrics({ lyrics, position, onSeek, canSeek = false, tone = "light", className }: SyncedLyricsProps) {
  const activeIndex = useMemo(() => (lyrics.synced ? activeLyricIndex(lyrics.lines, position) : -1), [lyrics, position]);
  const activeRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (activeIndex < 0 || !activeRef.current) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    activeRef.current.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }, [activeIndex]);

  if (!lyrics.lines.length) return null;
  const dark = tone === "dark";

  if (!lyrics.synced) {
    return (
      <div className={cn("whitespace-pre-line text-base leading-relaxed", dark ? "text-white/80" : "text-foreground/90", className)} aria-label="Lyrics">
        {lyrics.lines.map((line, index) => (
          <p key={index} className={line.text ? undefined : "h-4"}>{line.text}</p>
        ))}
      </div>
    );
  }

  return (
    <ol aria-label="Synced lyrics" className={cn("space-y-2 text-base leading-relaxed", className)}>
      {lyrics.lines.map((line, index) => {
        const active = index === activeIndex;
        const past = activeIndex >= 0 && index < activeIndex;
        const label = `${formatLyricTime(line.time)} ${line.text}`;
        const base = cn(
          "block w-full rounded-lg px-3 py-1.5 text-left transition-colors motion-reduce:transition-none",
          dark ? "text-white/55" : "text-muted-foreground",
          past && (dark ? "text-white/70" : "text-foreground/70"),
          active && (dark ? "bg-white/10 font-semibold text-white" : "bg-primary/10 font-semibold text-foreground"),
          canSeek && onSeek && (dark ? "hover:text-white focus-visible:outline-2 focus-visible:outline-green-300" : "hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"),
        );
        return (
          <li key={`${line.time}-${index}`} ref={active ? activeRef : undefined} aria-current={active ? "true" : undefined}>
            {canSeek && onSeek && line.time !== undefined ? (
              <button type="button" className={base} onClick={() => onSeek(line.time ?? 0)} aria-label={label}>
                {line.text}
              </button>
            ) : (
              <p className={base}>{line.text}</p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
