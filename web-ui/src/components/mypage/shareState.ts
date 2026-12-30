/**
 * A share link that has passed its expiry still arrives on the bookmark. Treat
 * an unparseable date as live so a working link is never hidden by accident.
 */
export function isShareExpired(share: { expires_at?: string } | null): boolean {
  if (!share?.expires_at) return false;
  const at = new Date(share.expires_at).getTime();
  return Number.isFinite(at) && at <= Date.now();
}
