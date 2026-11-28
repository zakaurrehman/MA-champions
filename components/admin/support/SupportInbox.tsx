'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Composer from '@/components/support/Composer';
import MessageList from '@/components/support/MessageList';
import { ArrowLeftIcon, ChatIcon, ReceiptIcon } from '@/components/support/icons';
import {
  formatAgo,
  lastConfirmedId,
  mergeMessages,
  newClientId,
  useRealtimeChannel,
  useVisiblePolling,
  type LinkState,
  type UiMessage,
} from '@/lib/support/client';
import {
  ADMIN_CHANNEL,
  SUPPORT_TOPICS,
  type AdminConversationDetail,
  type AdminConversationSummary,
  type AdminInboxCounts,
  type RealtimeClientConfig,
  type SupportMessage,
  type SupportStatus,
} from '@/lib/support/types';
import { useToasts } from '@/lib/toast';
import { formatPrice } from '@/lib/format';

type Filter = 'all' | SupportStatus | 'unread';

interface Props {
  initialConversations: AdminConversationSummary[];
  initialCounts: AdminInboxCounts;
  realtime: RealtimeClientConfig | null;
  initialSelected: string | null;
}

/** Without real-time, how often an open inbox checks for news. */
const POLL_MS = 6000;

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'open', label: 'Open' },
  { id: 'pending', label: 'Pending' },
  { id: 'resolved', label: 'Resolved' },
];

// Theme tokens only: the site's light/dark toggle sets data-theme, which
// Tailwind's `dark:` variant does not follow here.
const STATUS_STYLE: Record<SupportStatus, string> = {
  open: 'bg-primary/15 text-link',
  pending: 'bg-gold/20 text-ink',
  resolved: 'bg-line text-muted',
};
const STATUS_LABEL: Record<SupportStatus, string> = {
  open: 'Open',
  pending: 'Waiting on customer',
  resolved: 'Resolved',
};

const topicLabel = (id: string | null) => SUPPORT_TOPICS.find((t) => t.id === id)?.label ?? null;

function matchesFilter(c: AdminConversationSummary, filter: Filter) {
  if (filter === 'all') return true;
  if (filter === 'unread') return c.unreadAdmin > 0;
  return c.status === filter;
}

/**
 * The support inbox: every conversation, live.
 *
 * With real-time configured it holds ONE subscription — the admin channel —
 * which carries every new message, status change, read receipt and typing
 * signal for all conversations. Without it, it polls while the tab is visible.
 */
