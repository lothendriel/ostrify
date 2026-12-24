import { useState } from "react";
import { CircleAlert, RefreshCw, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthor } from "@/hooks/useAuthor";
import type { UndeliveredInvite } from "@/hooks/useListeningRooms";
import { genUserName } from "@/lib/sanitize";

/**
 * Host side: invite more people to an open room. Shows friends who are not in the room yet, and sends
 * invites to the ones picked. Existing members are not listed, apart from those whose invitation did
 * not arrive, who are offered again.
 */
export function InviteMore({ candidates, members, undelivered, disabled, inviting, loading, failed, onInvite, onSendAgain, onRetry }: {
  candidates: string[];
  members: string[];
  undelivered: UndeliveredInvite[];
  disabled: boolean;
  inviting: boolean;
  loading: boolean;
  failed: boolean;
  onInvite: (pubkeys: string[]) => void;
  onSendAgain: (pubkeys: string[]) => void;
  onRetry: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (pubkey: string) => setSelected(current => current.includes(pubkey) ? current.filter(item => item !== pubkey) : [...current, pubkey]);
  const memberSet = new Set(members);

  if (loading) return <p className="text-sm text-muted-foreground">Checking your friends…</p>;

  return (
    <section aria-label="Invite more people" className="space-y-4">
      {undelivered.length > 0 && (
        // This is a status and not an alert: nothing needs interrupting, and it stays until the invitation is delivered.
        <div role="status" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CircleAlert aria-hidden className="size-4 shrink-0 text-amber-700 dark:text-amber-400" />
            Invitations that have not been delivered
          </p>
          <ul className="space-y-2">
            {undelivered.map(invite => (
              <li key={invite.pubkey} className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 basis-60">
                  <span className="font-medium"><CandidateName pubkey={invite.pubkey} /></span>
                  <span className="text-muted-foreground">: {invite.reason}</span>
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || inviting}
                  onClick={() => onSendAgain([invite.pubkey])}
                >
                  <RefreshCw aria-hidden className="size-4" /> Send again
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {failed ? (
        <div role="status" className="space-y-2 text-sm">
          <p className="text-muted-foreground">Ostrify could not check your friends on your relays just now. The room is unaffected.</p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>Check again</Button>
        </div>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No friends available to invite yet. Friends are people you follow who follow you back.</p>
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Invite more friends</legend>
            <p className="text-xs text-muted-foreground">Friends already in this room stay on the list so you can send their invitation again.</p>
            <div className="flex flex-wrap gap-2">
              {candidates.map(pubkey => (
                <label key={pubkey} className="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs">
                  <input type="checkbox" checked={selected.includes(pubkey)} onChange={() => toggle(pubkey)} disabled={disabled || inviting} />
                  <CandidateName pubkey={pubkey} />
                  {memberSet.has(pubkey) && <span className="text-muted-foreground">· in room</span>}
                </label>
              ))}
            </div>
          </fieldset>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || inviting || selected.length === 0}
            onClick={() => { onInvite(selected); setSelected([]); }}
          >
            <UserPlus className="size-4" /> {inviting ? "Inviting…" : `Invite ${selected.length || ""}`.trim()}
          </Button>
        </>
      )}
    </section>
  );
}

function CandidateName({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  return <span>{name}</span>;
}
