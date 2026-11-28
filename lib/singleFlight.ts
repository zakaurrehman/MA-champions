/**
 * Shares one in-flight call among everyone who asks for it at the same time.
 *
 * Why it exists: after an admin save, every product page is marked stale and
 * the next wave of visitors (crawlers especially) regenerates them all at
 * once. Each regeneration finds the cross-request cache empty — the first
 * query has not finished yet — so each sent its own. Measured locally: one
 * refresh of 17 pages sent 17 reviews queries and up to 14 full catalogue
 * reads (~0.4 MB each), all for identical data.
 *
 * Use it INSIDE an unstable_cache function, around the database call only, so
 * every caller still goes through unstable_cache and its page still records
 * the cache tags that revalidateTag() relies on. Only the query is shared.
 *
 * A rejection is shared too, and the slot clears as soon as the call settles,
 * so the next caller always starts fresh.
 */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inflight: Promise<T> | null = null;
  return () => {
    inflight ??= fn().finally(() => {
      inflight = null;
    });
    return inflight;
  };
}
