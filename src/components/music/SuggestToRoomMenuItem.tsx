import { useEffect, useState } from "react";
import { Lightbulb } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useToast } from "@/hooks/useToast";
import { roomTrackFrom, roomTrackKey, type ListeningRoom } from "@/hooks/useListeningRooms";
import { useRoomSuggestions, useSuggestTrack } from "@/hooks/useRoomSuggestions";
import { useMemberRoomSession } from "@/lib/memberRoomSession";
import { useSuggestableRoom, type SuggestableRoom } from "@/hooks/useSuggestableRoom";
import { recordSuggestionTime } from "@/lib/partyRoomSuggestions";
import type { Track } from "@/lib/music";

/** How long "Sent — waiting for the host" stays before the item settles to "Suggested". */
const SENT_HOLD_MS = 4_000;
/** Longest room title shown in the item. */
const MAX_TITLE_LENGTH = 40;

/**
 * Suggest a track to the party room this member follows. Shown in the shared queue menu, so a track
 * from anywhere in Ostrify can be offered; the room's own playing track is already in the host's
 * queue, so it cannot be suggested from the room page.
 */
export function SuggestToRoomMenuItem({ track }: { track: Track }) {
  const { user } = useCurrentUser();
  const session = useMemberRoomSession(user?.pubkey);
  // Most menus belong to users not following any room. Only a followed room mounts the per-row
  // hook, so a long list does not run a timer and parse storage on every row.
  if (!user || !session) return null;
  return <FollowedRoomSuggestion track={track} />;
}

function FollowedRoomSuggestion({ track }: { track: Track }) {
  const suggestable = useSuggestableRoom(track);
  if (!suggestable.visible || !suggestable.room) return null;
  return <RoomSuggestionItem room={suggestable.room} track={track} gate={suggestable.gate} />;
}

function RoomSuggestionItem({ room, track, gate }: {
  room: ListeningRoom;
  track: Track;
  gate: SuggestableRoom["gate"];
}) {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  // Members see their own suggestions, which tells them this track was already sent to this room.
  const suggestions = useRoomSuggestions(room, !room.closed);
  const suggestTrack = useSuggestTrack(room);
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const [settled, setSettled] = useState(false);

  const trackKey = roomTrackKey(roomTrackFrom(track));
  // A send this device made counts at once, even if the relay read has not caught up.
  const alreadySuggested = phase !== "idle" || suggestions.mine.some(item => roomTrackKey(item.track) === trackKey);
  const state = gate({ alreadySuggested });
  // Until this member's own suggestions have been read, a repeat could slip through, so the item waits.
  // A disabled query is not fetching, so a room that cannot be checked is never stuck here.
  const checking = state.canSuggest && suggestions.isFetching && suggestions.data === undefined;
  const disabled = !state.canSuggest || checking || phase !== "idle";

  useEffect(() => {
    if (phase !== "sent") return;
    const timer = window.setTimeout(() => setSettled(true), SENT_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const send = () => {
    if (!state.canSuggest || !user || phase !== "idle") return;
    setPhase("sending");
    suggestTrack.mutate({ track }, {
      onSuccess: () => {
        // A slot is used only when the relays accepted the suggestion, so a failure can be retried at once.
        recordSuggestionTime(user.pubkey, room.id);
        setPhase("sent");
        toast({ title: "Suggestion sent", description: `The host of ${room.details.title} decides what to add.` });
      },
      onError: error => {
        setPhase("idle");
        toast({ title: "Could not suggest", description: error.message, variant: "destructive" });
      },
    });
  };

  const roomTitle = room.details.title.trim().slice(0, MAX_TITLE_LENGTH) || "party room";
  const label = phase === "sending"
    ? "Sending…"
    : phase === "sent"
      ? settled ? "Suggested" : "Sent — waiting for the host"
      : checking
        ? "Checking suggestions…"
        : state.canSuggest
        ? `Suggest to ${roomTitle}`
        : state.reasonLabel ?? `Suggest to ${roomTitle}`;

  return (
    <DropdownMenuItem
      data-queue-action="true"
      disabled={disabled}
      aria-label={state.canSuggest ? `Suggest ${track.title} to ${roomTitle}` : label}
      title={state.canSuggest ? undefined : state.reasonLabel}
      className="max-w-72"
      onClick={event => event.stopPropagation()}
      // The menu stays open so the member sees the send confirm and settle.
      onSelect={event => { event.preventDefault(); send(); }}
    >
      <Lightbulb className="size-4 shrink-0" /> <span className="min-w-0 truncate">{label}</span>
    </DropdownMenuItem>
  );
}
