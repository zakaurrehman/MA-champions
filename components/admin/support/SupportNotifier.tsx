'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatIcon } from '@/components/support/icons';
import { useRealtimeChannel, useVisiblePolling } from '@/lib/support/client';
import { useToasts } from '@/lib/toast';
import {
  ADMIN_CHANNEL,
  type AdminConversationSummary,
  type AdminInboxCounts,
  type RealtimeClientConfig,
  type SupportMessage,
} from '@/lib/support/types';

/** Without real-time, how often other admin pages check for new messages. */
const POLL_MS = 60_000;

/**
 * Floating support button on every admin page except the inbox itself (which
 * holds its own subscription). Shows the unread count and announces new
 * customer messages wherever the admin happens to be working.
 */
export default function SupportNotifier() {
  const pathname = usePathname();
  const onInbox = pathname?.startsWith('/admin/support') ?? false;
  const [counts, setCounts] = useState<AdminInboxCounts | null>(null);
  const [realtime, setRealtime] = useState<RealtimeClientConfig | null>(null);
  const [ready, setReady] = useState(false);
  const push = useToasts((s) => s.push);
  const timer = useRef<number | undefined>(undefined);
  const previousUnread = useRef<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/support/unread', { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { counts: AdminInboxCounts | null; realtime: RealtimeClientConfig | null };
    const unread = data.counts?.unreadMessages ?? null;

    /*
     * Without real-time there are no per-message events, so announce the rise
     * in the unread count instead. (With real-time each message is announced
     * by name below, and this would only duplicate it.)
     */
    if (!data.realtime && unread !== null && previousUnread.current !== null && unread > previousUnread.current) {
      const n = unread - previousUnread.current;
      push(`${n} new support message${n === 1 ? '' : 's'}`, { label: 'Open', href: '/admin/support' });
    }
    previousUnread.current = unread;

    setCounts(data.counts);
    setRealtime(data.realtime);
    setReady(true);
  }, [push]);

  const loadSoon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), 700);
  }, [load]);

  useEffect(() => {
    if (!onInbox) void load();
  }, [onInbox, load]);

  useRealtimeChannel(
    onInbox ? null : realtime,
    onInbox || !realtime ? null : ADMIN_CHANNEL,
    {
      message: (data) => {
        const d = data as { conversation: AdminConversationSummary; message?: SupportMessage };
        loadSoon();
        if (d.message?.sender !== 'customer') return;
        const text = d.message.body || (d.message.attachment ? 'Sent an attachment' : 'New message');
        push(`${d.conversation.customerName}: ${text.slice(0, 80)}`, {
          label: 'Open',
          href: `/admin/support?c=${d.conversation.id}`,
        });
        if (
          document.visibilityState !== 'visible' &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          new Notification(`Support: ${d.conversation.customerName}`, { body: text.slice(0, 140), tag: d.conversation.id });
        }
      },
      conversation: loadSoon,
    },
    { onSynced: loadSoon }
  );

  useVisiblePolling(() => void load(), POLL_MS, ready && !onInbox && !realtime);

  // Toasts share this corner; CSS lifts them above the button.
  const shown = ready && !onInbox;
  useEffect(() => {
    if (!shown) return;
    document.body.dataset.supportLauncher = '';
    return () => {
      delete document.body.dataset.supportLauncher;
    };
  }, [shown]);

  if (!shown) return null;
  const unread = counts?.unreadMessages ?? 0;

  return (
    <Link
      href="/admin/support"
      aria-label={unread ? `Customer support, ${unread} unread` : 'Customer support'}
      className="fixed bottom-4 right-4 z-[65] flex items-center gap-2 rounded-full bg-primary py-3 pl-4 pr-5 text-on-primary shadow-[0_10px_30px_-8px_rgba(94,20,28,0.55)] transition-transform hover:scale-[1.03] motion-reduce:transition-none"
    >
      <ChatIcon className="h-5 w-5" />
      <span className="font-display text-sm uppercase tracking-wide">Support</span>
      {unread > 0 && (
        <span className="grid h-5 min-w-5 place-items-center rounded-full bg-gold px-1.5 text-[0.6875rem] font-bold text-on-accent">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
