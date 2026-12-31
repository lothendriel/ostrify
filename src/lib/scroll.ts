/**
 * Bring an element to the top of its scroll area. The jump is not animated when the visitor has
 * asked for reduced motion.
 */
export function scrollToElement(target: Element | null): void {
  if (!target) return;
  const reduceMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
}
