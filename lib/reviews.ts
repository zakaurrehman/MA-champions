/**
 * Review access. Same boundary rules as `lib/products.ts`.
 *
 * There are currently no reviews. Sections that display them return null rather
 * than rendering an empty shell or placeholder testimonials — see the warning
 * in data/reviews.json before adding anything here.
 */

import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import raw from '@/data/reviews.json';
import { db } from './db';
import { REVIEWS_CACHE_TAG } from './cacheTags';
import { singleFlight } from './singleFlight';

export interface Review {
  id: string;
  name: string;
  location?: string;
  rating: number;
  date: string;
  title: string;
  body: string;
  productSlug?: string;
  verified: boolean;
  photo?: string;
  /**
   * Customer-uploaded photos. Only ever populated from approved rows — the
   * query below filters on status, so an unapproved review's photos are not
   * merely hidden by the UI, they never leave the database.
   */
  photos: string[];
}

interface ReviewRow {
  id: number | string;
  author_name: string;
  rating: number;
  title: string | null;
  body: string;
  verified: boolean;
  photos: unknown;
  product_slug: string;
  created_at: string | Date;
}

/**
 * Reviews come from Postgres when DATABASE_URL is set, and fall back to the
 * JSON seed otherwise so local and preview builds still work. Only APPROVED
 * rows are ever read — pending submissions are invisible until moderated.
 */
const withPhotos = (list: unknown): Review[] =>
  (list as Review[]).map((r) => ({ ...r, photos: Array.isArray(r.photos) ? r.photos : [] }));

const toReview = (r: ReviewRow, photos: boolean): Review => ({
  id: String(r.id),
  name: r.author_name,
  rating: r.rating,
  date: new Date(r.created_at).toISOString().slice(0, 10),
  title: r.title ?? '',
  body: r.body,
  productSlug: r.product_slug,
  verified: r.verified,
  // JSONB comes back parsed, but a legacy row predating the column is null.
  photos: photos && Array.isArray(r.photos) ? (r.photos as string[]) : [],
});

/**
 * Approved reviews, read from Postgres and cached ACROSS requests — the same
 * treatment the catalogue gets in lib/products.ts, for the same reason.
 *
 * This used to run on every render. Every product page, the homepage and
 * /reviews call it, and those pages regenerate every five minutes whenever
 * anyone (including a crawler) visits, so one sweep of the 80-odd product
 * pages was 80-odd queries. That kept the database awake around the clock,
 * which spends the provider's monthly allowance — and once that runs out the
 * provider blocks every query, orders and admin sign-in included.
 *
 * Now it is one query per hour at most, plus one whenever an admin moderates a
 * review: revalidateReviews() in lib/revalidate.ts clears the tag, so an
 * approval still shows immediately.
 *
 * It THROWS on failure instead of returning the fallback, on purpose:
 * unstable_cache stores only what a function returns, and caching the empty
 * seed for an hour after one blip would hide every real review.
 */
/**
 * The query itself, shared between concurrent cache misses (see
 * lib/singleFlight.ts): a burst of page regenerations sends one query, not one
 * per page.
 */
const queryReviews = singleFlight(async (): Promise<Review[]> => {
  const sql = db();
  if (!sql) throw new Error('no database configured');

  try {
    const rows = (await sql`
      SELECT id, product_slug, author_name, rating, title, body, verified, photos, created_at
      FROM reviews
      WHERE status = 'approved'
      ORDER BY created_at DESC
      LIMIT 500
    `) as unknown as ReviewRow[];
    return rows.map((r) => toReview(r, true));
  } catch (error) {
    /*
     * A database created before review photos existed has no photos column,
     * so the select above fails with 42703. Retry without it rather than
     * dropping every real review back to the JSON seed — the reviews matter
     * more than the photos, and the write path repairs the column on the next
     * submission.
     */
    if ((error as { code?: string })?.code !== '42703') throw error;

    const rows = (await sql`
      SELECT id, product_slug, author_name, rating, title, body, verified, created_at
      FROM reviews
      WHERE status = 'approved'
      ORDER BY created_at DESC
      LIMIT 500
    `) as unknown as ReviewRow[];
    return rows.map((r) => toReview(r, false));
  }
});

const readReviewsFromDb = unstable_cache(() => queryReviews(), ['reviews-v1'], {
  tags: [REVIEWS_CACHE_TAG],
  revalidate: 3600,
});

/**
 * Wrapped in React's `cache` so a page that asks for reviews more than once
 * (list, aggregate, structured data) still makes one call per render.
 */
const loadReviews = cache(async (): Promise<Review[]> => {
  if (!db()) return withPhotos(raw.reviews);

  try {
    return await readReviewsFromDb();
  } catch (error) {
    // A database blip must not take the product page down with it.
    console.error('[reviews] database read failed, falling back to seed:', error);
    return withPhotos(raw.reviews);
  }
});

export async function getReviews(limit?: number): Promise<Review[]> {
  const all = await loadReviews();
  const sorted = all.slice().sort((a, b) => b.date.localeCompare(a.date));
  return limit ? sorted.slice(0, limit) : sorted;
}

export async function getReviewsForProduct(slug: string): Promise<Review[]> {
  const all = await loadReviews();
  return all.filter((r) => r.productSlug === slug);
}

/** Aggregate rating for JSON-LD. Returns null when there is nothing to average. */
export async function getAggregateRating(): Promise<{ value: number; count: number } | null> {
  const all = await loadReviews();
  if (all.length === 0) return null;
  const value = all.reduce((sum, r) => sum + r.rating, 0) / all.length;
  return { value: Math.round(value * 10) / 10, count: all.length };
}
