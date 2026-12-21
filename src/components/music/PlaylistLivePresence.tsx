import { useAuthor } from "@/hooks/useAuthor";

/** Small badge next to a track row showing a collaborator who is on that track right now. */
export function PlaylistCursorMarker({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || `${pubkey.slice(0, 8)}…`;
  return (
    <span
      className="inline-flex max-w-32 shrink-0 items-center gap-1 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary"
      title={`${name} is on this track`}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
      <span className="truncate">{name}</span>
      <span className="sr-only"> is on this track</span>
    </span>
  );
}
