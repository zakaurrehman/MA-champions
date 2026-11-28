import { isAdmin } from '@/lib/adminAuth';
import { ADMIN_CHANNEL, conversationIdFromChannel, cookieConversationId } from '@/lib/support/identity';
import { authorizeChannel } from '@/lib/support/realtime';
import { fail, json } from '@/lib/support/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Signs private real-time subscriptions. This is the gate that keeps one
 * customer from listening to another's conversation:
 *
 *  - `private-support-admin` (every conversation): admins only.
 *  - `private-support-c-<id>`: the browser whose signed cookie names that
 *    conversation, or an admin.
 *
 * Anything else is refused. The customer check is the signed cookie, so it
 * costs no database query.
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const socketId = String(form?.get('socket_id') ?? '');
  const channel = String(form?.get('channel_name') ?? '');
  if (!/^\d+\.\d+$/.test(socketId) || !channel) return fail('Invalid request.', 400);

  let allowed = false;
  if (channel === ADMIN_CHANNEL) {
    allowed = await isAdmin();
  } else {
    const id = conversationIdFromChannel(channel);
    if (id) allowed = (await cookieConversationId()) === id || (await isAdmin());
  }
  if (!allowed) return fail('Not allowed.', 403);

  const auth = authorizeChannel(socketId, channel);
  return auth ? json(auth) : fail('Real-time is not configured.', 503);
}
