import { useSeoMeta } from "@unhead/react";
import { ListeningRoomsPanel } from "@/components/music/ListeningRoomsPanel";
import { UnderConstructionOverlay } from "@/components/UnderConstructionOverlay";
import { Card } from "@/components/ui/card";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isPartyRoomsAllowedUser } from "@/lib/partyRoomAccess";

export default function ListeningRoomsPage() {
  const { user } = useCurrentUser();
  const allowed = !!user && isPartyRoomsAllowedUser(user.pubkey);
  useSeoMeta({ title: "Ostrify Party Rooms" });
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">Ostrify Party Rooms</p>
        <h1 className="mt-2 text-4xl font-bold tracking-tight">Party Rooms</h1>
      </div>
      {allowed ? (
        <ListeningRoomsPanel />
      ) : (
        <Card className="relative min-h-52 overflow-hidden">
          <UnderConstructionOverlay description="Party Rooms are temporarily unavailable while we finish building them." />
        </Card>
      )}
    </div>
  );
}
