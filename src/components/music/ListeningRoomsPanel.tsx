import { useState } from "react";
import { Link } from "react-router-dom";
import { Headphones, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useFriends } from "@/hooks/useFriends";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import { useCreateListeningRoom, useListeningRooms, type ListeningRoom } from "@/hooks/useListeningRooms";

/** Create listening rooms for the current track and see rooms you host or were invited to. */
export function ListeningRoomsPanel() {
  const { user } = useCurrentUser();
  const player = usePlayer();
  const friends = useFriends();
  const rooms = useListeningRooms();
  const create = useCreateListeningRoom();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);

  if (!user) {
    return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Log in with a signer that supports private messages to use listening rooms.</p>;
  }

  const track = player.current;
  const friendPubkeys = friends.data?.friends.map(friend => friend.pubkey) ?? [];
  const toggle = (pubkey: string) => setSelected(current => current.includes(pubkey) ? current.filter(item => item !== pubkey) : [...current, pubkey]);

  const createRoom = () => {
    if (!track) return;
    create.mutate({ track, title, inviteePubkeys: selected }, {
      onSuccess: ({ failures }) => {
        setTitle("");
        setSelected([]);
        void rooms.refetch();
        toast({
          title: "Room created",
          description: failures.length ? `${failures.length} invite(s) could not be delivered. Check their DM relays.` : "Your friends have been invited.",
        });
      },
      onError: error => toast({ title: "Could not create room", description: error.message, variant: "destructive" }),
    });
  };

  return (
    <div className="space-y-8">
      <section className="space-y-3 rounded-xl border border-border/60 bg-secondary/20 p-4 sm:p-5">
        <div>
          <h2 className="text-xl font-semibold">Start a listening room</h2>
          <p className="mt-1 text-sm text-muted-foreground">Invite friends to press play on the same track together. Only the friends you invite can join, and the room chat is encrypted for them.</p>
        </div>
        {!track ? (
          <p className="text-sm text-muted-foreground">Play a track first. The room will be built around the track that is playing.</p>
        ) : (
          <p className="text-sm">Track: <span className="font-semibold">{track.title}</span>{track.artist ? <span className="text-muted-foreground"> · {track.artist}</span> : null}</p>
        )}
        <Input value={title} onChange={event => setTitle(event.target.value)} placeholder="Room name (optional)" maxLength={120} aria-label="Room name" />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Invite friends</legend>
          {friends.isLoading && <p className="text-sm text-muted-foreground">Loading friends…</p>}
          {!friends.isLoading && friendPubkeys.length === 0 && <p className="text-sm text-muted-foreground">Add friends first to invite them.</p>}
          <div className="flex flex-wrap gap-2">
            {friendPubkeys.map(pubkey => (
              <label key={pubkey} className="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs">
                <input type="checkbox" checked={selected.includes(pubkey)} onChange={() => toggle(pubkey)} />
                <span className="font-mono">{pubkey.slice(0, 8)}…</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="button" onClick={createRoom} disabled={!track || create.isPending || !user.signer.nip44}>
          <Headphones className="size-4" /> {create.isPending ? "Creating…" : "Create room"}
        </Button>
      </section>

      <RoomList heading="Rooms you host" rooms={rooms.data?.hosted ?? []} empty="You are not hosting any rooms yet." />
      <RoomList heading="Rooms you were invited to" rooms={rooms.data?.invited ?? []} empty="No invitations yet." />
    </div>
  );
}

function RoomList({ heading, rooms, empty }: { heading: string; rooms: ListeningRoom[]; empty: string }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{heading}</h2>
      {rooms.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {rooms.map(room => (
            <li key={room.id}>
              <Link to={`/rooms/${room.id}`} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3 hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{room.details.title}</p>
                  <p className="truncate text-sm text-muted-foreground">{room.details.track.title}</p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Users className="size-3.5" /> {room.details.members.length}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
