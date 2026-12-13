import { useSeoMeta } from "@unhead/react";
import { ListeningRoomsPanel } from "@/components/music/ListeningRoomsPanel";

export default function ListeningRoomsPage() {
  useSeoMeta({ title: "Listening rooms — Ostrify" });
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">Listen together</p>
        <h1 className="mt-2 text-4xl font-bold tracking-tight">Listening rooms</h1>
      </div>
      <ListeningRoomsPanel />
    </div>
  );
}
