import { useEffect, useState } from 'react';
import { nip19 } from 'nostr-tools';
import { LoaderCircle, UserPlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { usePlaylistActions } from '@/hooks/usePlaylists';
import { useToast } from '@/hooks/useToast';
import type { CollabPresence } from '@/lib/collabPlaylistLive';

const HEX64 = /^[0-9a-f]{64}$/i;

/** Live presence shared over the collaborator mesh while this playlist page is open. */
export interface PlaylistLiveInfo {
  /** Other collaborators who have the playlist open right now. */
  presence: ReadonlyMap<string, CollabPresence>;
  /** Title for a track id, when it is still in the playlist. */
  trackTitle: (trackId: string) => string | undefined;
}

export interface CollaborativePlaylistInfo {
  id: string;
  title: string;
  ownerPubkey: string;
  collaborators: string[];
}

/** Display a person's profile name, falling back to a short key while it loads. */
function PersonName({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name;
  return <span className="max-w-40 truncate">{name ?? `${pubkey.slice(0, 8)}…`}</span>;
}

function shortKey(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…`;
}

/**
 * The collaborators strip on a playlist page. The owner can invite people to edit the playlist
 * together and remove their access; collaborators see who else is building it.
 */
export function PlaylistCollaboratorsSection({ playlist, canInvite, live }: { playlist: CollaborativePlaylistInfo; canInvite: boolean; live?: PlaylistLiveInfo }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-4 flex flex-col gap-3 rounded-xl border border-border/60 bg-secondary/20 p-4 sm:flex-row sm:items-start sm:justify-between" aria-label="Playlist collaborators">
      <div className="min-w-0 space-y-1.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <UserPlus className="size-4" aria-hidden="true" /> Collaborative playlist
        </h2>
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-background/70 px-2.5 py-1">
            <PersonName pubkey={playlist.ownerPubkey} />
            <span className="text-xs text-muted-foreground">Owner</span>
          </span>
          {playlist.collaborators.map(pubkey => (
            <span key={pubkey} className="inline-flex items-center gap-1.5 rounded-full bg-background/70 px-2.5 py-1">
              <PersonName pubkey={pubkey} />
            </span>
          ))}
        </div>
        {live && live.presence.size > 0 && (
          <p role="status" aria-live="polite" className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              Editing now:
            </span>
            {[...live.presence.values()].map(person => {
              const track = person.trackId ? live.trackTitle(person.trackId) : undefined;
              return (
                <span key={person.pubkey} className="inline-flex items-center gap-1 rounded-full bg-background/70 px-2 py-0.5 text-foreground">
                  <PersonName pubkey={person.pubkey} />
                  <span className="text-muted-foreground">{track ? `on “${track}”` : 'viewing'}</span>
                </span>
              );
            })}
          </p>
        )}
        <p className="max-w-xl text-xs text-muted-foreground">
          {canInvite
            ? 'Invite people to add, remove, and reorder tracks together. The playlist is public: anyone can listen, and only the collaborators you list can change it.'
            : 'You can add, remove, and reorder tracks. Only the owner can invite people or change playlist details.'}
        </p>
      </div>
      {canInvite && (
        <Button type="button" size="sm" variant="secondary" className="shrink-0" onClick={() => setOpen(true)}>
          <UserPlus className="size-4" /> Invite people
        </Button>
      )}
      {canInvite && open && <InviteCollaboratorsDialog open={open} onOpenChange={setOpen} playlist={playlist} />}
    </section>
  );
}

function InviteCollaboratorsDialog({ open, onOpenChange, playlist }: { open: boolean; onOpenChange: (open: boolean) => void; playlist: CollaborativePlaylistInfo }) {
  const { user } = useCurrentUser();
  const followed = useFollowedPeople();
  const mutual = useMutualPeople(user?.pubkey, followed.people);
  const { inviteCollaborators, removeCollaborator } = usePlaylistActions();
  const { toast } = useToast();
  const [selected, setSelected] = useState<string[]>([]);
  const [manual, setManual] = useState('');
  const [manualError, setManualError] = useState<string>();

  useEffect(() => {
    if (open) {
      setSelected([]);
      setManual('');
      setManualError(undefined);
    }
  }, [open]);

  const pending = inviteCollaborators.isPending || removeCollaborator.isPending;
  const existing = new Set(playlist.collaborators);
  const mutualKeys = new Set(mutual.data ?? []);
  const friends = mutual.data ? followed.people.filter(pubkey => mutualKeys.has(pubkey)) : [];
  const friendsLoading = followed.isLoading || mutual.isLoading;
  const friendsFailed = !friendsLoading && (followed.isError || mutual.isError);
  const availableFriends = friends.filter(pubkey => pubkey !== user?.pubkey && !existing.has(pubkey));
  const chosen = selected.filter(pubkey => pubkey !== user?.pubkey && !existing.has(pubkey));

  const toggle = (pubkey: string) => {
    setSelected(current => current.includes(pubkey) ? current.filter(item => item !== pubkey) : [...current, pubkey]);
  };

  const addManual = () => {
    const value = manual.trim().replace(/^nostr:/, '');
    if (!value) return;
    let pubkey = '';
    if (HEX64.test(value)) pubkey = value.toLowerCase();
    else {
      try {
        const decoded = nip19.decode(value);
        if (decoded.type === 'npub') pubkey = decoded.data;
        else if (decoded.type === 'nprofile') pubkey = decoded.data.pubkey;
      } catch {
        pubkey = '';
      }
    }
    if (!pubkey || pubkey === user?.pubkey) {
      setManualError('Enter an npub or a 64-character public key of another account.');
      return;
    }
    if (existing.has(pubkey)) {
      setManualError('They are already a collaborator.');
      return;
    }
    if (!selected.includes(pubkey)) setSelected(current => [...current, pubkey]);
    setManual('');
    setManualError(undefined);
  };

  const invite = () => {
    if (chosen.length === 0 || pending) return;
    inviteCollaborators.mutate({ playlistId: playlist.id, pubkeys: chosen }, {
      onSuccess: ({ added, failures }) => {
        setSelected([]);
        const reasons = failures.map(failure => `${shortKey(failure.pubkey)}: ${failure.reason}`).join(' ');
        if (failures.length > 0) {
          toast({
            title: failures.length === added ? 'Added as collaborators, but invites could not be sent' : `Added ${added}; ${failures.length} invite${failures.length === 1 ? '' : 's'} failed`,
            description: `${reasons} They can still open the playlist link and see it in Ostrify when they reload.`,
            variant: 'destructive',
          });
          if (failures.length < added) onOpenChange(false);
        } else {
          toast({
            title: added === 1 ? 'Collaborator invited' : `${added} collaborators invited`,
            description: 'They can now add, remove, and reorder tracks.',
          });
          onOpenChange(false);
        }
      },
      onError: error => toast({ title: 'Could not invite collaborators', description: error.message, variant: 'destructive' }),
    });
  };

  const remove = (pubkey: string) => {
    removeCollaborator.mutate({ playlistId: playlist.id, pubkey }, {
      onSuccess: () => toast({ title: 'Collaborator removed', description: 'They can no longer edit this playlist. Tracks they added stay.' }),
      onError: error => toast({ title: 'Could not remove collaborator', description: error.message, variant: 'destructive' }),
    });
  };

  return (
    <Dialog open={open} onOpenChange={value => { if (!pending) onOpenChange(value); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Invite collaborators</DialogTitle>
          <DialogDescription>
            People you invite can add, remove, and reorder tracks in “{playlist.title}”. The playlist stays public: anyone can listen, and only the people listed here can change it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <section className="space-y-2" aria-label="Current collaborators">
            <h3 className="text-sm font-semibold">Collaborators</h3>
            {playlist.collaborators.length === 0 ? (
              <p className="text-sm text-muted-foreground">No collaborators yet. Invite someone to build this playlist together.</p>
            ) : (
              <ul className="space-y-1.5">
                {playlist.collaborators.map(pubkey => (
                  <li key={pubkey} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <PersonName pubkey={pubkey} />
                      <span className="sr-only">{pubkey}</span>
                    </span>
                    <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-destructive" disabled={pending} onClick={() => remove(pubkey)} aria-label={`Remove collaborator ${shortKey(pubkey)}`}>
                      <X className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Invite friends</legend>
            {friendsFailed ? (
              <div role="status" className="space-y-2 rounded-lg border border-dashed p-3 text-sm">
                <p className="text-muted-foreground">Ostrify could not check your friends on your relays just now.</p>
                <Button type="button" variant="outline" size="sm" onClick={() => { void followed.refetch(); void mutual.refetch(); }} disabled={friendsLoading}>
                  Check again
                </Button>
              </div>
            ) : friendsLoading ? (
              <p className="text-sm text-muted-foreground">Loading friends…</p>
            ) : availableFriends.length === 0 ? (
              <p className="text-sm text-muted-foreground">No friends left to invite here. Friends are people you follow who follow you back. You can also invite by public key below.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {availableFriends.map(pubkey => (
                  <label key={pubkey} className="inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs">
                    <input type="checkbox" checked={selected.includes(pubkey)} onChange={() => toggle(pubkey)} disabled={pending} />
                    <PersonName pubkey={pubkey} />
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor="collab-invite-key" className="text-sm font-semibold">Invite by public key</label>
            <div className="flex gap-2">
              <Input
                id="collab-invite-key"
                value={manual}
                onChange={event => { setManual(event.target.value); setManualError(undefined); }}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }}
                placeholder="npub1… or 64-character key"
                aria-invalid={!!manualError}
                aria-describedby={manualError ? 'collab-invite-key-error' : undefined}
                disabled={pending}
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="button" variant="outline" onClick={addManual} disabled={!manual.trim() || pending}>Add</Button>
            </div>
            {manualError && <p id="collab-invite-key-error" role="alert" className="text-xs text-destructive">{manualError}</p>}
          </div>

          {!!user && !user.signer.nip44 && (
            <p role="status" className="text-xs text-muted-foreground">Your signer cannot send private invite messages. People added here become collaborators right away; they can open the playlist from its link and will see it in Ostrify once relays deliver the update.</p>
          )}

          {chosen.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="People to invite">
              {chosen.map(pubkey => (
                <span key={pubkey} className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-xs">
                  <PersonName pubkey={pubkey} />
                  <button type="button" onClick={() => toggle(pubkey)} disabled={pending} aria-label={`Remove ${shortKey(pubkey)} from this invitation`} className="rounded-full p-0.5 hover:bg-background focus-visible:outline-2 focus-visible:outline-primary">
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button type="button" onClick={invite} disabled={chosen.length === 0 || pending}>
            {inviteCollaborators.isPending ? <><LoaderCircle className="size-4 animate-spin" /> Inviting…</> : <><UserPlus className="size-4" /> Invite {chosen.length || ''}</>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
