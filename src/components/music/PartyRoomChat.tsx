import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ImagePlus, Link as LinkIcon, Send, Smile, X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useToast } from "@/hooks/useToast";
import { useUploadFile } from "@/hooks/useUploadFile";
import type { RoomChatMessage } from "@/hooks/useListeningRoomChat";
import { safeChatImage } from "@/hooks/useListeningRoomChat";
import { sanitizeUrl, genUserName } from "@/lib/sanitize";

/** Plain Unicode emoji, so no emoji library or external assets are needed. */
const EMOJI = [
  "😀", "😂", "🥹", "😍", "😎", "🤔", "😮", "😢",
  "😡", "🙏", "👍", "👎", "👏", "🙌", "🤝", "🔥",
  "❤️", "💜", "🎵", "🎶", "🎧", "🎤", "🎸", "🥁",
  "🎉", "✨", "💯", "⚡", "🚀", "🌙", "☕", "🍕",
  "🤙", "👀", "🤣", "😅", "🥳", "🤯", "🫡", "💃",
] as const;

const MAX_MESSAGE_LENGTH = 500;

/** Display name for a sender, or a short key while their profile loads. */
function useSenderProfile(pubkey: string) {
  const { data } = useAuthor(pubkey);
  const metadata = data?.metadata;
  return {
    name: metadata?.display_name || metadata?.name || genUserName(pubkey),
    picture: sanitizeUrl(metadata?.picture),
  };
}

