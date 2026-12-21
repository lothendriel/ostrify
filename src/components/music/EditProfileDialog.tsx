import { useRef, useState } from 'react';
import { ImagePlus, Loader2, Pencil, ShieldCheck, UserRound } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/useToast';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useProfileEditor, type ProfileSnapshot } from '@/hooks/useProfileEditor';
import { sanitizeUrl } from '@/lib/sanitize';
import {
  EDITABLE_PROFILE_FIELDS,
  changedProfileEdits,
  customProfileKeys,
  editableProfileValues,
  profileEditsError,
  type EditableProfileField,
  type EditableProfileValues,
} from '@/lib/profileMetadata';

interface EditProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * Edit the signed-in user's kind 0 profile. Saves merge the edited fields onto the user's full
 * existing profile JSON so fields other clients rely on are never lost.
 */
export function EditProfileDialog({ open, onOpenChange }: EditProfileDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent className="max-h-[92vh] grid-cols-1 overflow-y-auto sm:max-w-2xl">
          <EditProfileDialogContent onClose={() => onOpenChange(false)} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function EditProfileDialogContent({ onClose }: { onClose: () => void }) {
  const { latest, save } = useProfileEditor();
  const snapshot = latest.data;
  // Keep the header count and the form's custom-field notice tied to the same baseline.
  // A refetch only replaces the baseline when it finds a different profile version or account.
  const [baseline, setBaseline] = useState(snapshot);
  if (snapshot && (!baseline || snapshot.pubkey !== baseline.pubkey || snapshot.event?.id !== baseline.event?.id)) {
    setBaseline(snapshot);
  }
  const frozen = snapshot ? (baseline && baseline.pubkey === snapshot.pubkey && snapshot.event?.id === baseline.event?.id ? baseline : snapshot) : baseline;
  const customCount = frozen ? customProfileKeys(frozen.record).length : 0;

  return (
    <>
      <DialogHeader className="min-w-0">
        <DialogTitle>Edit Profile (kind 0)</DialogTitle>
        <DialogDescription>
          {frozen
            ? customCount > 0
              ? `Preserving ${customCount} existing custom profile field${customCount === 1 ? '' : 's'}.`
              : 'Your kind 0 profile on Nostr.'
            : 'Loading your current profile from relays…'}
        </DialogDescription>
      </DialogHeader>

      {latest.isPending && (
        <div className="space-y-3" role="status" aria-label="Loading your profile">
          <Skeleton className="h-36 w-full" />
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
          <Skeleton className="h-24 w-full" />
        </div>
      )}

      {latest.isError && (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t load your current profile</p>
          <p className="text-sm text-muted-foreground">
            {errorMessage(latest.error)} Ostrify won’t save a profile it can’t read first, so nothing has been changed.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void latest.refetch()} disabled={latest.isFetching}>
            {latest.isFetching ? 'Trying again…' : 'Try again'}
          </Button>
        </div>
      )}

      {snapshot && !snapshot.event && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm" role="status">
          <p className="font-medium">No existing profile was found on your relays.</p>
          <p className="text-muted-foreground">
            Saving will create a new profile from the fields below. If you expected an existing profile, check your relay connection and try again first.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void latest.refetch()} disabled={latest.isFetching}>
            {latest.isFetching ? 'Checking…' : 'Check again'}
          </Button>
        </div>
      )}

      {snapshot && frozen && (
        <ProfileEditorForm
          key={snapshot.pubkey}
          snapshot={frozen}
          save={save}
          onClose={onClose}
        />
      )}
    </>
  );
}

interface ProfileEditorFormProps {
  snapshot: ProfileSnapshot;
  save: ReturnType<typeof useProfileEditor>['save'];
  onClose: () => void;
}

