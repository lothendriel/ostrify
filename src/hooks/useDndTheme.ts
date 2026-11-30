import { useEffect, useState } from 'react';

function readDnd(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('palette-dnd');
}

/** True while the Dungeons & Dragons palette is applied, so its logo and play button can be swapped in. */
export function useDndTheme(): boolean {
  const [active, setActive] = useState<boolean>(readDnd);

  useEffect(() => {
    const observer = new MutationObserver(() => setActive(readDnd()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    setActive(readDnd());
    return () => observer.disconnect();
  }, []);

  return active;
}
