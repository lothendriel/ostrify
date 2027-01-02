import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  isSettingsSectionOpen,
  setSettingsSectionOpen,
  subscribeSettingsSections,
} from '@/lib/settingsSections';

interface CollapsibleSectionProps {
  /** Stable id, used to remember whether the section is open on this device. */
  id: string;
  title: string;
  children: ReactNode;
}

/** A section with a header button that shows or hides its content. Starts collapsed. */
export function CollapsibleSection({ id, title, children }: CollapsibleSectionProps) {
  const headerId = useId();
  const contentId = useId();
  const open = useSyncExternalStore(
    subscribeSettingsSections,
    () => isSettingsSectionOpen(id),
    () => false,
  );

  return (
    <section className="border-t pt-4 first:border-t-0 first:pt-0">
      <h3>
        <button
          type="button"
          id={headerId}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setSettingsSectionOpen(id, !open)}
          className="flex w-full items-center justify-between gap-3 rounded-md px-1 py-2 text-left text-sm font-semibold hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span>{title}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')}
          />
        </button>
      </h3>
      {/* Content stays mounted while hidden, so its state and in-flight queries are kept. */}
      <div id={contentId} role="region" aria-labelledby={headerId} hidden={!open} className="pt-2">
        {children}
      </div>
    </section>
  );
}

interface CollapsibleSectionControlsProps {
  /** Opens every section the page shows. */
  onExpandAll: () => void;
  /** Collapses every section the page shows. */
  onCollapseAll: () => void;
  /** True when every section is already open, or already collapsed: the button that would change nothing is switched off. */
  allExpanded?: boolean;
  allCollapsed?: boolean;
  className?: string;
}

/**
 * Expand or collapse every section at once. Which sections count as "every" is left to the page,
 * which also holds their state.
 */
export function CollapsibleSectionControls({ onExpandAll, onCollapseAll, allExpanded = false, allCollapsed = false, className }: CollapsibleSectionControlsProps) {
  return (
    <div className={cn('flex justify-end gap-2', className)}>
      <Button type="button" variant="outline" size="sm" disabled={allExpanded} onClick={onExpandAll}>
        Expand all
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={allCollapsed} onClick={onCollapseAll}>
        Collapse all
      </Button>
    </div>
  );
}
