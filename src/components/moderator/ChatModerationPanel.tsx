import { nip19 } from "nostr-tools";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useChatModeration } from "@/hooks/useChatModeration";
import { useToast } from "@/hooks/useToast";

/** Lists chat messages hidden by the moderators, with Restore. Hiding is still done in chat. */
export function ChatModerationPanel() {
  const { canModerate, hidden, moderate, moderating } = useChatModeration({ enabled: true, polling: true });
  const { toast } = useToast();
  const items = [...hidden.entries()].sort(([, a], [, b]) => b.at - a.at);

  const restore = async (messageId: string) => {
    try {
      await moderate({ messageId, action: "show" });
      toast({ title: "Message restored" });
    } catch (error) {
      toast({ title: "Could not restore message", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{items.length} hidden message{items.length === 1 ? "" : "s"}. Hide messages from the chat panel; restore them here.</p>
      {!items.length ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No hidden chat messages.</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map(([id, info]) => (
            <li key={id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-xs" title={id}>{id}</p>
                <p className="text-xs text-muted-foreground">
                  Hidden {new Date(info.at * 1000).toLocaleString()} by <span className="font-mono">{nip19.npubEncode(info.by).slice(0, 16)}…</span>
                  {info.reason ? ` · ${info.reason}` : ""}
                </p>
              </div>
              {canModerate && (
                <Button type="button" variant="outline" size="sm" disabled={moderating} onClick={() => void restore(id)}>
                  <RotateCcw className="size-4" aria-hidden="true" /> Restore
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
