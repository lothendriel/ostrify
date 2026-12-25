import { useSeoMeta } from "@unhead/react";
import { ListeningRoomsPanel } from "@/components/music/ListeningRoomsPanel";

export default function ListeningRoomsPage() {
  useSeoMeta({ title: "Ostrify Party Rooms" });
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">Ostrify Party Rooms</p>
        <h1 className="mt-2 text-4xl font-bold tracking-tight">Party Rooms</h1>
      </div>
      <ListeningRoomsPanel />
    </div>
  );
}
