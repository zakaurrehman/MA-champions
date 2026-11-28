import { submitterKey, supportAvailable } from '@/lib/support/identity';
import { customerAccess } from '@/lib/support/access';
import { announceMessage } from '@/lib/support/events';
import { cleanClientId, fail, json, unavailable, withSupportCookie } from '@/lib/support/http';
import { cleanMessage, redactCardNumbers } from '@/lib/support/sanitize';
import {
  insertMessage,
  listMessages,
  recentMessageCounts,
  toCustomerConversation,
} from '@/lib/support/store';
import { AttachmentError, storeAttachment } from '@/lib/support/upload';
import type { SupportAttachment, SupportMessage } from '@/lib/support/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MESSAGES_PER_MINUTE = 15;
const MESSAGES_PER_HOUR = 150;
const ATTACHMENTS_PER_HOUR = 20;

/**
 * GET: the caller's messages. `?after=<id>` returns only newer ones — used to
 * catch up after a reconnect, and by the polling fallback.
 */
export async function GET(request: Request) {
  if (!supportAvailable()) return fail('Chat is not available.', 503);
  const after = Math.max(0, Number(new URL(request.url).searchParams.get('after')) || 0);

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    if (!access.conversation) return fail('No conversation yet.', 404);

    const messages = await listMessages(access.sql, access.conversation.id, { afterId: after });
    const res = json({ conversation: toCustomerConversation(access.conversation), messages });
    return access.needsCookie ? withSupportCookie(res, access.conversation.public_id) : res;
  } catch (error) {
    console.error('[support/messages] read failed:', error);
    return unavailable();
  }
}

/** POST: send a message, optionally with an image or PDF (multipart form). */
export async function POST(request: Request) {
  if (!supportAvailable()) return fail('Chat is not available.', 503);

  const form = await request.formData().catch(() => null);
  if (!form) return fail('Invalid request.', 400);

  const cleaned = cleanMessage(form.get('body'));
  const clientId = cleanClientId(form.get('clientId'));
  const file = form.get('file');
  const hasFile = file instanceof File && file.size > 0;
  if (!cleaned && !hasFile) return fail('Type a message or attach a file.', 400);

  const { text, redacted } = redactCardNumbers(cleaned);
  const key = submitterKey(request);

  try {
    const access = await customerAccess();
    if (!access) return unavailable();
    let conversation = access.conversation;
    if (!conversation) return fail('Start a conversation first.', 404);
    const { sql } = access;

    const counts = await recentMessageCounts(sql, key);
    if (counts.minute >= MESSAGES_PER_MINUTE || counts.hour >= MESSAGES_PER_HOUR) {
      return fail('You are sending messages very quickly. Please wait a moment.', 429);
    }
    if (hasFile && counts.attachmentsHour >= ATTACHMENTS_PER_HOUR) {
      return fail('That is a lot of files in a short time. Please wait a little before sending more.', 429);
    }

    let attachment: SupportAttachment | null = null;
    if (hasFile) {
      try {
        attachment = await storeAttachment(file as File, 'customer');
      } catch (error) {
        if (error instanceof AttachmentError) return fail(error.message, 400);
        throw error;
      }
    }

    const sent: SupportMessage[] = [];
    const result = await insertMessage(sql, conversation, {
      sender: 'customer',
      body: text,
      attachment,
      clientId,
      submitterKey: key,
    });
    conversation = result.conversation;
    sent.push(result.message);

    if (redacted && !result.duplicate) {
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

    if (!result.duplicate) {
      for (const message of sent) await announceMessage(conversation, message);
    }

    return json({ conversation: toCustomerConversation(conversation), messages: sent });
  } catch (error) {
    console.error('[support/messages] send failed:', error);
    return unavailable();
  }
}
