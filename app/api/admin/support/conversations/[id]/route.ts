import { isAdmin } from '@/lib/adminAuth';
import { announceConversation, announceMessage, announceRead } from '@/lib/support/events';
import { fail, json } from '@/lib/support/http';
import {
  getConversation,
  listMessages,
  markRead,
  orderContext,
  setStatus,
  supportSql,
  toAdminSummary,
} from '@/lib/support/store';
import type { AdminConversationDetail } from '@/lib/support/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Params {
  params: Promise<{ id: string }>;
}

const validId = (id: string) => /^[A-Za-z0-9_-]{16,64}$/.test(id);

/** One conversation with its messages and the linked order. `?after=` for catch-up. */
export async function GET(request: Request, { params }: Params) {
  if (!(await isAdmin())) return fail('Not authorised.', 401);
  const { id } = await params;
  if (!validId(id)) return fail('Not found.', 404);
  const after = Math.max(0, Number(new URL(request.url).searchParams.get('after')) || 0);

  try {
    const sql = await supportSql();
    if (!sql) return fail('No database configured.', 503);
    const conv = await getConversation(sql, id);
    if (!conv) return fail('Not found.', 404);

    const [messages, order] = await Promise.all([
      listMessages(sql, conv.id, { afterId: after, limit: after ? 200 : 500 }),
      conv.order_ref ? orderContext(sql, conv.order_ref) : Promise.resolve(null),
    ]);

    const detail: AdminConversationDetail = {
      ...toAdminSummary(conv),
      customerReadId: Number(conv.customer_read_id),
      messages,
      order,
    };
    return json(detail);
  } catch (error) {
    console.error('[admin/support] detail failed:', error);
    return fail('Could not load the conversation.', 503);
  }
}

/**
 * Actions: `resolve`, `reopen`, `pending`, or `read` (with `upToId`).
 * None of these touch the order — an order is only ever marked paid from the
 * Orders page, after the payment has been checked.
 */
export async function POST(request: Request, { params }: Params) {
  if (!(await isAdmin())) return fail('Not authorised.', 401);
  const { id } = await params;
  if (!validId(id)) return fail('Not found.', 404);

  const body = (await request.json().catch(() => ({}))) as { action?: unknown; upToId?: unknown };
  const action = String(body.action ?? '');

  try {
    const sql = await supportSql();
    if (!sql) return fail('No database configured.', 503);
    const conv = await getConversation(sql, id);
    if (!conv) return fail('Not found.', 404);

    if (action === 'read') {
      const upToId = Math.max(0, Math.floor(Number(body.upToId) || 0));
      const before = Number(conv.admin_read_id);
      const updated = await markRead(sql, conv, 'admin', upToId);
      if (Number(updated.admin_read_id) > before) await announceRead(updated, 'admin');
      return json({ conversation: toAdminSummary(updated) });
    }

    const target =
      action === 'resolve' ? 'resolved' : action === 'reopen' ? 'open' : action === 'pending' ? 'pending' : null;
    if (!target) return fail('Unknown action.', 400);

    const { conversation, note } = await setStatus(sql, conv, target);
    if (note) await announceMessage(conversation, note);
    await announceConversation(conversation);
    return json({ conversation: toAdminSummary(conversation), messages: note ? [note] : [] });
  } catch (error) {
    console.error('[admin/support] action failed:', error);
    return fail('Could not update the conversation.', 503);
  }
}
