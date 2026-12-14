import { PartyRoomChat } from "@/components/music/PartyRoomChat";
import type { RoomChatMessage } from "@/hooks/useListeningRoomChat";

/** The room's chat, in the sidebar beside the playback controls. */
export function RoomChatPanel({ messages, isLoading, failed, onRetry, closed, pending, onSend }: {
  messages: RoomChatMessage[];
  isLoading: boolean;
  failed: boolean;
  onRetry: () => void;
  closed: boolean;
  pending: boolean;
  onSend: (payload: { text: string; image?: string }) => Promise<void>;
}) {
  return (
    // On wide screens the panel is taken out of the row's sizing and made to fill it, so its height comes
    // from the controls beside it. A long chat then scrolls inside instead of stretching the column.
    <div className="min-w-0 lg:relative lg:min-h-[420px]">
      <aside aria-label="Room chat" className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card lg:absolute lg:inset-0 lg:min-h-0">
        <header className="shrink-0 border-b px-4 py-3 font-semibold">Chat</header>
        <PartyRoomChat
          messages={messages}
          isLoading={isLoading}
          failed={failed}
          onRetry={onRetry}
          closed={closed}
          pending={pending}
          onSend={onSend}
        />
      </aside>
    </div>
  );
}