export default function SupportInbox({ initialConversations, initialCounts, realtime, initialSelected }: Props) {
  const [conversations, setConversations] = useState(initialConversations);
  const [counts, setCounts] = useState(initialCounts);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(initialSelected);
  const [detail, setDetail] = useState<AdminConversationDetail | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [link, setLink] = useState<LinkState>(realtime ? 'connecting' : 'offline');
  const [showDetails, setShowDetails] = useState(false);
  const [notice, setNotice] = useState('');
  const [alertsPermission, setAlertsPermission] = useState<NotificationPermission | 'unsupported'>('unsupported');
  const push = useToasts((s) => s.push);

  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const filterRef = useRef({ filter, query });
  filterRef.current = { filter, query };
  const lastReadSent = useRef(0);

  useEffect(() => {
    setAlertsPermission(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  }, []);

  /* ---------- list ---------- */

  const loadList = useCallback(async () => {
    const { filter: f, query: q } = filterRef.current;
    const params = new URLSearchParams({ filter: f, q });
    const res = await fetch(`/api/admin/support/conversations?${params}`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { conversations: AdminConversationSummary[]; counts: AdminInboxCounts };
    setConversations(data.conversations);
    setCounts(data.counts);
  }, []);

  // Search is debounced; filters apply at once.
  useEffect(() => {
    const t = window.setTimeout(() => void loadList(), query ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [filter, query, loadList]);

  /** Applies a changed conversation to the list without a round trip. */
  const upsert = useCallback((summary: AdminConversationSummary) => {
    setConversations((list) => {
      const { filter: f, query: q } = filterRef.current;
      const without = list.filter((c) => c.id !== summary.id);
      // While searching, the server decides what matches; just update in place.
      if (q) return list.some((c) => c.id === summary.id) ? list.map((c) => (c.id === summary.id ? summary : c)) : list;
      if (!matchesFilter(summary, f) && summary.id !== selectedRef.current) return without;
      return [summary, ...without].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    });
    if (selectedRef.current === summary.id) {
      setDetail((d) => (d ? { ...d, ...summary } : d));
    }
  }, []);

  // Counts are cheap to fetch and easy to get wrong locally; refresh after changes.
  const countsTimer = useRef<number | undefined>(undefined);
  const refreshCountsSoon = useCallback(() => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(async () => {
      const res = await fetch('/api/admin/support/unread', { cache: 'no-store' }).catch(() => null);
      if (!res?.ok) return;
      const data = (await res.json()) as { counts: AdminInboxCounts | null };
      if (data.counts) setCounts(data.counts);
    }, 800);
  }, []);

  /* ---------- one conversation ---------- */

  const loadDetail = useCallback(async (id: string, after = 0) => {
    const res = await fetch(`/api/admin/support/conversations/${id}${after ? `?after=${after}` : ''}`, {
      cache: 'no-store',
    }).catch(() => null);
    if (!res?.ok || selectedRef.current !== id) return;
    const data = (await res.json()) as AdminConversationDetail;
    if (after) {
      setDetail((d) => (d ? { ...data, messages: [], order: data.order ?? d.order } : data));
      setMessages((current) => mergeMessages(current, data.messages));
    } else {
      setDetail({ ...data, messages: [] });
      setMessages(data.messages);
    }
  }, []);

  useEffect(() => {
    lastReadSent.current = 0;
    setShowDetails(false);
    setNotice('');
    if (!selectedId) {
      setDetail(null);
      setMessages([]);
      return;
    }
    setLoadingDetail(true);
    setMessages([]);
    setDetail(null);
    void loadDetail(selectedId).finally(() => setLoadingDetail(false));
    // Keep the URL shareable/bookmarkable without a navigation.
    const url = new URL(window.location.href);
    url.searchParams.set('c', selectedId);
    window.history.replaceState(null, '', url);
  }, [selectedId, loadDetail]);

  // Reading a conversation marks the customer's messages as read for them (✓✓).
  useEffect(() => {
    if (!detail || document.visibilityState !== 'visible') return;
    const lastFromCustomer = messages.reduce(
      (max, m) => (m.sender === 'customer' && !m.pending && m.id > max ? m.id : max),
      0
    );
    // Nothing new since the last receipt, or the server already has it all read.
    if (lastFromCustomer <= lastReadSent.current || detail.unreadAdmin === 0) return;
    lastReadSent.current = lastFromCustomer;
    const id = detail.id;
    void fetch(`/api/admin/support/conversations/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'read', upToId: lastFromCustomer }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { conversation?: AdminConversationSummary } | null) => {
        if (data?.conversation) upsert(data.conversation);
        refreshCountsSoon();
      })
      .catch(() => {
        lastReadSent.current = 0;
      });
  }, [detail, messages, upsert, refreshCountsSoon]);

  /* ---------- real-time ---------- */

  const alertNew = useCallback(
    (summary: AdminConversationSummary, message: SupportMessage) => {
      const viewing = selectedRef.current === summary.id && document.visibilityState === 'visible';
      if (viewing) return;
      const text = message.body || (message.attachment ? 'Sent an attachment' : 'New message');
      push(`${summary.customerName}: ${text.slice(0, 80)}`, { label: 'Open', href: `/admin/support?c=${summary.id}` });
      if (
        document.visibilityState !== 'visible' &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        new Notification(`Support: ${summary.customerName}`, { body: text.slice(0, 140), tag: summary.id });
      }
    },
    [push]
  );

  const onMessage = useCallback(
    (data: unknown) => {
      const d = data as { conversation: AdminConversationSummary; message?: SupportMessage; refetch?: boolean };
      upsert(d.conversation);
      refreshCountsSoon();
      setTyping((t) => {
        if (!(d.conversation.id in t)) return t;
        const next = { ...t };
        delete next[d.conversation.id];
        return next;
      });
      if (selectedRef.current === d.conversation.id) {
        if (d.message && !d.refetch) setMessages((current) => mergeMessages(current, [d.message!]));
        else void loadDetail(d.conversation.id, lastConfirmedId(messagesRef.current));
      }
      if (d.message?.sender === 'customer') alertNew(d.conversation, d.message);
    },
    [upsert, refreshCountsSoon, loadDetail, alertNew]
  );

  useRealtimeChannel(
    realtime,
    realtime ? ADMIN_CHANNEL : null,
    {
      message: onMessage,
      conversation: (data) => {
        upsert((data as { conversation: AdminConversationSummary }).conversation);
        refreshCountsSoon();
      },
      read: (data) => {
        const { conversationId, customerReadId } = data as { conversationId: string; customerReadId: number };
        if (selectedRef.current === conversationId) {
          setDetail((d) => (d ? { ...d, customerReadId: Math.max(d.customerReadId, customerReadId) } : d));
        }
      },
      typing: (data) => {
        const { conversationId } = data as { conversationId: string };
        setTyping((t) => ({ ...t, [conversationId]: Date.now() }));
      },
    },
    {
      onState: setLink,
      // After any reconnect, catch up on everything missed.
      onSynced: () => {
        void loadList();
        const id = selectedRef.current;
        if (id) void loadDetail(id, lastConfirmedId(messagesRef.current));
      },
    }
  );

  // Typing indicators expire on their own.
  useEffect(() => {
    if (Object.keys(typing).length === 0) return;
    const t = window.setInterval(() => {
      setTyping((current) => {
        const now = Date.now();
        const next = Object.fromEntries(Object.entries(current).filter(([, at]) => now - at < 4500));
        return Object.keys(next).length === Object.keys(current).length ? current : next;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [typing]);

  // Fallback without real-time: poll while this tab is visible.
  useVisiblePolling(
    () => {
      void loadList();
      const id = selectedRef.current;
      if (id) void loadDetail(id, lastConfirmedId(messagesRef.current));
    },
    POLL_MS,
    !realtime
  );

  // Unread count in the tab title, so it is visible from another tab.
  useEffect(() => {
    const base = 'Support — Admin';
    document.title = counts.unreadMessages > 0 ? `(${counts.unreadMessages}) ${base}` : base;
  }, [counts.unreadMessages]);

  /* ---------- actions ---------- */

  const send = useCallback(
    async (body: string, file: File | null, retryOf?: UiMessage) => {
      const id = selectedRef.current;
      if (!id) return;
      const clientId = retryOf?.clientId ?? newClientId();
      const localPreview = file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
      const optimistic: UiMessage = {
        id: Number.MAX_SAFE_INTEGER,
        sender: 'admin',
        body,
        attachment: file ? { url: localPreview ?? '', type: file.type, name: file.name, size: file.size } : null,
        createdAt: new Date().toISOString(),
        clientId,
        pending: 'sending',
        localPreview,
        retry: { body, file },
      };
      setMessages((current) =>
        retryOf ? current.map((m) => (m.clientId === clientId ? optimistic : m)) : [...current, optimistic]
      );
      setNotice('');

      const form = new FormData();
      form.append('body', body);
      form.append('clientId', clientId);
      if (file) form.append('file', file);

      const failed = (message: string) => {
        setMessages((current) => current.map((m) => (m.clientId === clientId ? { ...m, pending: 'failed' } : m)));
        setNotice(message);
      };
      try {
        const res = await fetch(`/api/admin/support/conversations/${id}/messages`, { method: 'POST', body: form });
        if (res.status === 413) return failed('That file is too large to send.');
        const data = (await res.json().catch(() => ({}))) as {
          conversation?: AdminConversationSummary;
          messages?: SupportMessage[];
          error?: string;
        };
        if (!res.ok) return failed(data.error ?? 'Not sent.');
        if (data.conversation) upsert(data.conversation);
        if (selectedRef.current === id) setMessages((current) => mergeMessages(current, data.messages ?? []));
        refreshCountsSoon();
      } catch {
        failed('No connection — tap the message to retry.');
      }
    },
    [upsert, refreshCountsSoon]
  );

  const act = useCallback(
    async (action: 'resolve' | 'reopen' | 'pending') => {
      const id = selectedRef.current;
      if (!id) return;
      const res = await fetch(`/api/admin/support/conversations/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }).catch(() => null);
      const data = (await res?.json().catch(() => ({}))) as
        | { conversation?: AdminConversationSummary; messages?: SupportMessage[]; error?: string }
        | undefined;
      if (!res?.ok || !data?.conversation) {
        setNotice(data?.error ?? 'Could not update the conversation.');
        return;
      }
      upsert(data.conversation);
      if (data.messages?.length) setMessages((current) => mergeMessages(current, data.messages!));
      refreshCountsSoon();
    },
    [upsert, refreshCountsSoon]
  );

  const typingPing = useCallback(() => {
    const id = selectedRef.current;
    if (id) void fetch(`/api/admin/support/conversations/${id}/typing`, { method: 'POST' }).catch(() => {});
  }, []);

  const enableAlerts = async () => {
    if (typeof Notification === 'undefined') return;
    setAlertsPermission(await Notification.requestPermission());
  };

  /* ---------- render ---------- */

  const visibleList = useMemo(
    () => (query ? conversations : conversations.filter((c) => matchesFilter(c, filter) || c.id === selectedId)),
    [conversations, filter, query, selectedId]
  );

  const countFor = (f: Filter) =>
    f === 'all' ? counts.all : f === 'unread' ? counts.unread : counts[f];

  return (
    <div className="overflow-hidden rounded-[--radius-plate] border border-line bg-canvas">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2.5 text-2xs text-muted">
        <span className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              realtime ? (link === 'live' ? 'bg-emerald-500' : link === 'connecting' ? 'bg-gold' : 'bg-link') : 'bg-subtle'
            }`}
            aria-hidden="true"
          />
          {realtime
            ? link === 'live'
              ? 'Live — new messages appear instantly'
              : link === 'connecting'
                ? 'Connecting…'
                : 'Reconnecting… nothing will be lost'
            : 'Checking every few seconds (real-time not configured)'}
        </span>
        {alertsPermission === 'default' && (
          <button
            type="button"
            onClick={() => void enableAlerts()}
            className="font-semibold uppercase tracking-[0.12em] text-link hover:underline"
          >
            Enable desktop alerts
          </button>
        )}
      </div>

      <div className="grid h-[calc(100dvh-15rem)] min-h-[32rem] md:grid-cols-[20rem_1fr] xl:grid-cols-[21rem_1fr_18rem]">
        {/* ---------- list ---------- */}
        <aside
          className={`flex min-h-0 flex-col border-line md:flex md:border-r ${selectedId ? 'hidden' : 'flex'}`}
          aria-label="Conversations"
        >
          <div className="border-b border-line p-3">
            <label htmlFor="support-search" className="sr-only">
              Search conversations
            </label>
            <input
              id="support-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, phone, order…"
              className="w-full rounded-[--radius-plate] border border-subtle/25 bg-surface px-3 py-2 text-sm text-ink placeholder:text-subtle focus:border-primary focus:outline-none"
            />
            <div className="mt-2.5 flex flex-wrap gap-1" role="tablist" aria-label="Filter">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors ${
                    filter === f.id ? 'bg-primary text-on-primary' : 'text-muted hover:bg-surface hover:text-ink'
                  }`}
                >
                  {f.label}
                  <span className={`ml-1 tabular-nums ${filter === f.id ? 'opacity-80' : 'text-subtle'}`}>
                    {countFor(f.id)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <ul className="support-scroll min-h-0 flex-1 overflow-y-auto">
            {visibleList.length === 0 && (
              <li className="p-6 text-center text-sm text-muted">
                {query ? 'No conversations match that search.' : 'Nothing here yet.'}
              </li>
            )}
            {visibleList.map((c) => (
              <li key={c.id}>
                <ConversationRow
                  c={c}
                  active={c.id === selectedId}
                  typing={Boolean(typing[c.id])}
                  onSelect={() => setSelectedId(c.id)}
                />
              </li>
            ))}
          </ul>
        </aside>

        {/* ---------- thread ---------- */}
        <section
          className={`relative min-h-0 flex-col ${selectedId ? 'flex' : 'hidden md:flex'}`}
          aria-label="Conversation"
        >
          {!selectedId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted">
              <ChatIcon className="h-10 w-10 text-subtle" />
              <p className="text-sm">Choose a conversation to read and reply.</p>
            </div>
          ) : !detail ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted" role="status">
              {loadingDetail ? 'Loading…' : 'Could not load this conversation.'}
            </div>
          ) : (
            <>
              <header className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2.5 sm:px-4">
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  aria-label="Back to conversations"
                  className="grid h-9 w-9 place-items-center rounded-full text-ink hover:bg-canvas md:hidden"
                >
                  <ArrowLeftIcon className="h-5 w-5" />
                </button>
                {/* min-w forces the actions onto their own row on a phone,
                    rather than squeezing the customer's name to two letters. */}
                <div className="min-w-[11rem] flex-1">
                  <p className="flex items-center gap-2 truncate font-body text-base font-semibold text-ink">
                    {detail.customerName}
                    <span className={`rounded-full px-2 py-0.5 text-[0.625rem] font-semibold uppercase tracking-[0.1em] ${STATUS_STYLE[detail.status]}`}>
                      {STATUS_LABEL[detail.status]}
                    </span>
                  </p>
                  <p className="truncate text-2xs text-muted">
                    {[detail.orderRef, detail.signedIn ? detail.customerEmail : 'Guest', detail.customerContact]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  {detail.status !== 'resolved' ? (
                    <>
                      {detail.status === 'open' && (
                        <ActionButton onClick={() => void act('pending')}>Waiting on customer</ActionButton>
                      )}
                      <ActionButton primary onClick={() => void act('resolve')}>
                        Resolve
                      </ActionButton>
                    </>
                  ) : (
                    <ActionButton onClick={() => void act('reopen')}>Reopen</ActionButton>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowDetails((s) => !s)}
                    aria-expanded={showDetails}
                    className="rounded-full px-3 py-1.5 text-2xs font-semibold text-muted ring-1 ring-line hover:text-ink xl:hidden"
                  >
                    Details
                  </button>
                </div>
              </header>

              <MessageList
                messages={messages}
                self="admin"
                readUpTo={detail.customerReadId}
                typingLabel={typing[detail.id] ? `${detail.customerName.split(' ')[0]} is typing…` : null}
                onRetry={(m) => m.retry && void send(m.retry.body, m.retry.file, m)}
              />
              {notice && (
                <p role="alert" className="border-t border-line bg-surface px-4 pt-2 text-2xs text-link">
                  {notice}
                </p>
              )}
              <Composer
                key={detail.id}
                onSend={(body, file) => void send(body, file)}
                onTyping={typingPing}
                placeholder={`Reply to ${detail.customerName.split(' ')[0]}…`}
              />

              {showDetails && (
                <div className="absolute inset-y-0 right-0 z-10 w-full max-w-[20rem] overflow-y-auto border-l border-line bg-canvas shadow-xl xl:hidden">
                  <div className="flex justify-end p-2">
                    <button
                      type="button"
                      onClick={() => setShowDetails(false)}
                      className="rounded-full px-3 py-1 text-2xs font-semibold text-muted hover:text-ink"
                    >
                      Close
                    </button>
                  </div>
                  <ContextPanel detail={detail} />
                </div>
              )}
            </>
          )}
        </section>

        {/* ---------- context ---------- */}
        <aside className="hidden min-h-0 overflow-y-auto border-l border-line xl:block" aria-label="Customer and order">
          {detail ? (
            <ContextPanel detail={detail} />
          ) : (
            <p className="p-6 text-sm text-muted">Customer and order details appear here.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

/* ================= pieces ================= */

function ActionButton({
  children,
  onClick,
  primary,
}: {
  children: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-3 py-1.5 text-2xs font-semibold transition-colors ${
        primary ? 'bg-primary text-on-primary hover:bg-primary-hover' : 'text-ink ring-1 ring-line hover:ring-primary/50'
      }`}
    >
      {children}
    </button>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('') || '?';

function ConversationRow({
  c,
  active,
  typing,
  onSelect,
}: {
  c: AdminConversationSummary;
  active: boolean;
  typing: boolean;
  onSelect: () => void;
}) {
  const unread = c.unreadAdmin > 0;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active || undefined}
      className={`flex w-full gap-3 border-b border-line px-3 py-3 text-left transition-colors ${
        active ? 'bg-surface' : 'hover:bg-surface/60'
      } ${unread ? 'support-row-unread' : ''}`}
    >
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-bold ${
          unread ? 'bg-primary text-on-primary' : 'bg-line text-ink'
        }`}
        aria-hidden="true"
      >
        {initials(c.customerName)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`truncate text-sm ${unread ? 'font-bold text-ink' : 'font-semibold text-ink'}`}>
            {c.customerName}
          </span>
          <span className={`ml-auto shrink-0 text-[0.6875rem] tabular-nums ${unread ? 'font-semibold text-link' : 'text-subtle'}`}>
            {formatAgo(c.lastMessageAt)}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-[0.6875rem] text-subtle">
          <span className={`rounded-full px-1.5 py-px font-semibold ${STATUS_STYLE[c.status]}`}>
            {c.status === 'pending' ? 'Pending' : STATUS_LABEL[c.status]}
          </span>
          {c.orderRef && <span className="tabular-nums">{c.orderRef}</span>}
          {c.signedIn && <span>· account</span>}
        </span>
        <span className="mt-1 flex items-center gap-2">
          <span className={`line-clamp-1 flex-1 text-2xs ${typing ? 'italic text-link' : unread ? 'text-ink' : 'text-muted'}`}>
            {typing ? 'typing…' : `${c.lastSender === 'admin' ? 'You: ' : ''}${c.lastPreview ?? ''}`}
          </span>
          {unread && (
            <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-[0.6875rem] font-bold text-on-primary">
              {c.unreadAdmin > 99 ? '99+' : c.unreadAdmin}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-2xs">
      <dt className="shrink-0 text-subtle">{label}</dt>
      <dd className="min-w-0 break-words text-right text-ink">{children}</dd>
    </div>
  );
}

function ContextPanel({ detail }: { detail: AdminConversationDetail }) {
  const order = detail.order;
  const topic = topicLabel(detail.topic);

  return (
    <div className="space-y-5 p-4">
      <section>
        <h2 className="font-body text-2xs font-semibold uppercase tracking-[0.16em] text-subtle">Customer</h2>
        <dl className="mt-2">
          <Row label="Name">{detail.customerName}</Row>
          <Row label="Account">{detail.signedIn ? detail.customerEmail : 'Guest (no account)'}</Row>
          <Row label="Contact given">{detail.customerContact ?? 'None — reply here'}</Row>
          {topic && <Row label="Topic">{topic}</Row>}
          <Row label="Started">{new Date(detail.createdAt).toLocaleString()}</Row>
        </dl>
      </section>

      <section>
        <h2 className="flex items-center gap-1.5 font-body text-2xs font-semibold uppercase tracking-[0.16em] text-subtle">
          <ReceiptIcon className="h-3.5 w-3.5" /> Order
        </h2>

        {!detail.orderRef ? (
          <p className="mt-2 text-2xs leading-relaxed text-muted">
            No order linked. If they place one from this browser it links itself; ask for the order number
            otherwise.
          </p>
        ) : !order ? (
          <p className="mt-2 text-2xs leading-relaxed text-ink">
            They mentioned <strong>{detail.orderRef}</strong>, but no order has that number. The order may not
            have gone through — check the details with them.
          </p>
        ) : (
          <div className="mt-2 rounded-[--radius-plate] border border-line bg-surface p-3">
            <p className="flex items-center justify-between gap-2">
              <strong className="text-sm text-ink tabular-nums">{order.reference}</strong>
              <span
                className={`rounded-full px-2 py-0.5 text-[0.625rem] font-semibold text-ink ${
                  detail.orderVerified ? 'bg-emerald-500/20' : 'bg-gold/20'
                }`}
                title={
                  detail.orderVerified
                    ? 'The customer proved this order is theirs (order link or account).'
                    : 'Typed in by the customer — not proven to be theirs.'
                }
              >
                {detail.orderVerified ? 'Their order' : 'Not verified as theirs'}
              </span>
            </p>
            <dl className="mt-2">
              <Row label="Status">{order.status}</Row>
              <Row label="Placed">{new Date(order.createdAt).toLocaleString()}</Row>
              <Row label="Total">{formatPrice(order.subtotal, order.currency)}</Row>
              <Row label="Payment">
                {order.paymentMethod ?? '—'}
                {order.paymentReference ? ` · ${order.paymentReference}` : ''}
              </Row>
              <Row label="Payment checked">
                {order.paymentVerified ? (
                  <span className="font-semibold text-ink">✓ Verified</span>
                ) : (
                  <span className="font-semibold text-link">Not yet</span>
                )}
              </Row>
              {order.paymentProofUrl && (
                <Row label="Screenshot">
                  <a href={order.paymentProofUrl} target="_blank" rel="noopener noreferrer" className="text-link underline">
                    Open
                  </a>
                </Row>
              )}
            </dl>

            {order.items.length > 0 && (
              <ul className="mt-2 border-t border-line pt-2 text-2xs text-ink">
                {order.items.map((i, n) => (
                  <li key={n}>
                    {i.quantity} × {i.name}
                    {i.variantName ? ` (${i.variantName})` : ''}
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-2 border-t border-line pt-2">
              <p className="text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-subtle">On the order</p>
              <dl>
                <Row label="Name">{order.customerName ?? '—'}</Row>
                <Row label="Email">{order.customerEmail ?? '—'}</Row>
                <Row label="Phone">{order.customerPhone ?? '—'}</Row>
              </dl>
            </div>
          </div>
        )}
      </section>

      <p className="rounded-[--radius-plate] bg-surface p-3 text-[0.6875rem] leading-relaxed text-muted ring-1 ring-line">
        Chat never marks an order as paid. Check the payment in your PayPal account or wallet first, then
        confirm it on the{' '}
        <Link href="/admin/orders" className="font-semibold text-link underline">
          Orders page
        </Link>
        .
      </p>
    </div>
  );
}
