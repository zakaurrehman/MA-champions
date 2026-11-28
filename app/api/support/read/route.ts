import { supportAvailable } from '@/lib/support/identity';
import { customerAccess } from '@/lib/support/access';
import { announceRead } from '@/lib/support/events';
import { fail, json, unavailable } from '@/lib/support/http';
import { markRead, toCustomerConversation } from '@/lib/support/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The customer has seen support's messages up to `upToId`: support's ticks turn to "read". */
export async function POST(request: Request) {
  if (!supportAvailable()) return fail('Chat is not available.', 503);

  const body = (await request.json().catch(() => ({}))) as { upToId?: unknown };
  const upToId = Math.max(0, Math.floor(Number(body.upToId) || 0));
  if (!upToId) return fail('Nothing to mark.', 400);

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    if (!access.conversation) return fail('No conversation.', 404);

    const before = Number(access.conversation.customer_read_id);
    const conversation = await markRead(access.sql, access.conversation, 'customer', upToId);
    if (Number(conversation.customer_read_id) > before) await announceRead(conversation, 'customer');

    return json({ conversation: toCustomerConversation(conversation) });
  } catch (error) {
    console.error('[support/read] failed:', error);
    return unavailable();
  }
}
