import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Headphones, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useFollowedPeople, useMutualPeople } from "@/hooks/useFollowedPeople";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import { clearDeletedRoom, readDeletedRooms, useCreateListeningRoom, useListeningRooms, type DeletedRoomMark, type ListeningRoom } from "@/hooks/useListeningRooms";
import { useRoomListStatus, type RoomListStatus } from "@/hooks/useRoomListStatus";
import { useAuthor } from "@/hooks/useAuthor";
import { cn } from "@/lib/utils";
import { isLocalTrack } from "@/lib/music";

/** Create listening rooms for the current track and see rooms you host or were invited to. */
export function ListeningRoomsPanel() {
  const { user } = useCurrentUser();
  const player = usePlayer();
  // Friends are people you follow who follow you back, the same list the Friends page shows.
  const followedPeople = useFollowedPeople();
  const mutual = useMutualPeople(user?.pubkey, followedPeople.people);
  const rooms = useListeningRooms();
  const create = useCreateListeningRoom();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const hosted = rooms.data?.hosted ?? [];
  const invited = rooms.data?.invited ?? [];
  // One status subscription covers every listed room, so the page opens a single set of relay connections.
  // It sits above the logged-out return so hooks run in the same order for everyone.
  const { statuses } = useRoomListStatus([...hosted, ...invited]);

  // Rooms hidden on this device because a host's deletion request named them. They are listed so a
  // room hidden by mistake can be shown again without clearing browser storage.
  const [hiddenRooms, setHiddenRooms] = useState<DeletedRoomMark[]>([]);
  useEffect(() => {
    if (user) setHiddenRooms(readDeletedRooms(user.pubkey));
  }, [user, rooms.dataUpdatedAt]);
  const restoreRoom = (mark: DeletedRoomMark) => {
    if (!user) return;
    clearDeletedRoom(user.pubkey, mark.host, mark.roomId);
    setHiddenRooms(readDeletedRooms(user.pubkey));
    void rooms.refetch();
  };

  if (!user) {
    return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Log in with a signer that supports private messages to use Ostrify Party Rooms.</p>;
  }

  const track = player.current;
  const mutualKeys = new Set(mutual.data ?? []);
  const friendPubkeys = mutual.data ? followedPeople.people.filter(pubkey => mutualKeys.has(pubkey)) : [];
  const friendsLoading = followedPeople.isLoading || mutual.isLoading;
  // Friends are read from relays, so a slow or unreachable relay is reported as a failed check rather
  // than as having no friends.
  const friendsFailed = !friendsLoading && (followedPeople.isError || mutual.isError);
  const retryFriends = () => {
    void followedPeople.refetch();
    void mutual.refetch();
  };
  const toggle = (pubkey: string) => setSelected(current => current.includes(pubkey) ? current.filter(item => item !== pubkey) : [...current, pubkey]);
  // The button is disabled for a reason the form fields cannot satisfy. Say which one next to it.
  const disabledReason = !track
    ? "Play a track first. A party room is built around the track loaded in the player."
    : isLocalTrack(track)
      ? "Local files stay on this device. Play a streaming or Nostr track to start a party room."
      : !user.signer.nip44
        ? "Your signer does not support NIP-44 encryption, which party rooms need. Switch to a signer that supports NIP-44."
        : undefined;

  const createRoom = () => {
    if (!track || isLocalTrack(track)) return;
    const shareableQueue = player.queue.filter(item => !isLocalTrack(item));
    create.mutate({ track, title, inviteePubkeys: selected, queue: shareableQueue }, {
      onSuccess: ({ failures }) => {
        setTitle("");
        setSelected([]);
        void rooms.refetch();
        const names = failures.map(failure => `${failure.pubkey.slice(0, 8)}…: ${failure.reason}`).join(" ");
        toast({
          title: failures.length ? "Room created, some invites failed" : "Room created",
          description: failures.length ? names : "Your friends have been invited.",
          variant: failures.length ? "destructive" : undefined,
        });
      },
      onError: error => toast({ title: "Could not create room", description: error.message, variant: "destructive" }),
    });
  };

  return (
    <div className="space-y-8">
      <section className="space-y-3 rounded-xl border border-border/60 bg-secondary/20 p-4 sm:p-5">
        <div>
          <h2 className="text-xl font-semibold">Start an Ostrify Party Room</h2>
          <p className="mt-1 text-sm text-muted-foreground">Invite friends to press play on the same track together. Only the friends you invite can join, and the room chat is encrypted for them.</p>
        </div>
        {track && (
          <p className="text-sm">Track: <span className="font-semibold">{track.title}</span>{track.artist ? <span className="text-muted-foreground"> · {track.artist}</span> : null}</p>
        )}
        <Input value={title} onChange={event => setTitle(event.target.value)} placeholder="Room name (optional)" maxLength={120} aria-label="Room name" />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Invite friends</legend>
          {friendsFailed ? (
            <div role="status" className="space-y-2 rounded-lg border border-dashed p-3 text-sm">
              <p className="text-muted-foreground">Ostrify could not check your friends on your relays just now. Your follows are unchanged; the relay settings decide which relays are read.</p>
              <Button type="button" variant="outline" size="sm" onClick={retryFriends} disabled={friendsLoading}>
                {friendsLoading ? "Checking…" : "Check again"}
              </Button>
            </div>
          ) : (
            <>
              {friendsLoading && <p className="text-sm text-muted-foreground">Loading friends…</p>}
              {!friendsLoading && friendPubkeys.length === 0 && <p className="text-sm text-muted-foreground">No friends yet. Friends are people you follow who follow you back.</p>}
              <div className="flex flex-wrap gap-2">
                {friendPubkeys.map(pubkey => (
                  <label key={pubkey} className="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs">
                    <input type="checkbox" checked={selected.includes(pubkey)} onChange={() => toggle(pubkey)} />
                    <FriendName pubkey={pubkey} />
                  </label>
                ))}
              </div>
            </>
          )}
        </fieldset>
        <div className="space-y-2">
          <Button
            type="button"
            onClick={createRoom}
            disabled={Boolean(disabledReason) || create.isPending}
            aria-describedby={disabledReason ? "create-room-disabled-reason" : undefined}
          >
            <Headphones className="size-4" /> {create.isPending ? "Creating…" : "Create room"}
          </Button>
          {disabledReason && (
            <p id="create-room-disabled-reason" className="text-sm text-muted-foreground">{disabledReason}</p>
          )}
        </div>
      </section>

      {rooms.isError && (
        <div role="status" className="space-y-2 rounded-xl border border-dashed p-4 text-sm">
          <p className="text-muted-foreground">Ostrify could not check your rooms on your relays just now. Rooms kept on this device are listed here anyway.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void rooms.refetch()} disabled={rooms.isFetching}>
            {rooms.isFetching ? "Checking…" : "Check again"}
          </Button>
        </div>
      )}
      <RoomListSection heading="Rooms you host" rooms={hosted} empty="You are not hosting any rooms yet." statuses={statuses} />
      <RoomListSection heading="Rooms you were invited to" rooms={invited} empty="No invitations yet." statuses={statuses} />
      <HiddenRooms
        total={rooms.data?.deletions.total ?? 0}
        unconfirmed={rooms.data?.deletions.unconfirmed ?? 0}
        checking={rooms.isFetching}
        onCheck={() => void rooms.refetch()}
        hidden={hiddenRooms}
        onRestore={restoreRoom}
      />
    </div>
  );
}

