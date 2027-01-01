import { ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';

const OSTRIFY_LOGO_SRC = '/ostrify-logo-512.webp?v=opt-1';

interface EmbedBrandProps {
  size?: 'sm' | 'md';
  className?: string;
}

/** Ostrify wordmark with the violet dot, without the round logo mark. */
export function EmbedBrandWordmark({ size = 'sm', className }: EmbedBrandProps) {
  return <span className={cn('font-black leading-none tracking-tight text-foreground', size === 'sm' ? 'text-xs' : 'text-sm', className)}>
    Ostrify<span aria-hidden="true" className="text-brand-violet">.</span>
  </span>;
}

function BrandContent({ size = 'sm' }: Pick<EmbedBrandProps, 'size'>) {
  const compact = size === 'sm';
  return <>
    <img
      src={OSTRIFY_LOGO_SRC}
      alt=""
      className={cn('shrink-0 rounded-full object-cover', compact ? 'size-5' : 'size-6')}
    />
    <EmbedBrandWordmark size={size} />
  </>;
}

/** Static Ostrify wordmark for embed loading and unavailable states. */
export function EmbedBrandMark({ size = 'md', className }: EmbedBrandProps) {
  return <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-foreground', className)}>
    <BrandContent size={size} />
  </span>;
}

/** Linked Ostrify wordmark shown on the embed players. */
export function EmbedBrandLink({ href, size = 'sm', className }: EmbedBrandProps & { href: string }) {
  return <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    aria-label="Open on Ostrify"
    title="Open on Ostrify"
    className={cn(
      'group inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand-violet/35 bg-brand-surface/60 py-1 pl-1 pr-2 text-foreground transition-colors hover:border-brand-violet/60 hover:bg-brand-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
      className,
    )}
  >
    <BrandContent size={size} />
    <ExternalLink className="size-2.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
  </a>;
}

/** Thin Ostrify-colored accent line along the top edge of embed pages. */
export function EmbedBrandAccent() {
  return <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-1 bg-gradient-to-r from-primary to-brand-violet" />;
}
