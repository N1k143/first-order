/** A bounded window keeps the existing numbered controls usable on large lists. */
export function pageWindow(page: number, total: number, width = 5): number[] {
  const count = Math.max(0, Math.floor(total));
  const start = Math.max(1, Math.min(page - Math.floor(width / 2), count - width + 1));
  return Array.from({ length: Math.min(width, count) }, (_, index) => start + index);
}
