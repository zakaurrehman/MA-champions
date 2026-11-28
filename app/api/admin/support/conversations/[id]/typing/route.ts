import { isAdmin } from '@/lib/adminAuth';
import { announceTyping } from '@/lib/support/events';
import { fail, json } from '@/lib/support/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** "Support is typing…" for the customer. Real-time only; nothing is stored. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return fail('Not authorised.', 401);
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return fail('Not found.', 404);
  await announceTyping(id, 'admin');
  return json({ ok: true });
}
