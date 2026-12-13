import { PartyRoomChat } from "@/components/music/PartyRoomChat";
import type { RoomChatMessage } from "@/hooks/useListeningRoomChat";

/** The room's chat, in the sidebar beside the playback controls. */
export function RoomChatPanel({ messages, isLoading, closed, pending, onSend }: {
  messages: RoomChatMessage[];
  isLoading: boolean;
  closed: boolean;
  pending: boolean;
  onSend: (payload: { text: string; image?: string }) => Promise<void>;
}) {
  return (
    <aside aria-label="Room chat" className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card">
      <header className="border-b px-4 py-3 font-semibold">Chat</header>
      <PartyRoomChat
        messages={messages}
        isLoading={isLoading}
        closed={closed}
        pending={pending}
        onSend={onSend}
      />
    </aside>
  );
}
