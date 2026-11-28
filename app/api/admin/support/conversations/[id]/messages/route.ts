import { isAdmin } from '@/lib/adminAuth';
import { announceMessage } from '@/lib/support/events';
import { cleanClientId, fail, json } from '@/lib/support/http';
import { cleanMessage, redactCardNumbers } from '@/lib/support/sanitize';
import { getConversation, insertMessage, supportSql, toAdminSummary } from '@/lib/support/store';
import { AttachmentError, storeAttachment } from '@/lib/support/upload';
import type { SupportAttachment } from '@/lib/support/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Support replies, optionally with an image or PDF (multipart form). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return fail('Not authorised.', 401);
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return fail('Not found.', 404);

  const form = await request.formData().catch(() => null);
  if (!form) return fail('Invalid request.', 400);

  // Staff are held to the same rules: no card numbers in the log.
  const { text } = redactCardNumbers(cleanMessage(form.get('body')));
  const clientId = cleanClientId(form.get('clientId'));
  const file = form.get('file');
  const hasFile = file instanceof File && file.size > 0;
  if (!text && !hasFile) return fail('Type a message or attach a file.', 400);

  try {
    const sql = await supportSql();
    if (!sql) return fail('No database configured.', 503);
    const conv = await getConversation(sql, id);
    if (!conv) return fail('Not found.', 404);

    let attachment: SupportAttachment | null = null;
    if (hasFile) {
      try {
        attachment = await storeAttachment(file as File, 'admin');
      } catch (error) {
        if (error instanceof AttachmentError) return fail(error.message, 400);
        throw error;
      }
    }

    const result = await insertMessage(sql, conv, {
      sender: 'admin',
      body: text,
      attachment,
      clientId,
      submitterKey: null,
    });
    if (!result.duplicate) await announceMessage(result.conversation, result.message);

    return json({ conversation: toAdminSummary(result.conversation), messages: [result.message] });
  } catch (error) {
    console.error('[admin/support] reply failed:', error);
    return fail('Could not send. The database may be unavailable.', 503);
  }
}
