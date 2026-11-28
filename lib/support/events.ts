import 'server-only';
import { ADMIN_CHANNEL, conversationChannel } from './identity';
import { publish } from './realtime';
import { toAdminSummary, toCustomerConversation, type ConversationRow } from './store';
import type { SupportMessage } from './types';

/**
 * What each side hears, in one place.
 *
 *  - The customer's channel carries only their own conversation, shaped by
 *    toCustomerConversation() — never the admin view, which includes contact
 *    details and unverified order numbers.
 *  - The admin channel carries every conversation, for the inbox.
 *
 * Every event that is too large for Pusher degrades to `{ refetch: true }`,
 * which tells clients to load the new messages from the server.
 */

export async function announceMessage(conv: ConversationRow, message: SupportMessage) {
  const summary = toAdminSummary(conv);
  await Promise.all([
    publish(
      conversationChannel(conv.public_id),
      'message',
      { message, conversation: toCustomerConversation(conv) },
      { refetch: true }
    ),
    publish(ADMIN_CHANNEL, 'message', { conversation: summary, message }, { conversation: summary, refetch: true }),
  ]);
}

/** Status, order link or unread counts changed. */
export async function announceConversation(conv: ConversationRow) {
  await Promise.all([
    publish(conversationChannel(conv.public_id), 'conversation', {
      conversation: toCustomerConversation(conv),
    }),
    publish(ADMIN_CHANNEL, 'conversation', { conversation: toAdminSummary(conv) }),
  ]);
}

/** Read receipts: the OTHER side's ticks turn to "read". */
export async function announceRead(conv: ConversationRow, side: 'admin' | 'customer') {
  if (side === 'admin') {
    await Promise.all([
      publish(conversationChannel(conv.public_id), 'read', { adminReadId: Number(conv.admin_read_id) }),
      publish(ADMIN_CHANNEL, 'conversation', { conversation: toAdminSummary(conv) }),
    ]);
  } else {
    await publish(ADMIN_CHANNEL, 'read', {
      conversationId: conv.public_id,
      customerReadId: Number(conv.customer_read_id),
    });
  }
}

/*
 * Typing indicators touch no database at all. They are throttled per
 * conversation in memory so a held-down key cannot spend the real-time quota.
 */
const lastTyping = new Map<string, number>();
const TYPING_GAP_MS = 2000;

export async function announceTyping(publicId: string, from: 'admin' | 'customer') {
  const key = `${from}:${publicId}`;
  const now = Date.now();
  if (now - (lastTyping.get(key) ?? 0) < TYPING_GAP_MS) return;
  lastTyping.set(key, now);
  if (lastTyping.size > 5000) lastTyping.clear();

  await (from === 'customer'
    ? publish(ADMIN_CHANNEL, 'typing', { conversationId: publicId })
    : publish(conversationChannel(publicId), 'typing', {}));
}
