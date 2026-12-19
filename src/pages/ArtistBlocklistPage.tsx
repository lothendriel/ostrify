import { useSeoMeta } from '@unhead/react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { ArrowLeft, Ban, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoginArea } from '@/components/auth/LoginArea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useArtistBlocklistEditor, useBlockedArtists } from '@/hooks/useArtistBlocklist';
import { isBlocklistModerator, parseArtistPubkey } from '@/lib/artistBlocklist';
import NotFound from '@/pages/NotFound';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';

/**
 * Moderator-only page. Anyone who isn't one of the two moderators gets the standard 404,
 * with no page title, so the page's existence isn't advertised.
 */
export default function ArtistBlocklistPage() {
  const { user } = useCurrentUser();
  if (!user) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">Artist blocklist</h1>
        <p className="text-sm text-muted-foreground">Log in with a moderator account to manage the blocklist.</p>
        <LoginArea className="max-w-60" />
      </div>
    );
  }
  if (!isBlocklistModerator(user.pubkey)) return <NotFound />;
  return <ModeratorBlocklist />;
}

function ModeratorBlocklist() {
  useSeoMeta({ title: 'Artist blocklist — Ostrify' });
  const editor = useArtistBlocklistEditor();
  const { blocked, isLoading, isFetching, isError, partialCoverage, lists, refetch } = useBlockedArtists();
  const [input, setInput] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const run = async (pubkey: string, action: 'block' | 'unblock') => {
    setMessage(null);
    try {
      await editor.save(pubkey, action);
      setMessage({ text: action === 'block' ? 'Artist blocked. Their tracks are removed from Ostrify.' : 'Artist unblocked.', error: false });
      if (action === 'block') setInput('');
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Could not update the blocklist.', error: true });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const pubkey = parseArtistPubkey(input);
    if (!pubkey) {
      setMessage({ text: 'Enter a valid npub or 64-character hex pubkey.', error: true });
      return;
    }
    void run(pubkey, 'block');
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to Ostrify
      </Link>

      <div>
        <h1 className="text-3xl font-bold">Artist blocklist</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Blocked artists' tracks are hidden from Ostrify for everyone. Either moderator can block or unblock, and the newest decision wins.
          The tracks stay public on Nostr relays and other clients may still show them.
        </p>
        <PageStatusBadge className="mt-4" showRelaySettingsLink issues={[...(isError ? [{ label: 'Could not load the blocklist from relays' }] : []), ...(partialCoverage ? [{ label: 'Some relays did not respond: the blocklist may be incomplete' }] : [])]} onRetry={refetch} isRetrying={isFetching} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Block an artist</CardTitle>
          <CardDescription>Paste an npub or hex pubkey.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-2">
              <Label htmlFor="blocklist-pubkey">Artist npub or pubkey</Label>
              <Input id="blocklist-pubkey" value={input} onChange={event => setInput(event.target.value)} placeholder="npub1…" autoComplete="off" spellCheck={false} />
            </div>
            <Button type="submit" variant="destructive" disabled={!input.trim() || editor.saving}>
              <Ban className="size-4" aria-hidden="true" /> {editor.saving ? 'Saving…' : 'Block artist'}
            </Button>
          </form>
          {message && <p role={message.error ? 'alert' : 'status'} className={`mt-3 text-sm ${message.error ? 'text-destructive' : 'text-muted-foreground'}`}>{message.text}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Blocked artists</CardTitle>
          <CardDescription>{blocked.length} blocked · {lists.length} moderator list{lists.length === 1 ? '' : 's'} loaded</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Loading blocklist…</p>
          ) : isError ? (
            <p role="status" className="text-sm text-muted-foreground">Could not load the blocklist from relays.</p>
          ) : blocked.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No artists are blocked.</p>
          ) : (
            <ul className="divide-y divide-border">
              {blocked.map(([pubkey, info]) => {
                const npub = nip19.npubEncode(pubkey);
                return (
                  <li key={pubkey} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs" title={npub}>{npub}</p>
                      <p className="text-xs text-muted-foreground">Blocked {new Date(info.at * 1000).toLocaleString()}</p>
                    </div>
                    <Button type="button" variant="outline" size="sm" disabled={editor.saving} onClick={() => void run(pubkey, 'unblock')}>
                      <RotateCcw className="size-4" aria-hidden="true" /> Unblock
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
