import { isAdmin } from '@/lib/adminAuth';
import { fail, json } from '@/lib/support/http';
import { realtimeClientConfig } from '@/lib/support/realtime';
import { adminCounts, supportSql } from '@/lib/support/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Unread totals for the admin notifier, plus the real-time settings it should
 * listen with. With real-time configured the notifier calls this once per page
 * and then only listens; without it, this is what it polls.
 */
export async function GET() {
  if (!(await isAdmin())) return fail('Not authorised.', 401);
  try {
    const sql = await supportSql();
    if (!sql) return json({ counts: null, realtime: null });
    return json({ counts: await adminCounts(sql), realtime: realtimeClientConfig() });
  } catch {
    return json({ counts: null, realtime: realtimeClientConfig() });
  }
}
