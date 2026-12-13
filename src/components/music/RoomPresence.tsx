import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useAuthor } from "@/hooks/useAuthor";
import { sanitizeUrl, genUserName } from "@/lib/sanitize";

/** Who is listening to a room right now, shown as overlapping avatars. */
export function RoomPresence({ pubkeys }: { pubkeys: string[] }) {
  if (pubkeys.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <ul className="flex -space-x-2" aria-label={`${pubkeys.length} listening now`}>
        {pubkeys.map(pubkey => (
          <li key={pubkey}><PresenceAvatar pubkey={pubkey} /></li>
        ))}
      </ul>
      <span className="text-muted-foreground">{pubkeys.length} listening now</span>
    </div>
  );
}

function PresenceAvatar({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const metadata = data?.metadata;
  const name = metadata?.display_name || metadata?.name || genUserName(pubkey);
  return (
    <Avatar title={name} className="size-7 border-2 border-background">
      <AvatarImage src={sanitizeUrl(metadata?.picture)} alt={name} />
      <AvatarFallback className="bg-secondary text-xs font-semibold">{name.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}
