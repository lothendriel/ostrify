import { useSeoMeta } from '@unhead/react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { ArrowLeft, Ban, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoginArea } from '@/components/auth/LoginArea';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAudiobookReports, useAudiobookTakedownEditor, useTakenDownAudiobooks } from '@/hooks/useAudiobookTakedowns';
import { isBlocklistModerator } from '@/lib/artistBlocklist';
import NotFound from '@/pages/NotFound';

/** Moderator-only page. Everyone else gets the standard 404, so the page isn't advertised. */
export default function AudiobookModerationPage() {
  const { user } = useCurrentUser();
  if (!user) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">Audiobook reports</h1>
        <p className="text-sm text-muted-foreground">Log in with a moderator account to review audiobook reports.</p>
        <LoginArea className="max-w-60" />
      </div>
    );
  }
  if (!isBlocklistModerator(user.pubkey)) return <NotFound />;
  return <Moderation />;
}

function bookPath(catalogId: string): string {
  return `/audiobooks/nostr/${encodeURIComponent(catalogId)}`;
}

function Moderation() {
  useSeoMeta({ title: 'Audiobook reports — Ostrify' });
  const editor = useAudiobookTakedownEditor();
  const reportsQuery = useAudiobookReports(true);
  const reports = reportsQuery.data?.reports ?? [];
  const reportsIncomplete = reportsQuery.data?.incomplete ?? false;
  const { takenDown, isLoading, isError, isFetching, partialCoverage, refetch } = useTakenDownAudiobooks();
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const takenDownIds = new Set(takenDown.map(([catalogId]) => catalogId));

  const run = async (catalogId: string, action: 'block' | 'unblock') => {
    setMessage(null);
    try {
      await editor.save(catalogId, action);
      setMessage({ text: action === 'block' ? 'Audiobook taken down. It is removed from Ostrify for everyone.' : 'Audiobook restored.', error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Could not update the takedown list.', error: true });
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <Link to="/settings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to settings
      </Link>
      <div>
        <h1 className="text-3xl font-bold">Audiobook reports</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          A takedown hides a book from Ostrify for everyone, including its publisher. Either moderator can take down or restore, and the newest decision wins.
          The book stays on Nostr relays and the media server. To remove everything from one publisher, use the artist blocklist.
        </p>
        <PageStatusBadge className="mt-4" showRelaySettingsLink issues={[...(isError ? [{ label: 'Could not load the takedown list' }] : []), ...(partialCoverage ? [{ label: 'Some relays did not respond: the takedown list may be incomplete' }] : []), ...(reportsQuery.isError ? [{ label: 'Could not load reports' }] : []), ...(reportsIncomplete ? [{ label: 'Some reports may be missing: relays did not finish responding' }] : [])]} onRetry={() => Promise.all([refetch(), reportsQuery.refetch()])} isRetrying={isFetching || reportsQuery.isFetching} />
        {message && <p role={message.error ? 'alert' : 'status'} className={`mt-3 text-sm ${message.error ? 'text-destructive' : 'text-muted-foreground'}`}>{message.text}</p>}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Reports</CardTitle>
          <CardDescription>Anyone signed in can send a report, so check the book before acting.</CardDescription>
        </CardHeader>
        <CardContent>
          {reportsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading reports…</p>
          ) : !reports.length ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No reports.</p>
          ) : (
            <ul className="divide-y divide-border">
              {reports.map(report => (
                <li key={report.id} className="flex flex-wrap items-start gap-3 py-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="whitespace-pre-wrap break-words text-sm">{report.reason}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(report.createdAt * 1000).toLocaleString()} · reported by <span className="font-mono">{nip19.npubEncode(report.reporter).slice(0, 16)}…</span>
                      {takenDownIds.has(report.catalogId) ? ' · already taken down' : ''}
                    </p>
                    <Link to={bookPath(report.catalogId)} className="text-xs text-primary underline">Open the book</Link>
                  </div>
                  {!takenDownIds.has(report.catalogId) && (
                    <Button type="button" variant="destructive" size="sm" disabled={editor.saving} onClick={() => void run(report.catalogId, 'block')}>
                      <Ban className="size-4" aria-hidden="true" /> Take down
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Taken down</CardTitle>
          <CardDescription>{takenDown.length} audiobook{takenDown.length === 1 ? '' : 's'}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Loading takedowns…</p>
          ) : takenDown.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No audiobooks are taken down.</p>
          ) : (
            <ul className="divide-y divide-border">
              {takenDown.map(([catalogId, info]) => (
                <li key={catalogId} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-xs" title={catalogId}>{catalogId}</p>
                    <p className="text-xs text-muted-foreground">Taken down {new Date(info.at * 1000).toLocaleString()}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={editor.saving} onClick={() => void run(catalogId, 'unblock')}>
                    <RotateCcw className="size-4" aria-hidden="true" /> Restore
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
