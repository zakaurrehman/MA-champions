import 'server-only';
import { revalidatePath, revalidateTag } from 'next/cache';
import { PRODUCTS_CACHE_TAG, REVIEWS_CACHE_TAG } from './cacheTags';

/**
 * Clears the cached storefront after a catalogue change.
 *
 * Every page that lists products is statically rendered, so without this an
 * admin edit — including a delete — never reaches the site until the next
 * deploy. The pages also carry a time-based `revalidate` as a safety net, but
 * waiting five minutes to see your own change is not an acceptable admin
 * experience, and a deleted product staying purchasable is worse than slow.
 *
 * Passing the dynamic route pattern with 'page' revalidates every instance of
 * that route, not just one — so all collections and all product pages clear.
 */
export function revalidateCatalogue(): void {
  /*
   * The catalogue itself is cached (see readProductsFromDb in lib/products.ts),
   * so it has to be cleared FIRST. Clearing the paths below without it would
   * just re-render every page from the old cached products.
   */
  try {
    revalidateTag(PRODUCTS_CACHE_TAG);
  } catch {
    // Same rule as below: the write already succeeded, never fail it over cache.
  }

  const paths: [string, 'page' | 'layout'][] = [
    ['/', 'page'],
    ['/collections', 'page'],
    ['/collections/[slug]', 'page'],
    ['/products/[slug]', 'page'],
    ['/custom', 'page'],
    ['/search', 'page'],
    ['/wishlist', 'page'],
    ['/pricing', 'page'],
    ['/sitemap.xml', 'page'],
  ];

  for (const [path, type] of paths) {
    try {
      revalidatePath(path, type);
    } catch {
      // Never let a cache miss fail the write that already succeeded.
    }
  }
}

/**
 * Clears cached reviews after a moderation change, so an approval (or a
 * removal) shows straight away instead of after the hourly refresh.
 *
 * /reviews has no time-based revalidate at all, so before this an approved
 * review never reached that page until the next deploy.
 */
export function revalidateReviews(): void {
  try {
    revalidateTag(REVIEWS_CACHE_TAG);
  } catch {
    // The moderation already succeeded; never fail it over cache.
  }

  const paths: [string, 'page'][] = [
    ['/', 'page'],
    ['/reviews', 'page'],
    ['/products/[slug]', 'page'],
  ];
  for (const [path, type] of paths) {
    try {
      revalidatePath(path, type);
    } catch {
      /* same rule */
    }
  }
}
