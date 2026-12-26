import { useState } from "react";
import { Play, Pause, Shuffle, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { Track } from "@/lib/music";
import { usePlayer } from "@/hooks/usePlayer";
import { useAccentColor } from "@/hooks/useAccentColor";
import { sanitizeUrl } from "@/lib/sanitize";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";
import { QueueCollectionActions } from "@/components/music/QueueCollectionActions";

/** Relay-read status for public Nostr library lists. A successful read does not confirm relay retention or write delivery. */
export function LibrarySyncStatus({ name, hasReadRelays, isFetching, isError, isPartial, onRetry, extraIssues = [], isRetrying = isFetching }: {
  name: string;
  hasReadRelays: boolean;
  isFetching: boolean;
  isError: boolean;
  isPartial: boolean;
  onRetry: () => void;
  extraIssues?: PageStatusIssue[];
  isRetrying?: boolean;
}) {
  const issues: PageStatusIssue[] = [
    ...(hasReadRelays && !isFetching && isError ? [{ label: `Couldn't check ${name} on your relays; your library may be incomplete or out of date` }] : []),
    ...(hasReadRelays && !isFetching && !isError && isPartial ? [{ label: `Some read relays did not finish; ${name} may be incomplete or out of date` }] : []),
    ...extraIssues,
  ];
  return <div role="status" className="flex flex-wrap items-center gap-2">
    <PageStatusBadge showRelaySettingsLink issues={issues} onRetry={onRetry} isRetrying={isRetrying} />
    {!hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay to load {name} from your Nostr account.</p>
      : isFetching ? <p className="text-sm text-muted-foreground">Checking relay responses for {name}…</p>
        : issues.length === 0 ? <p className="text-sm text-muted-foreground">{name} is loaded from your read relays.</p> : null}
    {hasReadRelays && !isFetching && <Button type="button" size="sm" variant="secondary" disabled={isRetrying} onClick={onRetry}>{isRetrying ? 'Checking…' : 'Sync now'}</Button>}
    {!hasReadRelays && <Button size="sm" variant="outline" asChild><Link to="/settings?tab=relays">Relay settings</Link></Button>}
  </div>;
}

interface CollectionHeaderProps {
  title: string;
  subtitle?: string;
  description?: string;
  image?: string;
  icon?: React.ReactNode;
  gradient?: string;
  tracks: Track[];
  actions?: React.ReactNode;
  headingLevel?: 1 | 2;
  /** Optional wide artwork painted behind the header, with the gradient fading over it. */
  banner?: string;
}

export function CollectionHeader({
  title,
  subtitle,
  description,
  image,
  icon,
  gradient,
  tracks,
  actions,
  headingLevel = 1,
  banner,
}: CollectionHeaderProps) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const player = usePlayer();
  const [failedImage, setFailedImage] = useState<string>();
  const safeImage = sanitizeUrl(image);
  // A cover that fails to load (dead host, removed file) falls back to the default icon.
  const showImage = !!safeImage && safeImage !== failedImage;
  const [failedBanner, setFailedBanner] = useState(false);
  // Banners are bundled app artwork (e.g. "/genres/rock.webp"), not event data, so accept
  // only that local path shape; sanitizeUrl would reject relative paths.
  const safeBanner = !failedBanner && banner && /^\/genres\/[a-z0-9-]+\.webp$/.test(banner) ? banner : undefined;
  const onBanner = !!safeBanner;
  const accent = useAccentColor(showImage ? safeImage : undefined);
  // Prefer a color sampled from the cover; fall back to the page's fixed gradient.
  const headerGradient = accent
    ? `linear-gradient(to bottom, ${accent}, transparent)`
    : gradient;
  const isThisPlaying =
    player.isPlaying && tracks.some((t) => t.id === player.current?.id);

  const handlePlay = () => {
    if (tracks.length === 0) return;
    if (isThisPlaying) {
      player.togglePlay();
    } else if (tracks.some((t) => t.id === player.current?.id)) {
      player.togglePlay();
    } else {
      player.playQueue(tracks, 0);
    }
  };

  return (
    <div>
      <div
        className="relative flex flex-col sm:flex-row items-center sm:items-end gap-5 p-6 pt-10 overflow-hidden"
        style={{
          background: headerGradient ?? "linear-gradient(to bottom, hsl(var(--muted)), transparent)",
          transition: "background 400ms ease",
        }}
      >
        {safeBanner && (
          <>
            <img src={safeBanner} alt="" aria-hidden="true" loading="eager" decoding="async" onError={() => setFailedBanner(true)} className="pointer-events-none absolute inset-0 size-full object-cover object-right" />
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/75 via-black/45 to-black/20" />
          </>
        )}
        <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-5 w-full">
        <div className="size-44 rounded-md shadow-2xl overflow-hidden shrink-0 bg-black/20 flex items-center justify-center">
          {showImage ? (
            <img src={safeImage} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(safeImage)} className="w-full h-full object-cover" />
          ) : (
            icon
          )}
        </div>
        <div className={cn("text-center sm:text-left min-w-0", onBanner && "text-white [text-shadow:0_2px_12px_rgb(0_0_0/0.5)]")}>
          {subtitle && <p className="text-sm font-semibold uppercase tracking-wide">{subtitle}</p>}
          <Heading className="text-4xl sm:text-6xl font-extrabold tracking-tight break-words my-2">
            {title}
          </Heading>
          {description && <p className={cn("mt-1 line-clamp-2", onBanner ? "text-white/85" : "text-muted-foreground")}>{description}</p>}
          <p className={cn("text-sm mt-2", onBanner ? "text-white/85" : "text-muted-foreground")}>{tracks.length} tracks</p>
        </div>
        </div>
      </div>

      <div className="flex items-center gap-4 px-6 py-4">
        <Button
          onClick={handlePlay}
          disabled={tracks.length === 0}
          size="icon"
          className={cn(
            "size-14 rounded-full bg-primary text-primary-foreground shadow-xl",
            "hover:scale-105 transition-transform disabled:opacity-40",
          )}
          aria-label={isThisPlaying ? "Pause" : "Play"}
        >
          {isThisPlaying ? (
            <Pause className="size-7 fill-current" />
          ) : (
            <Play className="size-7 fill-current ml-0.5" />
          )}
        </Button>
        {/* Same control as the player bar and queue: off -> shuffle -> Smart Shuffle -> off. */}
        <Button
          variant="ghost"
          size="icon"
          onClick={player.cycleShuffleSmart}
          disabled={tracks.length === 0 || player.videoActive}
          aria-label={player.shuffle ? "Shuffle on" : player.smartShuffle ? "Smart Shuffle on" : "Shuffle and Smart Shuffle off"}
          aria-pressed={player.shuffle || player.smartShuffle}
          title={player.shuffle ? "Shuffle on — click for Smart Shuffle" : player.smartShuffle ? "Smart Shuffle on — click to turn off" : "Shuffle and Smart Shuffle off — click to shuffle"}
          className={cn("size-11 rounded-full", player.shuffle || player.smartShuffle ? "text-primary" : "text-muted-foreground")}
        >
          {player.smartShuffle ? <Sparkles className="size-5" /> : <Shuffle className="size-5" />}
        </Button>
        <QueueCollectionActions tracks={tracks} label={title} className="size-11" />
        {actions}
      </div>
    </div>
  );
}
