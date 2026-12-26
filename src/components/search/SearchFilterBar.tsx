import { useId } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  DEFAULT_SEARCH_FILTERS, SEARCH_DURATION_OPTIONS, SEARCH_KIND_OPTIONS, SEARCH_SORT_OPTIONS, SEARCH_SOURCE_OPTIONS, SEARCH_TYPE_TABS,
  describeSearchFilters, hasActiveSearchFilters, type SearchFilters, type SearchSourceId, type SearchTypeTab,
} from '@/lib/searchResults';

interface SearchFilterBarProps {
  filters: SearchFilters;
  onChange: (next: SearchFilters) => void;
  /** Matches per type tab, after every other filter was applied. */
  counts: Record<SearchTypeTab, number>;
}

function FilterSelect<T extends string>({ id, label, value, options, onChange }: {
  id: string;
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return <div className="space-y-1.5">
    <Label htmlFor={id} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</Label>
    <Select value={value} onValueChange={next => onChange(next as T)}>
      <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map(option => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

/**
 * Type tabs plus a popover of filters (format, sources, sort, length, publish date). Every value
 * lives in the page URL, so a filtered view can be shared and refreshing keeps it.
 */
export function SearchFilterBar({ filters, onChange, counts }: SearchFilterBarProps) {
  const id = useId();
  const activeChips = describeSearchFilters(filters);
  const active = hasActiveSearchFilters(filters);
  const toggleSource = (source: SearchSourceId) => {
    const selected = filters.sources.includes(source);
    onChange({ ...filters, sources: selected ? filters.sources.filter(item => item !== source) : [...filters.sources, source] });
  };
  const removeChip = (group: typeof activeChips[number]['group']) => {
    if (group === 'kind') onChange({ ...filters, kind: 'all' });
    else if (group === 'sources') onChange({ ...filters, sources: [] });
    else if (group === 'duration') onChange({ ...filters, duration: 'any' });
    else onChange({ ...filters, dateFrom: undefined, dateTo: undefined });
  };

  return <div className="space-y-3">
    <div role="tablist" aria-label="Filter results by type" className="flex flex-wrap gap-2">
      {SEARCH_TYPE_TABS.map(type => {
        const selected = (filters.types.length === 0 ? 'all' : filters.types[0]) === type.id;
        return <button
          key={type.id}
          type="button"
          role="tab"
          id={`search-tab-${type.id}`}
          aria-selected={selected}
          aria-controls="search-results"
          onClick={() => onChange({ ...filters, types: type.id === 'all' ? [] : [type.id] })}
          className={cn('inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-accent')}
        >
          {type.label}
          <span className={cn('rounded-full px-2 text-xs tabular-nums', selected ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{counts[type.id]}</span>
        </button>;
      })}
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant={active ? 'default' : 'outline'} size="sm" className="rounded-full" aria-label={active ? `Filters, ${activeChips.length} active` : 'Filters'}>
            <SlidersHorizontal className="size-4" aria-hidden="true" /> Filters
            {active && <span className="rounded-full bg-primary-foreground/20 px-1.5 text-xs tabular-nums">{activeChips.length}</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <FilterSelect id={`${id}-sort`} label="Sort" value={filters.sort} options={SEARCH_SORT_OPTIONS} onChange={sort => onChange({ ...filters, sort })} />
            <FilterSelect id={`${id}-kind`} label="Format" value={filters.kind} options={SEARCH_KIND_OPTIONS} onChange={kind => onChange({ ...filters, kind })} />
            <FilterSelect id={`${id}-duration`} label="Length" value={filters.duration} options={SEARCH_DURATION_OPTIONS} onChange={duration => onChange({ ...filters, duration })} />
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-from`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Published</Label>
              <div className="flex items-center gap-1">
                <Input id={`${id}-from`} type="date" value={filters.dateFrom ?? ''} max={filters.dateTo || undefined} onChange={event => onChange({ ...filters, dateFrom: event.target.value || undefined })} className="h-9 min-w-0 px-2 text-xs" aria-label="Published from" />
                <span className="text-xs text-muted-foreground" aria-hidden="true">–</span>
                <Input type="date" value={filters.dateTo ?? ''} min={filters.dateFrom || undefined} onChange={event => onChange({ ...filters, dateTo: event.target.value || undefined })} className="h-9 min-w-0 px-2 text-xs" aria-label="Published until" />
              </div>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sources</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SEARCH_SOURCE_OPTIONS.map(source => <label key={source.id} className="flex items-center gap-2 text-sm font-normal">
                <Checkbox checked={filters.sources.includes(source.id)} onCheckedChange={() => toggleSource(source.id)} aria-label={source.label} />
                <span className="min-w-0 truncate">{source.label}</span>
              </label>)}
            </div>
          </fieldset>
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <Button type="button" variant="ghost" size="sm" disabled={!active} onClick={() => onChange(DEFAULT_SEARCH_FILTERS)}>Reset filters</Button>
            <p className="text-xs text-muted-foreground">Tip: try <code className="font-mono">artist:</code>, <code className="font-mono">"exact phrase"</code>, or <code className="font-mono">-exclude</code></p>
          </div>
        </PopoverContent>
      </Popover>
      {activeChips.map(chip => <button
        key={`${chip.group}-${chip.label}`}
        type="button"
        onClick={() => removeChip(chip.group)}
        className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background py-1 pl-3 pr-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary"
        aria-label={`Remove filter ${chip.label}`}
      >
        <span className="truncate">{chip.label}</span>
        <X className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>)}
    </div>
  </div>;
}
