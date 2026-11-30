import { useEffect, useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/** Scroll positions by history entry, so Back returns to where the user was. */
const scrollPositions = new Map<string, number>();

/** The app's main content scrolls inside a Radix ScrollArea, not the window. */
function scrollContainer(): { scrollTop(): number; scrollTo(top: number): void; target: EventTarget } {
  const viewport = document.querySelector<HTMLElement>('.app-content-scroll [data-slot="scroll-area-viewport"]');
  if (viewport) return { target: viewport, scrollTop: () => viewport.scrollTop, scrollTo: top => viewport.scrollTo({ top, behavior: 'instant' as ScrollBehavior }) };
  return { target: window, scrollTop: () => window.scrollY, scrollTo: top => window.scrollTo({ top, behavior: 'instant' as ScrollBehavior }) };
}

export function ScrollToTop() {
  const location = useLocation();
  const navigationType = useNavigationType();

  // Record scroll changes for the current entry. The page is measured when it
  // changes, not at unmount, because the new route has already rendered by then.
  useEffect(() => {
    const container = scrollContainer();
    const record = () => scrollPositions.set(location.key, container.scrollTop());
    container.target.addEventListener('scroll', record, { passive: true });
    return () => container.target.removeEventListener('scroll', record);
  }, [location.key]);

  // Back/forward restores the saved position; a new navigation starts at the top.
  useLayoutEffect(() => {
    const container = scrollContainer();
    const saved = navigationType === 'POP' ? scrollPositions.get(location.key) : undefined;
    container.scrollTo(saved ?? 0);
    if (saved === undefined && container.target === window) window.scrollTo(0, 0);
  }, [location.key, navigationType]);

  return null;
}
