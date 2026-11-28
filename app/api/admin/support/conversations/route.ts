import { isAdmin } from '@/lib/adminAuth';
import { fail, json } from '@/lib/support/http';
import { adminCounts, adminList, supportSql, type InboxFilter } from '@/lib/support/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FILTERS: InboxFilter[] = ['all', 'open', 'pending', 'resolved', 'unread'];

/** The inbox: conversations (filtered, searched) plus the tab counts. */
export async function GET(request: Request) {
  if (!(await isAdmin())) return fail('Not authorised.', 401);

  const url = new URL(request.url);
  const filterRaw = url.searchParams.get('filter') ?? 'all';
  const filter = (FILTERS as string[]).includes(filterRaw) ? (filterRaw as InboxFilter) : 'all';
  const q = (url.searchParams.get('q') ?? '').slice(0, 100);

  try {
    const sql = await supportSql();
    if (!sql) return fail('No database configured.', 503);
    const [conversations, counts] = await Promise.all([
      adminList(sql, { filter, q }),
      adminCounts(sql),
    ]);
    return json({ conversations, counts });
  } catch (error) {
    console.error('[admin/support] list failed:', error);
    return fail('Could not load conversations. The database may be unavailable.', 503);
  }
}
