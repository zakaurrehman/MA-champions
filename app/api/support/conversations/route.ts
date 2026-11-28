import { supportAvailable, newPublicId, submitterKey } from '@/lib/support/identity';
import { customerAccess } from '@/lib/support/access';
import { announceMessage } from '@/lib/support/events';
import { cleanClientId, fail, json, unavailable, withSupportCookie } from '@/lib/support/http';
import { normaliseRef, orderIsProven } from '@/lib/support/orders';
import { cleanLine, cleanMessage, redactCardNumbers } from '@/lib/support/sanitize';
import {
  createConversation,
  insertMessage,
  orderNote,
  recentConversationCount,
  recentMessageCounts,
  toCustomerConversation,
} from '@/lib/support/store';
import { SUPPORT_TOPICS, type SupportMessage } from '@/lib/support/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/*
 * Per connection. Enough that customers sharing one IP (a mobile carrier, an
 * office) are not turned away; low enough that a script cannot flood the inbox.
 * A returning customer reuses their conversation and never counts here.
 */
const NEW_CONVERSATIONS_PER_HOUR = 5;
const MESSAGES_PER_MINUTE = 15;

/**
 * Starts a conversation. Needs a name and a message — and nothing else. An
 * email or phone is optional on purpose: the customers this exists for are the
 * ones whose contact details were wrong.
 *
 * If this browser (or account) already has a conversation, the message is
 * added to it instead of starting a second thread.
 */
export async function POST(request: Request) {
  if (!supportAvailable()) return fail('Chat is not available.', 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('Invalid request.', 400);
  }

  const name = cleanLine(body.name, 80);
  const contact = cleanLine(body.contact, 120) || null;
  const topicRaw = String(body.topic ?? '');
  const topic = SUPPORT_TOPICS.some((t) => t.id === topicRaw) ? topicRaw : null;
  const orderRef = normaliseRef(body.orderRef);
  const orderToken = typeof body.orderToken === 'string' ? body.orderToken.slice(0, 200) : null;
  const clientId = cleanClientId(body.clientId);
  const cleaned = cleanMessage(body.message);

  if (name.length < 1) return fail('Please tell us your name.', 400);
  if (cleaned.length < 2) return fail('Please tell us what you need help with.', 400);

  const { text, redacted } = redactCardNumbers(cleaned);
  const key = submitterKey(request);

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    const { sql, user } = access;

    const counts = await recentMessageCounts(sql, key);
    if (counts.minute >= MESSAGES_PER_MINUTE) {
      return fail('You are sending messages very quickly. Please wait a moment.', 429);
    }

    let conversation = access.conversation;
    const isNew = !conversation;

    if (!conversation) {
      if ((await recentConversationCount(sql, key, 60)) >= NEW_CONVERSATIONS_PER_HOUR) {
        return fail('Too many new conversations from this connection. Please try again later.', 429);
      }
      const verified = orderRef ? await orderIsProven(sql, orderRef, orderToken, user) : false;
      conversation = await createConversation(sql, {
        publicId: newPublicId(),
        name,
        contact,
        sub: user?.sub ?? null,
        email: user?.email ?? null,
        orderRef,
        orderVerified: verified,
        topic,
        submitterKey: key,
      });
    }

    const sent: SupportMessage[] = [];
    const first = await insertMessage(sql, conversation, {
      sender: 'customer',
      body: text,
      attachment: null,
      clientId,
      submitterKey: key,
    });
    conversation = first.conversation;
    sent.push(first.message);

    // A conversation that starts with an order says so in the thread, exactly
    // as linking one later does — and keeps that number searchable for good.
    if (isNew && orderRef && !first.duplicate) {
      const note = await insertMessage(sql, conversation, {
        sender: 'system',
        body: orderNote(orderRef, conversation.order_verified),
        attachment: null,
        clientId: null,
        submitterKey: null,
      });
      conversation = note.conversation;
      sent.push(note.message);
    }

    if (redacted) {
      const note = await insertMessage(sql, conversation, {
        sender: 'system',
        body: 'A card number was removed from your message to keep it safe. We never need your card details.',
        attachment: null,
        clientId: null,
        submitterKey: null,
      });
      conversation = note.conversation;
      sent.push(note.message);
    }

    if (!first.duplicate) {
      for (const message of sent) await announceMessage(conversation, message);
    }

    const res = json(
      { conversation: toCustomerConversation(conversation), messages: sent, created: isNew },
      isNew ? 201 : 200
    );
    return withSupportCookie(res, conversation.public_id);
  } catch (error) {
    console.error('[support/conversations] failed:', error);
    return unavailable();
  }
}
