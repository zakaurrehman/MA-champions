import type { Metadata } from 'next';
import AdminShell from '@/components/admin/AdminShell';
import SupportInbox from '@/components/admin/support/SupportInbox';
import { isAdmin } from '@/lib/adminAuth';
import { realtimeClientConfig } from '@/lib/support/realtime';
import { adminCounts, adminList, supportSql } from '@/lib/support/store';
import type { AdminConversationSummary, AdminInboxCounts } from '@/lib/support/types';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Support — Admin',
  robots: { index: false, follow: false, nocache: true },
};

type Loaded =
  | { state: 'ok'; conversations: AdminConversationSummary[]; counts: AdminInboxCounts }
  | { state: 'no-db' }
  | { state: 'down' };

async function load(): Promise<Loaded> {
  try {
    const sql = await supportSql();
    if (!sql) return { state: 'no-db' };
    const [conversations, counts] = await Promise.all([adminList(sql, {}), adminCounts(sql)]);
    return { state: 'ok', conversations, counts };
  } catch {
    return { state: 'down' };
  }
}

export default async function SupportPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  // Nothing is read until the caller is known to be an admin; AdminShell then
  // shows the sign-in form instead of the children for everyone else.
  const data = (await isAdmin()) ? await load() : null;
  const { c } = await searchParams;
  const selected = c && /^[A-Za-z0-9_-]{16,64}$/.test(c) ? c : null;

  return (
    <AdminShell
      title="Customer support"
      intro="Conversations from the chat on the website. New messages appear here as they arrive, and your replies show up in the customer's chat window."
    >
      {data?.state === 'ok' ? (
        <SupportInbox
          initialConversations={data.conversations}
          initialCounts={data.counts}
          realtime={realtimeClientConfig()}
          initialSelected={selected}
        />
      ) : data?.state === 'no-db' ? (
        <p className="text-sm text-muted">Connect a database to receive support conversations.</p>
      ) : (
        <p className="text-sm text-muted">
          Conversations cannot be loaded while the database is unavailable. Nothing has been lost.
        </p>
      )}
    </AdminShell>
  );
}
