import { getSessionUser } from '@/lib/session';
import { cookieConversationId, supportAvailable } from '@/lib/support/identity';
import { customerAccess } from '@/lib/support/access';
import { json, unavailable, withSupportCookie } from '@/lib/support/http';
import { realtimeClientConfig, supportOnline } from '@/lib/support/realtime';
import { listMessages, ordersForAccount, toCustomerConversation } from '@/lib/support/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Everything the chat widget needs to open: whether chat is on, real-time
 * settings, whether support is online, and — if this browser or account has
 * one — the conversation and its history.
 *
 * A first-time guest costs NO database query here. That matters because the
 * database is billed by time awake; only a visitor who already has a
 * conversation, or is signed in, causes a read.
 */
export async function GET(request: Request) {
  if (!supportAvailable()) return json({ enabled: false });

  const url = new URL(request.url);
  const wantMessages = url.searchParams.get('messages') === '1';
  const wantOrders = url.searchParams.get('orders') === '1';

  const base = {
    enabled: true,
    realtime: realtimeClientConfig(),
    online: await supportOnline(),
  };

  const [user, cookieId] = await Promise.all([getSessionUser(), cookieConversationId()]);
  if (!user && !cookieId) {
    return json({ ...base, user: null, conversation: null, messages: [], orders: [] });
  }

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    const { sql, conversation } = access;

    const [messages, orders] = await Promise.all([
      conversation && wantMessages ? listMessages(sql, conversation.id) : Promise.resolve([]),
      wantOrders && user ? ordersForAccount(sql, user.email) : Promise.resolve([]),
    ]);

    const res = json({
      ...base,
      user: user ? { name: user.name, email: user.email } : null,
      conversation: conversation ? toCustomerConversation(conversation) : null,
      messages,
      orders,
    });
    return conversation && access.needsCookie ? withSupportCookie(res, conversation.public_id) : res;
  } catch (error) {
    console.error('[support/session] failed:', error);
    return unavailable();
  }
}