function ProfileEditorForm({ snapshot, save, onClose }: ProfileEditorFormProps) {
  // Freeze the baseline this form started from so a background refetch of the same profile
  // cannot reinterpret unsaved edits against a different record. If an explicit re-check finds
  // a different profile version, rebase onto it while preserving the fields the user edited.
  const [loaded, setLoaded] = useState(snapshot);
  const [initial, setInitial] = useState<EditableProfileValues>(() => editableProfileValues(snapshot.record));
  const [values, setValues] = useState<EditableProfileValues>(initial);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<'picture' | 'banner' | null>(null);
  const upload = useUploadFile();
  const { toast } = useToast();
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  if (snapshot.event?.id !== loaded.event?.id) {
    const nextInitial = editableProfileValues(snapshot.record);
    const edits = changedProfileEdits(initial, values);
    const nextValues = { ...nextInitial };
    for (const field of EDITABLE_PROFILE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(edits, field)) nextValues[field] = edits[field] ?? '';
    }
    setLoaded(snapshot);
    setInitial(nextInitial);
    setValues(nextValues);
  }

  const customKeys = customProfileKeys(loaded.record);
  const edits = changedProfileEdits(initial, values);
  const dirty = Object.keys(edits).length > 0;
  const validationError = profileEditsError(edits);
  const busy = saving || uploading !== null;

  const setField = (field: EditableProfileField, value: string) => {
    setValues(current => ({ ...current, [field]: value }));
  };

  const uploadImage = async (field: 'picture' | 'banner', file: File | undefined) => {
    if (!file) return;
    setUploading(field);
    try {
      const [[, url]] = await upload.mutateAsync(file);
      setField(field, url);
    } catch (error) {
      toast({
        title: `Couldn’t upload ${field === 'picture' ? 'avatar' : 'banner'}`,
        description: errorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setUploading(null);
    }
  };

  const handleSave = async () => {
    if (busy || !dirty || validationError) return;
    setSaving(true);
    try {
      const outcome = await save({ loaded, initial, current: values });
      if (!outcome.changed) {
        onClose();
        return;
      }
      toast({
        title: 'Profile published',
        description: outcome.updatedElsewhere
          ? 'Your profile had changed elsewhere while you were editing, so your edits were applied on top of the latest version.'
          : 'Your kind 0 profile was published to your Nostr write relays.',
      });
      onClose();
    } catch (error) {
      toast({ title: 'Profile not saved', description: errorMessage(error), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const avatarPreview = sanitizeUrl(values.picture);
  const bannerPreview = sanitizeUrl(values.banner);
  const rejectedAvatar = !!values.picture.trim() && !avatarPreview;
  const rejectedBanner = !!values.banner.trim() && !bannerPreview;
  const previewName = values.display_name.trim() || values.name.trim() || 'Your name';

  return (
    <form
      className="min-w-0 space-y-5"
      onSubmit={event => {
        event.preventDefault();
        void handleSave();
      }}
    >
      <div className="min-w-0">
        <div className="relative h-32 w-full overflow-hidden rounded-lg border border-border bg-secondary sm:h-40">
          {bannerPreview ? (
            <img src={bannerPreview} alt="" className="block size-full max-w-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center text-xs text-muted-foreground">No banner image</div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 px-3">
          <div className="relative z-10 -mt-10 size-20 shrink-0 overflow-hidden rounded-full border-4 border-background bg-secondary shadow-lg">
            {avatarPreview ? (
              <img src={avatarPreview} alt="" className="block size-full max-w-full object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center text-muted-foreground">
                <UserRound className="size-8" aria-hidden="true" />
              </div>
            )}
          </div>
          <p className="min-w-0 flex-1 truncate pt-1 text-xs text-muted-foreground" aria-hidden="true">{previewName}</p>
          <div className="flex shrink-0 flex-wrap gap-2 pt-1">
            <input
              ref={avatarInput}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void uploadImage('picture', file);
              }}
            />
            <input
              ref={bannerInput}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void uploadImage('banner', file);
              }}
            />
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => avatarInput.current?.click()}>
              {uploading === 'picture' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="size-4" aria-hidden="true" />}
              {uploading === 'picture' ? 'Uploading…' : 'Upload Avatar'}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => bannerInput.current?.click()}>
              {uploading === 'banner' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="size-4" aria-hidden="true" />}
              {uploading === 'banner' ? 'Uploading…' : 'Upload Banner'}
            </Button>
          </div>
        </div>
        {(rejectedAvatar || rejectedBanner) && (
          <p role="status" className="px-3 pt-2 text-xs text-muted-foreground">
            {rejectedAvatar && rejectedBanner
              ? 'Your avatar and banner URLs can’t be displayed because Ostrify only shows images from https:// links.'
              : rejectedAvatar
                ? 'Your avatar URL can’t be displayed because Ostrify only shows images from https:// links.'
                : 'Your banner URL can’t be displayed because Ostrify only shows images from https:// links.'}
          </p>
        )}
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-display-name">Display Name</Label>
          <Input
            id="profile-display-name"
            value={values.display_name}
            onChange={event => setField('display_name', event.target.value)}
            placeholder="How your name appears"
            disabled={busy}
            autoComplete="nickname"
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-name">Username (@name)</Label>
          <Input
            id="profile-name"
            value={values.name}
            onChange={event => setField('name', event.target.value)}
            placeholder="short-name"
            disabled={busy}
            autoComplete="username"
          />
        </div>
      </div>

      <div className="min-w-0 space-y-1.5">
        <Label htmlFor="profile-about">Bio / About</Label>
        <Textarea
          id="profile-about"
          value={values.about}
          onChange={event => setField('about', event.target.value)}
          placeholder="Tell people about yourself"
          rows={4}
          className="min-w-0"
          disabled={busy}
        />
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-nip05">NIP-05 Handle</Label>
          <Input
            id="profile-nip05"
            value={values.nip05}
            onChange={event => setField('nip05', event.target.value)}
            placeholder="name@domain.com"
            disabled={busy}
            spellCheck={false}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-lud16">Lightning Address (lud16)</Label>
          <Input
            id="profile-lud16"
            value={values.lud16}
            onChange={event => setField('lud16', event.target.value)}
            placeholder="name@wallet.com"
            disabled={busy}
            spellCheck={false}
          />
        </div>
      </div>

      <div className="min-w-0 space-y-1.5">
        <Label htmlFor="profile-website">Website</Label>
        <Input
          id="profile-website"
          value={values.website}
          onChange={event => setField('website', event.target.value)}
          placeholder="https://example.com"
          disabled={busy}
          spellCheck={false}
        />
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-picture">Avatar URL (https://)</Label>
          <Input
            id="profile-picture"
            value={values.picture}
            onChange={event => setField('picture', event.target.value)}
            placeholder="https://example.com/avatar.jpg"
            disabled={busy}
            spellCheck={false}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="profile-banner">Banner URL (https://)</Label>
          <Input
            id="profile-banner"
            value={values.banner}
            onChange={event => setField('banner', event.target.value)}
            placeholder="https://example.com/banner.jpg"
            disabled={busy}
            spellCheck={false}
          />
        </div>
      </div>

      <div
        className={
          customKeys.length
            ? 'flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300'
            : 'flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground'
        }
        role="status"
      >
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          {customKeys.length ? (
            <p>
              {customKeys.length} extra field{customKeys.length === 1 ? '' : 's'} from your profile JSON will stay intact:{' '}
              <span className="break-all font-mono text-xs">{customKeys.join(', ')}</span>
            </p>
          ) : (
            <p>No other custom fields on your profile right now. Nothing extra will be added.</p>
          )}
          <p className="text-xs opacity-80">
            Saving replaces your whole kind 0 profile on Nostr. Only the fields you change are updated; everything else
            stays exactly as it is, including fields set by other apps.
          </p>
        </div>
      </div>

      {validationError && (
        <p role="alert" className="text-sm text-destructive">
          {validationError}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !dirty || validationError !== null}>
          {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Pencil className="size-4" aria-hidden="true" />}
          {saving ? 'Publishing…' : 'Save & Publish'}
        </Button>
      </DialogFooter>
    </form>
  );
}
