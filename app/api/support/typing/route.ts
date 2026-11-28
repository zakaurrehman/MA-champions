import { cookieConversationId } from '@/lib/support/identity';
import { announceTyping } from '@/lib/support/events';
import { json } from '@/lib/support/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * "Customer is typing…" for support. Authorised by the signed cookie alone and
 * never touches the database — this fires every couple of seconds while
 * someone types, and the database is billed by time awake.
 */
export async function POST() {
  const publicId = await cookieConversationId();
  if (!publicId) return json({ ok: false }, 401);
  await announceTyping(publicId, 'customer');
  return json({ ok: true });
}