function ChatLine({ message, own }: { message: RoomChatMessage; own: boolean }) {
  const sender = useSenderProfile(message.pubkey);
  return (
    <div className="flex items-start gap-3 text-sm">
      <Avatar className="size-8 shrink-0 border border-border/70">
        <AvatarImage src={sender.picture} alt="" />
        <AvatarFallback className="bg-secondary text-xs font-semibold">{sender.name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate font-semibold">{own ? "You" : sender.name}</span>
        </div>
        {message.text && <p className="break-words whitespace-pre-wrap">{message.text}</p>}
        {message.image && (
          <a href={message.image} target="_blank" rel="noopener noreferrer nofollow" className="inline-block max-w-full">
            <img src={message.image} alt="Shared image" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="max-h-64 max-w-full rounded-lg border border-border/60 object-contain" />
          </a>
        )}
      </div>
    </div>
  );
}

export function PartyRoomChat({
  messages,
  isLoading,
  failed = false,
  onRetry = () => {},
  closed,
  pending,
  onSend,
}: {
  messages: RoomChatMessage[];
  isLoading: boolean;
  /** The last history read failed. Shown instead of "no messages" when nothing is on screen. */
  failed?: boolean;
  onRetry?: () => void;
  closed: boolean;
  pending: boolean;
  onSend: (payload: { text: string; image?: string }) => Promise<void>;
}) {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const upload = useUploadFile();
  const logRef = useRef<HTMLDivElement>(null);
  // Whether the reader is close to the bottom. New messages scroll into view only then, so someone
  // reading older messages is not pulled away from them.
  const stickToBottom = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<string>();
  const [imageUrl, setImageUrl] = useState("");
  const [imageMode, setImageMode] = useState<"none" | "url">("none");
  const [emojiOpen, setEmojiOpen] = useState(false);

  const insertEmoji = (emoji: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? draft.length;
    const end = input?.selectionEnd ?? draft.length;
    const next = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`;
    if (next.length > MAX_MESSAGE_LENGTH) {
      toast({ title: "Message too long", description: `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`, variant: "destructive" });
      return;
    }
    setDraft(next);
    setEmojiOpen(false);
    // Put the caret after the inserted emoji once React has applied the new value.
    requestAnimationFrame(() => {
      input?.focus();
      const caret = start + emoji.length;
      input?.setSelectionRange(caret, caret);
    });
  };

  const attachUrl = () => {
    const safe = safeChatImage(imageUrl);
    if (!safe) {
      toast({ title: "Image link not accepted", description: "Use a full https:// link to an image or GIF.", variant: "destructive" });
      return;
    }
    setImage(safe);
    setImageUrl("");
    setImageMode("none");
  };

  const attachFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Not an image", description: "Choose a PNG, JPEG, WebP, or GIF file.", variant: "destructive" });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast({ title: "Image too large", description: "Images must be 10 MB or smaller.", variant: "destructive" });
      return;
    }
    try {
      const tags = await upload.mutateAsync(file);
      const url = safeChatImage(tags.find(([name]) => name === "url")?.[1]);
      if (!url) throw new Error("The upload did not return an image link.");
      setImage(url);
    } catch (error) {
      toast({ title: "Upload failed", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  // Keep the newest message in view as messages arrive, unless the reader has scrolled up to read older ones.
  // A message the reader sends always scrolls, so their own line is never left out of sight.
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log || !stickToBottom.current) return;
    log.scrollTop = log.scrollHeight;
  }, [messages.length]);

  const onLogScroll = () => {
    const log = logRef.current;
    if (!log) return;
    stickToBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() && !image) return;
    // The reader's own message always brings them back to the newest line.
    stickToBottom.current = true;
    try {
      await onSend({ text: draft, image });
      setDraft("");
      setImage(undefined);
    } catch (error) {
      toast({ title: "Message not sent", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    }
  };

  return (
    <>
      {/* A bounded height keeps a busy chat scrolling inside its panel instead of growing the page. */}
      <div ref={logRef} onScroll={onLogScroll} className="min-h-0 max-h-[min(60dvh,26rem)] flex-1 space-y-4 overflow-y-auto p-4 lg:max-h-none" role="log" aria-live="polite">
        {isLoading && <p className="text-sm text-muted-foreground">Loading messages…</p>}
        {!isLoading && failed && messages.length === 0 && (
          <div role="status" className="space-y-2 text-sm">
            <p className="text-muted-foreground">Ostrify could not load this room&apos;s messages just now. They are still there.</p>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
          </div>
        )}
        {!isLoading && !failed && messages.length === 0 && <p className="text-sm text-muted-foreground">No messages yet. Say hello.</p>}
        {failed && messages.length > 0 && (
          <p role="status" className="text-xs text-muted-foreground">Some newer messages may be missing. <button type="button" className="underline" onClick={onRetry}>Refresh</button></p>
        )}
        {messages.map(message => (
          <ChatLine key={message.id} message={message} own={message.pubkey === user?.pubkey} />
        ))}
      </div>

      {image && (
        <div className="flex items-center gap-2 border-t p-3 text-sm">
          <img src={image} alt="" className="size-12 rounded object-cover" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">Image attached</span>
          <Button type="button" variant="ghost" size="icon" onClick={() => setImage(undefined)} aria-label="Remove image"><X className="size-4" /></Button>
        </div>
      )}

      {imageMode === "url" && !image && (
        <div className="flex min-w-0 gap-2 border-t p-3">
          <Input value={imageUrl} onChange={event => setImageUrl(event.target.value)} placeholder="https://… image or GIF link" aria-label="Image or GIF link" className="min-w-0 flex-1" />
          <Button type="button" variant="secondary" onClick={attachUrl}>Attach</Button>
          <Button type="button" variant="ghost" size="icon" onClick={() => setImageMode("none")} aria-label="Cancel image link"><X className="size-4" /></Button>
        </div>
      )}

      <form className="flex min-w-0 items-center gap-1 border-t p-3" onSubmit={event => void submit(event)}>
        <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" disabled={closed} aria-label="Insert emoji"><Smile className="size-4" /></Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="grid w-auto grid-cols-8 gap-1 p-2">
            {EMOJI.map(emoji => (
              <button key={emoji} type="button" onClick={() => insertEmoji(emoji)} className="size-8 rounded text-lg hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Insert ${emoji}`}>{emoji}</button>
            ))}
          </PopoverContent>
        </Popover>

        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={event => void attachFile(event.target.files?.[0])} />
        <Button type="button" variant="ghost" size="icon" disabled={closed || upload.isPending} onClick={() => fileRef.current?.click()} aria-label="Upload image or GIF" title="Upload an image or GIF">
          <ImagePlus className="size-4" />
        </Button>
        <Button type="button" variant="ghost" size="icon" disabled={closed} onClick={() => setImageMode(mode => mode === "url" ? "none" : "url")} aria-label="Add image or GIF link" title="Add an image or GIF link">
          <LinkIcon className="size-4" />
        </Button>

        <Input ref={inputRef} value={draft} onChange={event => setDraft(event.target.value)} maxLength={MAX_MESSAGE_LENGTH} placeholder={closed ? "Room is closed" : "Message the room"} aria-label="Message the room" disabled={closed} className="min-w-0 flex-1" />
        <Button type="submit" size="icon" disabled={closed || pending || upload.isPending || (!draft.trim() && !image)} aria-label="Send message"><Send className="size-4" /></Button>
      </form>
    </>
  );
}
