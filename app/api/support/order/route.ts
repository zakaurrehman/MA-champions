import { supportAvailable } from '@/lib/support/identity';
import { customerAccess } from '@/lib/support/access';
import { announceConversation, announceMessage } from '@/lib/support/events';
import { fail, json, unavailable } from '@/lib/support/http';
import { normaliseRef, orderIsProven } from '@/lib/support/orders';
import { linkOrder, toCustomerConversation } from '@/lib/support/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Attaches an order to the caller's conversation.
 *
 * With proof (the order's access token, or the order is on their account) it
 * is linked as theirs. Without proof it is recorded as "mentioned" for support
 * to check — and the customer is NOT shown anything about that order, so
 * typing someone else's reference reveals nothing.
 */
export async function POST(request: Request) {
  if (!supportAvailable()) return fail('Chat is not available.', 503);

  const body = (await request.json().catch(() => ({}))) as { ref?: unknown; token?: unknown };
  const ref = normaliseRef(body.ref);
  if (!ref) return fail('Order numbers look like MA-7QK2F.', 400);
  const token = typeof body.token === 'string' ? body.token.slice(0, 200) : null;

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    if (!access.conversation) return fail('Start a conversation first.', 404);

    const verified = await orderIsProven(access.sql, ref, token, access.user);
    const { conversation, note } = await linkOrder(access.sql, access.conversation, ref, verified);
    if (note) await announceMessage(conversation, note);
    else await announceConversation(conversation);

    return json({
      conversation: toCustomerConversation(conversation),
      messages: note ? [note] : [],
      verified,
    });
  } catch (error) {
    console.error('[support/order] failed:', error);
    return unavailable();
  }
}
