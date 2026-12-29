import { useSeoMeta } from "@unhead/react";
import { LibraryPanel } from "@/components/music/LibraryPanel";

export default function LibraryPage() {
  useSeoMeta({ title: "Your Library — Ostrify" });
  return <LibraryPanel variant="page" />;
}
