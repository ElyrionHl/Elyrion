/** The same URL without its #fragment, or null when it has none. */
export function withoutHash(pathname: string, search: string, hash: string): string | null {
  if (!hash) return null;
  return `${pathname}${search}`;
}

/** The element id a #fragment points at, decoded; null when empty or malformed. */
export function hashTarget(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
