import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { usePlaylistActions, type Playlist } from "@/hooks/usePlaylists";
import { useToast } from "@/hooks/useToast";
import { useUploadFile } from "@/hooks/useUploadFile";
import { sanitizeUrl } from "@/lib/sanitize";

interface CreatePlaylistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** If provided, edit this playlist instead of creating a new one. */
  editing?: Playlist;
  /** Add these supported track references when creating the playlist. */
  initialTrackIds?: string[];
  /** Called after a newly created playlist has been published. */
  onCreated?: (id: string) => void;
}

export function CreatePlaylistDialog({ open, onOpenChange, editing, initialTrackIds, onCreated }: CreatePlaylistDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [isListed, setIsListed] = useState(true);
  const [coverFile, setCoverFile] = useState<File>();
  const [coverPreview, setCoverPreview] = useState<string>();
  const [isUploading, setIsUploading] = useState(false);
  const { createPlaylist, updatePlaylist } = usePlaylistActions();
  const upload = useUploadFile();
  const { toast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (open) {
      setTitle(editing?.title ?? "");
      setDescription(editing?.description ?? "");
      setImage(editing?.image ?? "");
      setIsListed(editing?.isListed ?? true);
      setCoverFile(undefined);
    }
  }, [open, editing]);

  // Preview the chosen file locally; revoke the object URL when it changes.
  useEffect(() => {
    if (!coverFile) { setCoverPreview(undefined); return; }
    const url = URL.createObjectURL(coverFile);
    setCoverPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [coverFile]);

  const isEditing = !!editing;
  const pending = createPlaylist.isPending || updatePlaylist.isPending || isUploading;

  /** Upload the chosen cover to Blossom and return its HTTPS URL, or the typed URL if no file was picked. */
  const resolveImage = async (): Promise<string | undefined> => {
    if (!coverFile) return image.trim() || undefined;
    if (!coverFile.type.startsWith("image/")) throw new Error("Choose an image file for the cover.");
    setIsUploading(true);
    try {
      const tags = await upload.mutateAsync(coverFile);
      const url = sanitizeUrl(tags.find(([name]) => name === "url")?.[1]);
      if (!url) throw new Error("The upload did not return an image URL.");
      return url;
    } finally {
      setIsUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || pending) return;

    let coverImage: string | undefined;
    try {
      coverImage = await resolveImage();
    } catch (error) {
      toast({ title: "Could not upload cover", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
      return;
    }

    if (isEditing) {
      updatePlaylist.mutate(
        { id: editing.id, expectedEventId: editing.event.id, title: title.trim(), description: description.trim() || undefined, image: coverImage, isListed },
        {
          onSuccess: () => {
            toast({ title: "Playlist updated" });
            onOpenChange(false);
          },
          onError: error => toast({ title: 'Could not update playlist', description: error.message, variant: 'destructive' }),
        },
      );
    } else {
      createPlaylist.mutate(
        { title: title.trim(), description: description.trim() || undefined, image: coverImage, isListed, trackIds: initialTrackIds },
        {
          onSuccess: (id) => {
            onOpenChange(false);
            if (onCreated) onCreated(id);
            else {
              toast({ title: "Playlist created" });
              navigate(`/playlist/${id}`);
            }
          },
          onError: error => toast({ title: 'Could not create playlist', description: error.message, variant: 'destructive' }),
        },
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEditing ? "Edit playlist" : "Create playlist"}</DialogTitle>
          <DialogDescription>
            Choose whether this playlist appears in Ostrify’s public playlist discovery. This only controls Ostrify discovery; playlist details remain publicly readable on Nostr.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="pl-title">Name</Label>
            <Input
              id="pl-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="My Awesome Mix"
              autoFocus
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pl-desc">Description</Label>
            <Textarea
              id="pl-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description"
              rows={3}
            />
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
            <div className="space-y-1">
              <Label htmlFor="pl-public">Show in Public playlists on Ostrify</Label>
              <p className="text-sm text-muted-foreground">{isListed ? "Anyone browsing Ostrify can discover this playlist." : "This playlist won’t appear in Ostrify’s public playlist discovery."}</p>
            </div>
            <Switch id="pl-public" checked={isListed} onCheckedChange={setIsListed} aria-label="Show in Public playlists on Ostrify" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pl-cover">Cover image</Label>
            {(coverPreview || (!coverFile && sanitizeUrl(image))) && (
              <img
                src={coverPreview ?? sanitizeUrl(image)}
                alt="Cover preview"
                className="size-24 rounded-md object-cover"
              />
            )}
            <Input
              id="pl-cover"
              type="file"
              accept="image/*"
              onChange={(e) => setCoverFile(e.target.files?.[0])}
              disabled={pending}
            />
            <p className="text-xs text-muted-foreground">Uploaded to your configured Blossom server when you save. A chosen file replaces the URL below.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pl-image">Or use a cover image URL</Label>
            <Input
              id="pl-image"
              value={image}
              onChange={(e) => setImage(e.target.value)}
              placeholder="https://..."
              type="url"
              disabled={!!coverFile}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !title.trim()}>
              {isUploading ? "Uploading cover…" : pending ? "Saving…" : isEditing ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
