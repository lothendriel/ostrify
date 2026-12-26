import { useEffect, useState } from 'react';
import { Folder, Plus, Tags, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useLibraryOrganization } from '@/hooks/useLibraryOrganization';
import { useToast } from '@/hooks/useToast';

interface PlaylistOrganizationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  playlist?: { id: string; title: string };
}

export function PlaylistOrganizationDialog({ open, onOpenChange, playlist }: PlaylistOrganizationDialogProps) {
  const library = useLibraryOrganization();
  const { toast } = useToast();
  const [folder, setFolder] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [pinned, setPinned] = useState(false);
  const playlistId = playlist?.id;

  useEffect(() => {
    if (!open || !playlistId) return;
    const details = library.organization.playlists[playlistId];
    setFolder(details?.folder ?? '');
    setTags(details?.tags ?? []);
    setTagDraft('');
    setPinned(library.pinnedPlaylists.has(playlistId));
  }, [open, playlistId, library.organization.playlists, library.pinnedPlaylists]);

  const cleanTag = (value: string) => value.trim().replace(/^#+/, '').slice(0, 30);

  const addTag = (value = tagDraft) => {
    const tag = cleanTag(value);
    if (!tag) return;
    setTags(current => current.some(item => item.toLocaleLowerCase() === tag.toLocaleLowerCase()) ? current : [...current, tag].slice(0, 20));
    setTagDraft('');
  };

  const removeTag = (tag: string) => setTags(current => current.filter(item => item !== tag));

  const handleSave = () => {
    if (!playlist) return;
    const pending = cleanTag(tagDraft);
    const finalTags = pending && !tags.some(tag => tag.toLocaleLowerCase() === pending.toLocaleLowerCase())
      ? [...tags, pending].slice(0, 20)
      : tags;
    const nextFolder = folder.trim().slice(0, 40) || undefined;
    library.setPlaylistOrganization(playlist.id, { folder: nextFolder, tags: finalTags });
    library.setPlaylistPinned(playlist.id, pinned);
    toast({
      title: 'Playlist organized',
      description: nextFolder || finalTags.length || pinned
        ? `${playlist.title} was updated in your library.`
        : `${playlist.title} uses the default library layout.`,
    });
    onOpenChange(false);
  };

  const handleClear = () => {
    if (!playlist) return;
    library.clearPlaylistOrganization(playlist.id);
    setFolder('');
    setTags([]);
    setTagDraft('');
    toast({ title: 'Folder and tags cleared', description: `${playlist.title} no longer has a folder or tags.` });
  };

  const folderSuggestions = library.folders.filter(name => name !== folder).slice(0, 8);
  const tagSuggestions = library.tags
    .filter(tag => !tags.some(item => item.toLocaleLowerCase() === tag.toLocaleLowerCase()))
    .slice(0, 10);
  const hasDetails = !!folder.trim() || tags.length > 0 || !!tagDraft.trim();

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Organize playlist</DialogTitle>
        <DialogDescription>
          Pin {playlist?.title ? `“${playlist.title}”` : 'this playlist'}, move it into a folder, or add tags. This organization stays private to this browser and account.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div className="space-y-1">
            <Label htmlFor="playlist-pinned">Pin to the top</Label>
            <p className="text-sm text-muted-foreground">Pinned playlists stay above the rest of your playlists.</p>
          </div>
          <Switch id="playlist-pinned" checked={pinned} onCheckedChange={setPinned} aria-label="Pin playlist to the top" />
        </div>

        <div className="space-y-2">
          <Label htmlFor="playlist-folder">Folder</Label>
          <div className="relative">
            <Folder className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="playlist-folder"
              value={folder}
              onChange={event => setFolder(event.target.value)}
              placeholder="No folder"
              maxLength={40}
              list="playlist-folder-suggestions"
              className="pl-9"
            />
          </div>
          <datalist id="playlist-folder-suggestions">
            {library.folders.map(name => <option key={name} value={name} />)}
          </datalist>
          {folderSuggestions.length > 0 && <div className="flex flex-wrap gap-1.5">
            {folderSuggestions.map(name => <Button key={name} type="button" variant="outline" size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={() => setFolder(name)}>
              <Folder className="size-3" /> {name}
            </Button>)}
          </div>}
          {folder.trim() && <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => setFolder('')}>Remove folder</Button>}
        </div>

        <div className="space-y-2">
          <Label htmlFor="playlist-tags">Tags</Label>
          {tags.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Assigned tags">
            {tags.map(tag => <Badge key={tag} variant="secondary" className="gap-1 pr-1">
              #{tag}
              <button
                type="button"
                onClick={() => removeTag(tag)}
                className="rounded-full p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Remove tag ${tag}`}
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </Badge>)}
          </div>}
          <div className="flex gap-2">
            <Input
              id="playlist-tags"
              value={tagDraft}
              onChange={event => setTagDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ',') {
                  event.preventDefault();
                  addTag();
                }
              }}
              placeholder="Add a tag and press Enter"
              maxLength={30}
            />
            <Button type="button" variant="outline" size="icon" onClick={() => addTag()} disabled={!tagDraft.trim()} aria-label="Add tag">
              <Plus className="size-4" />
            </Button>
          </div>
          {tagSuggestions.length > 0 && <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Existing:</span>
            {tagSuggestions.map(tag => <Button key={tag} type="button" variant="outline" size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={() => addTag(tag)}>
              <Tags className="size-3" /> #{tag}
            </Button>)}
          </div>}
        </div>
      </div>
      <DialogFooter className="gap-2">
        <Button type="button" variant="ghost" onClick={handleClear} disabled={!hasDetails} className="sm:mr-auto">Clear folder &amp; tags</Button>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button type="button" onClick={handleSave} disabled={!playlist}>Save</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
