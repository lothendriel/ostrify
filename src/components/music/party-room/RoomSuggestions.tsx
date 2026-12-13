import { Check, Lightbulb, X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useAuthor } from "@/hooks/useAuthor";
import type { RoomSuggestion } from "@/hooks/useRoomSuggestions";
import { sanitizeUrl, genUserName } from "@/lib/sanitize";

/** Member side: suggest the track playing in the room, and see that it was received. */
export function SuggestTrackButton({ disabled, pending, onSuggest }: {
  disabled: boolean;
  pending: boolean;
  onSuggest: () => void;
}) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onSuggest} disabled={disabled || pending}>
      <Lightbulb className="size-4" /> {pending ? "Suggesting…" : "Suggest this track"}
    </Button>
  );
}

/**
 * Host side: suggestions from members, with accept and dismiss. Accepting adds the track to the end of
 * the host's queue, and the queue then reaches members through the normal queue sync.
 */
export function HostSuggestions({ suggestions, failed, onRetry, onAccept, onDismiss, disabled }: {
  suggestions: RoomSuggestion[];
  failed: boolean;
  onRetry: () => void;
  onAccept: (suggestion: RoomSuggestion) => void;
  onDismiss: (suggestion: RoomSuggestion) => void;
  disabled: boolean;
}) {
  if (failed) {
    return (
      <div role="status" className="space-y-2 rounded-lg border border-dashed p-3 text-sm">
        <p className="text-muted-foreground">Ostrify could not check for suggestions on your relays just now.</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (suggestions.length === 0) {
    return <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No suggestions right now. Members can suggest the track playing in the room.</p>;
  }
  return (
    <section aria-label="Track suggestions" className="space-y-2">
      <h3 className="text-sm font-semibold">Suggestions · {suggestions.length}</h3>
      <ul className="space-y-2">
        {suggestions.map(suggestion => (
          <li key={suggestion.id}>
            <SuggestionRow suggestion={suggestion} onAccept={onAccept} onDismiss={onDismiss} disabled={disabled} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function SuggestionRow({ suggestion, onAccept, onDismiss, disabled }: {
  suggestion: RoomSuggestion;
  onAccept: (suggestion: RoomSuggestion) => void;
  onDismiss: (suggestion: RoomSuggestion) => void;
  disabled: boolean;
}) {
  const { data } = useAuthor(suggestion.pubkey);
  const metadata = data?.metadata;
  const name = metadata?.display_name || metadata?.name || genUserName(suggestion.pubkey);
  const { track } = suggestion;
  const subtitle = [track.artist, track.album].filter(Boolean).join(" · ");

  return (
    <div className="flex items-center gap-3 rounded-lg border border-border/60 p-3">
      <Avatar className="size-9 shrink-0">
        <AvatarImage src={sanitizeUrl(metadata?.picture)} alt={name} />
        <AvatarFallback className="bg-secondary text-xs font-semibold">{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{track.title}</p>
        <p className="truncate text-xs text-muted-foreground">Suggested by {name}{subtitle ? ` · ${subtitle}` : ""}</p>
        {suggestion.note && <p className="mt-1 text-xs italic text-muted-foreground">“{suggestion.note}”</p>}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => onAccept(suggestion)}
          disabled={disabled}
          aria-label={`Add ${track.title} to the queue`}
        >
          <Check className="size-4" /> Add
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onDismiss(suggestion)}
          disabled={disabled}
          aria-label={`Dismiss suggestion ${track.title}`}
        >
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
}
