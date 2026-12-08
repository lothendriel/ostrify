import { useState, useRef, type ComponentProps, type KeyboardEvent, type MouseEvent } from 'react';
import { MentionPicker } from '@/components/music/MentionPicker';
import { Textarea } from '@/components/ui/textarea';
import { useMentionSearch, type MentionCandidate } from '@/hooks/useMentionSearch';

/** Picked mentions in a draft: display text (e.g. "@Name") mapped to the person's pubkey. */
export type MentionMap = Map<string, string>;

/** Finds an active "@query" that ends at the caret and starts a word, so emails and "foo@bar" are not mentions. */
function findMentionQuery(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]{0,64})$/.exec(before);
  if (!match) return null;
  return { start: before.length - match[1].length - 1, query: match[1] };
}

/**
 * Converts picked "@Name" display text into `nostr:npub…` references (NIP-27).
 * Publishing then adds `p` tags for the mentioned people automatically.
 */
export function resolveMentions(text: string, mentions: MentionMap, npubEncode: (pubkey: string) => string): string {
  let body = text;
  // Longer names first, so "@Ann" does not match inside "@Anna".
  for (const [display, pubkey] of [...mentions].sort((a, b) => b[0].length - a[0].length)) {
    if (body.includes(display)) body = body.split(display).join(`nostr:${npubEncode(pubkey)}`);
  }
  return body;
}

type MentionTextareaProps = Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange'> & {
  value: string;
  onChange: (value: string) => void;
  mentions: MentionMap;
  onMentionsChange: (mentions: MentionMap) => void;
};

/** A textarea with an @-mention picker that searches Nostr profiles, matching the chat composer. */
export function MentionTextarea({ value, onChange, mentions, onMentionsChange, onKeyDown, onClick, className, ...props }: MentionTextareaProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionSearch = useMentionSearch(mentionQuery?.query ?? '', !!mentionQuery);
  const candidates: MentionCandidate[] = mentionQuery ? (mentionSearch.data ?? []) : [];
  const mentionOpen = !!mentionQuery && mentionQuery.query.trim().length > 0;
  const activeIndex = Math.min(mentionIndex, Math.max(0, candidates.length - 1));

  const pickMention = (candidate: MentionCandidate) => {
    const field = fieldRef.current;
    const caret = field?.selectionStart ?? value.length;
    const active = mentionQuery ?? findMentionQuery(value, caret);
    if (!active) return;
    const display = `@${candidate.name}`;
    onChange(`${value.slice(0, active.start)}${display} ${value.slice(caret)}`);
    onMentionsChange(new Map(mentions).set(display, candidate.pubkey));
    setMentionQuery(null);
    setMentionIndex(0);
    const nextCaret = active.start + display.length + 1;
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !mentionOpen) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMentionQuery(null); return; }
    if (candidates.length === 0) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setMentionIndex((index: number) => (index + 1) % candidates.length); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setMentionIndex((index: number) => (index - 1 + candidates.length) % candidates.length); return; }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      pickMention(candidates[activeIndex]);
    }
  };

  const handleClick = (event: MouseEvent<HTMLTextAreaElement>) => {
    onClick?.(event);
    setMentionQuery(findMentionQuery(event.currentTarget.value, event.currentTarget.selectionStart ?? 0));
  };

  return <div className="relative min-w-0">
    <Textarea
      {...props}
      ref={fieldRef}
      value={value}
      onChange={event => {
        const next = event.target.value;
        onChange(next);
        setMentionQuery(findMentionQuery(next, event.target.selectionStart ?? next.length));
        setMentionIndex(0);
      }}
      onKeyDown={handleKeyDown}
      onClick={handleClick}
      aria-autocomplete={mentionOpen ? 'list' : undefined}
      aria-expanded={mentionOpen}
      aria-controls={mentionOpen ? 'share-mention-list' : undefined}
      aria-activedescendant={mentionOpen && candidates.length ? `share-mention-list-${activeIndex}` : undefined}
      className={className}
    />
    {mentionOpen && <MentionPicker id="share-mention-list" placement="below" candidates={candidates} activeIndex={activeIndex} loading={mentionSearch.isFetching} onPick={pickMention} onHover={setMentionIndex} />}
  </div>;
}
