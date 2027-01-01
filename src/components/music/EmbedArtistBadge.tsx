import { useState, type ReactNode } from 'react';
import { UserRound } from 'lucide-react';
import { EmbedBrandAccent, EmbedBrandWordmark } from '@/components/music/EmbedBrand';
import { Skeleton } from '@/components/ui/skeleton';
import type { EmbedArtistStyle } from '@/lib/embed';
import { cn } from '@/lib/utils';

function EmbedArtistShell({ style, children }: { style: EmbedArtistStyle; children: ReactNode }) {
  return <div className={cn(
    'dark relative h-svh w-full overflow-hidden bg-card text-card-foreground',
    style === 'pill' ? 'rounded-full' : 'rounded-xl',
  )}>
    <EmbedBrandAccent />
    {children}
  </div>;
}

/** Clickable artist card or compact pill linking to the artist's Ostrify profile. */
export function EmbedArtistBadge({ style, name, image, href }: {
  style: EmbedArtistStyle;
  name: string;
  image?: string;
  href: string;
}) {
  const pill = style === 'pill';
  const [failedImage, setFailedImage] = useState<string>();
  const showImage = !!image && image !== failedImage;

  return <EmbedArtistShell style={style}>
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${name} on Ostrify`}
      className={cn(
        'group flex h-full w-full items-center border bg-card text-card-foreground transition-colors motion-reduce:transition-none hover:bg-brand-surface/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary focus-visible:outline-none',
        pill
          ? 'gap-1.5 rounded-full border-brand-violet/35 px-1.5 hover:border-brand-violet/70'
          : 'gap-2.5 rounded-xl border-border/70 px-2.5 hover:border-brand-violet/60',
      )}
    >
      <span className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary',
        pill ? 'size-7' : 'size-12',
      )}>
        {showImage
          ? <img
              src={image}
              alt=""
              loading="eager"
              decoding="async"
              onError={() => setFailedImage(image)}
              className="size-full object-cover"
            />
          : <UserRound className={cn('text-muted-foreground', pill ? 'size-4' : 'size-6')} aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate font-bold leading-tight', pill ? 'text-xs' : 'text-sm')} title={name}>{name}</span>
        {!pill && <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">Artist on Ostrify</span>}
      </span>
      <EmbedBrandWordmark size={pill ? 'sm' : 'md'} className="shrink-0" />
    </a>
  </EmbedArtistShell>;
}

/** Branded loading or unavailable state that keeps the badge's iframe dimensions. */
export function EmbedArtistStatus({ style, loading, message }: {
  style: EmbedArtistStyle;
  loading?: boolean;
  message: string;
}) {
  const pill = style === 'pill';
  return <EmbedArtistShell style={style}>
    <div
      role={loading ? 'status' : undefined}
      className={cn('flex h-full w-full items-center justify-center text-muted-foreground', pill ? 'gap-1.5 px-2' : 'gap-2 px-3')}
    >
      {loading && <Skeleton className={cn('shrink-0 rounded-full', pill ? 'size-6' : 'size-9')} />}
      <span className={cn('min-w-0 truncate', pill ? 'text-[10px]' : 'text-xs')}>{message}</span>
      <EmbedBrandWordmark size="sm" className="shrink-0" />
    </div>
  </EmbedArtistShell>;
}