/** Shows a friend's profile name, falling back to a short key while it loads. */
function FriendName({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name;
  return <span>{name ?? `${pubkey.slice(0, 8)}…`}</span>;
}

/**
 * Rooms hidden on this device because a host's deletion request named them, kept collapsed until asked for.
 * This also reports whether the relays we can reach have dropped their copies, keeps checking while any
 * are outstanding, and lets a room hidden by mistake be shown again.
 */
function HiddenRooms({ total, unconfirmed, checking, onCheck, hidden, onRestore }: {
  total: number;
  unconfirmed: number;
  checking: boolean;
  onCheck: () => void;
  hidden: DeletedRoomMark[];
  onRestore: (mark: DeletedRoomMark) => void;
}) {
  useEffect(() => {
    if (unconfirmed <= 0) return;
    const timer = setInterval(onCheck, 30_000);
    return () => clearInterval(timer);
  }, [unconfirmed, onCheck]);
  const [open, setOpen] = useState(false);

  // Read straight from this device, so the list of hidden rooms is available even when relays are slow.
  if (total === 0 && hidden.length === 0) return null;
  return (
    <section className="rounded-xl border border-border/60 text-sm">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="hidden-rooms-panel"
          onClick={() => setOpen(value => !value)}
          className="flex w-full items-center justify-between gap-2 rounded-xl p-4 text-left font-semibold focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span>Hidden rooms on this device{hidden.length > 0 ? ` · ${hidden.length}` : ""}</span>
          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
      </h2>
      {open && (
        <div id="hidden-rooms-panel" aria-live="polite" className="space-y-2 border-t border-border/60 p-4">
          {unconfirmed > 0 ? (
            <p className="text-muted-foreground">
              {unconfirmed} deleted room{unconfirmed === 1 ? "" : "s"} may still be stored on relays we cannot confirm. Ostrify keeps {unconfirmed === 1 ? "it" : "them"} hidden while it checks again automatically.
            </p>
          ) : (
            <p className="text-muted-foreground">Relays we can reach no longer return your deleted rooms.</p>
          )}
          {hidden.length > 0 && (
            <ul className="space-y-2">
              {hidden.map(mark => (
                <li key={mark.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 p-2">
                  <span className="min-w-0 truncate">{mark.title}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => onRestore(mark)}>Show again</Button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">If a room is hidden here but its host has not deleted it, use Show again to bring it back. Ostrify only hides these on this device.</p>
          <Button type="button" variant="outline" size="sm" onClick={onCheck} disabled={checking}>
            {checking ? "Checking…" : "Check relays now"}
          </Button>
        </div>
      )}
    </section>
  );
}

/** A list of rooms with their live status, read from the panel's single status subscription. Closed rooms sit behind a toggle. */
function RoomListSection({ heading, rooms, empty, statuses }: { heading: string; rooms: ListeningRoom[]; empty: string; statuses: Record<string, RoomListStatus> }) {
  const [showClosed, setShowClosed] = useState(false);
  const liveRooms = rooms.filter(room => !room.closed);
  const closedRooms = rooms.filter(room => room.closed);
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{heading}</h2>
      {liveRooms.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {closedRooms.length > 0 ? "No live rooms right now." : empty}
        </p>
      ) : (
        <ul className="space-y-2">
          {liveRooms.map(room => (
            <li key={room.id}>
              <RoomListItem room={room} status={statuses[room.id]} />
            </li>
          ))}
        </ul>
      )}
      {closedRooms.length > 0 && (
        <div className="space-y-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowClosed(value => !value)} aria-expanded={showClosed}>
            {showClosed ? "Hide" : "Show"} closed rooms · {closedRooms.length}
          </Button>
          {showClosed && (
            <ul className="space-y-2">
              {closedRooms.map(room => (
                <li key={room.id}>
                  <RoomListItem room={room} status={statuses[room.id]} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** One room in a list: its title, what is playing from it, whether it is live, and who is listening. */
function RoomListItem({ room, status }: { room: ListeningRoom; status: RoomListStatus | undefined }) {
  const listeners = status?.listeners ?? 0;
  const nowPlaying = status?.trackKey ? room.details.track.title : undefined;
  return (
    <Link to={`/rooms/${room.id}`} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3 hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary">
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2">
          <p className="truncate font-semibold">{room.details.title}</p>
          <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", room.closed ? "bg-secondary text-muted-foreground" : "bg-primary/10 text-primary")}>
            <span aria-hidden className={cn("size-1.5 rounded-full", room.closed ? "bg-muted-foreground" : "bg-primary")} />
            {room.closed ? "Closed" : "Live"}
          </span>
        </div>
        <p className="truncate text-sm text-muted-foreground">
          {nowPlaying ? (
            <>{status?.playing ? "Playing" : "Paused on"} <span className="text-foreground">{nowPlaying}</span></>
          ) : (
            room.details.track.title
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1" aria-label={`${listeners} listening now`}>
          <Headphones className="size-3.5" aria-hidden /> {listeners} listening
        </span>
        <span className="inline-flex items-center gap-1"><Users className="size-3.5" aria-hidden /> {room.details.members.length}</span>
      </div>
    </Link>
  );
}
