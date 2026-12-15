import { useEffect, useState } from "react";
import { Moon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { usePlayer } from "@/hooks/usePlayer";
import { cn } from "@/lib/utils";

export function AudiobookControls() {
  const { audiobookSpeed, setAudiobookSpeed, sleepTimer, setSleepTimer, videoActive } = usePlayer();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (sleepTimer?.type !== "deadline") return;
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 10_000);
    return () => window.clearInterval(interval);
  }, [sleepTimer]);
  const remaining = sleepTimer?.type === "deadline" ? Math.max(1, Math.ceil((sleepTimer.endsAt - now) / 60_000)) : 0;
  const timerStatus = sleepTimer?.type === "chapter" ? "End of chapter" : sleepTimer ? `${remaining} min remaining` : "Off";

  return <div className="flex shrink-0 items-center gap-0.5">
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" disabled={videoActive} aria-label={`Sleep timer: ${timerStatus}`} title={`Sleep timer: ${timerStatus}`} className={cn("size-8 rounded-full", sleepTimer ? "text-primary" : "text-muted-foreground")}><Moon className="size-4" />{sleepTimer && <span className="absolute mt-5 ml-5 size-1.5 rounded-full bg-primary" />}</Button></DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-48">
        <DropdownMenuLabel>Sleep timer</DropdownMenuLabel>
        <p className="px-2 pb-2 text-xs text-muted-foreground">{sleepTimer ? timerStatus : "Pause after…"}</p>
        {[15, 30, 45, 60].map(minutes => <DropdownMenuItem key={minutes} onSelect={() => setSleepTimer(minutes)}>{minutes} minutes</DropdownMenuItem>)}
        <DropdownMenuItem onSelect={() => setSleepTimer("chapter")}>End of chapter</DropdownMenuItem>
        {sleepTimer && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setSleepTimer(null)}>Turn timer off</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><Button variant="ghost" disabled={videoActive} aria-label={`Audiobook playback speed: ${audiobookSpeed}×`} title="Audiobook playback speed" className="h-8 min-w-9 rounded-full px-1 text-xs font-semibold tabular-nums text-muted-foreground">{audiobookSpeed}×</Button></DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-44">
        <DropdownMenuLabel>Playback speed</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(audiobookSpeed)} onValueChange={value => setAudiobookSpeed(Number(value))}>
          {[0.75, 1, 1.25, 1.5, 1.75, 2].map(speed => <DropdownMenuRadioItem key={speed} value={String(speed)}>{speed}×{speed === 1 ? " (Normal)" : ""}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}
