/**
 * Canonicalize user-derived names before use as filesystem keys or Map keys.
 * NTFS/APFS are case-insensitive, ext4 is not, APFS is Unicode-normalization-
 * insensitive — lowercase ASCII is the only safe intersection (IMPLEMENTATION §4.4).
 */
export function canonicalName(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function namesMatch(a: string, b: string): boolean {
  return canonicalName(a) === canonicalName(b);
}
