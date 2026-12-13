import { useState } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthor } from "@/hooks/useAuthor";
import { genUserName } from "@/lib/sanitize";

/**
 * Host side: invite more people to an open room. Shows friends who are not in the room yet, and sends
 * invites to the ones picked. Existing members are not listed.
 */
export function InviteMore({ candidates, disabled, inviting, loading, failed, onInvite, onRetry }: {
  candidates: string[];
  disabled: boolean;
  inviting: boolean;
  loading: boolean;
  failed: boolean;
  onInvite: (pubkeys: string[]) => void;
  onRetry: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (pubkey: string) => setSelected(current => current.includes(pubkey) ? current.filter(item => item !== pubkey) : [...current, pubkey]);

  if (loading) return <p className="text-sm text-muted-foreground">Checking your friends…</p>;
  if (failed) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p className="text-muted-foreground">Ostrify could not check your friends on your relays just now. The room is unaffected.</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>Check again</Button>
      </div>
    );
  }
  if (candidates.length === 0) {
    return <p className="text-sm text-muted-foreground">Everyone among your friends is already in this room.</p>;
  }

  return (
    <section aria-label="Invite more people" className="space-y-3">
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Invite more friends</legend>
        <div className="flex flex-wrap gap-2">
          {candidates.map(pubkey => (
            <label key={pubkey} className="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs">
              <input type="checkbox" checked={selected.includes(pubkey)} onChange={() => toggle(pubkey)} disabled={disabled || inviting} />
              <CandidateName pubkey={pubkey} />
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
    </section>
  );
}

function CandidateName({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  return <span>{name}</span>;
}
