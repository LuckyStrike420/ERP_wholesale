/**
 * The one list of pages that are switched off (unused modules).
 * Hidden pages get no route, no menu item and no command-palette entry.
 * To bring a module back, remove its prefix here.
 */
export const HIDDEN_PREFIXES: readonly string[] = [
  "/approvals", "/reports", "/commissions", "/prices", "/customers/health", "/admin/permissions", "/admin/approvals",
];

/** true when the path is a hidden prefix or below it ("/pricesx" is not below "/prices") */
export function isHidden(path: string): boolean {
  const p = path.split(/[?#]/)[0];
  return HIDDEN_PREFIXES.some(prefix => p === prefix || p.startsWith(prefix + "/"));
}
