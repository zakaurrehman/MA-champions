'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { PlateMark } from '@/components/layout/Logo';
import { CloseIcon, WhatsAppIcon } from '@/components/ui/Icons';
import {
  hasActiveConversation,
  lastConfirmedId,
  markActive,
  mergeMessages,
  newClientId,
  recentOrders,
  useRealtimeChannel,
  useSupportWidget,
  useVisiblePolling,
  type LinkState,
  type SupportRequest,
  type UiMessage,
} from '@/lib/support/client';
import {
  ORDER_REF_PATTERN,
  SUPPORT_TOPICS,
  conversationChannel,
  type CustomerConversation,
  type PickableOrder,
  type RealtimeClientConfig,
  type SupportMessage,
} from '@/lib/support/types';
import Composer from './Composer';
import MessageList from './MessageList';
import { ArrowLeftIcon, ChatIcon, ReceiptIcon } from './icons';

interface SessionInfo {
  realtime: RealtimeClientConfig | null;
  online: boolean | null;
  user: { name: string; email: string } | null;
  orders: PickableOrder[];
}

interface Problem {
  error: string;
  whatsapp?: string | null;
}

interface Props {
  /** From the server: database and signing key both present. */
  enabled: boolean;
  /** site.claims.responseTime — only stated when the owner has confirmed it. */
  responseTime: string | null;
}

/** Without real-time, how often an OPEN chat checks for replies. */
const POLL_MS = 4000;

/**
 * The customer's support chat: a launcher on every public page and a chat
 * panel (full screen on phones).
 *
 * Costs nothing until it is needed. A first-time visitor triggers no request
 * at all until they open it; a returning customer with a conversation gets one
 * light check so a reply waiting for them shows as a badge.
 */
export default function SupportWidget({ enabled, responseTime }: Props) {
  const pathname = usePathname();
  const onAdmin = pathname?.startsWith('/admin') ?? false;
  const open = useSupportWidget((s) => s.open);
  const show = useSupportWidget((s) => s.show);
  const hide = useSupportWidget((s) => s.hide);
  const takeRequest = useSupportWidget((s) => s.takeRequest);

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [conversation, setConversation] = useState<CustomerConversation | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loaded, setLoaded] = useState(false); // full history fetched at least once
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState('');
  const [request, setRequest] = useState<SupportRequest | null>(null);
  const [adminTyping, setAdminTyping] = useState(false);
  const [link, setLink] = useState<LinkState>('connecting');
  const [unread, setUnread] = useState(0);
  const [peek, setPeek] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);

  const visible = open && !onAdmin && enabled;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const lastReadSent = useRef(0);
  const typingTimer = useRef<number | undefined>(undefined);
  const messagesRef = useRef<UiMessage[]>([]);
  messagesRef.current = messages;

  /* ---------- loading ---------- */

  const loadSession = useCallback(async (full: boolean) => {
    const query = full ? '?messages=1&orders=1' : '';
    const res = await fetch(`/api/support/session${query}`, { cache: 'no-store' });
    const data = (await res.json().catch(() => ({}))) as {
      enabled?: boolean;
      realtime?: RealtimeClientConfig | null;
      online?: boolean | null;
      user?: SessionInfo['user'];
      conversation?: CustomerConversation | null;
      messages?: SupportMessage[];
      orders?: PickableOrder[];
      error?: string;
      whatsapp?: string | null;
    };
    if (!res.ok) {
      setProblem({ error: data.error ?? 'Chat is unavailable right now.', whatsapp: data.whatsapp });
      return;
    }
    setProblem(null);
    setSession({
      realtime: data.realtime ?? null,
      online: data.online ?? null,
      user: data.user ?? null,
      orders: data.orders ?? [],
    });
    setConversation(data.conversation ?? null);
    if (data.conversation) {
      markActive();
      if (!full) setUnread(data.conversation.unreadCustomer);
    }
    if (full) {
      setMessages((current) => mergeMessages(current.filter((m) => m.pending), data.messages ?? []));
      setLoaded(true);
    }
  }, []);

  // Returning customer: one quiet check, so a reply waiting for them shows.
  useEffect(() => {
    if (!enabled || onAdmin || session || !hasActiveConversation()) return;
    const timer = window.setTimeout(() => void loadSession(false).catch(() => {}), 1200);
    return () => window.clearTimeout(timer);
  }, [enabled, onAdmin, session, loadSession]);

  // Opening: take any context the caller passed, then load the full thread.
  useEffect(() => {
    if (!visible) return;
    const r = takeRequest();
    if (r) setRequest(r);
    setUnread(0);
    setPeek(null);
    setLoading(true);
    loadSession(true)
      .catch(() => setProblem({ error: 'Could not reach the server. Check your connection and try again.' }))
      .finally(() => setLoading(false));
  }, [visible, takeRequest, loadSession]);

  /* ---------- catching up ---------- */

  const backfill = useCallback(async () => {
    if (!conversation) return;
    const after = lastConfirmedId(messagesRef.current);
    const res = await fetch(`/api/support/messages?after=${after}`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { conversation: CustomerConversation; messages: SupportMessage[] };
    setConversation(data.conversation);
    if (data.messages.length) {
      setMessages((current) => mergeMessages(current, data.messages));
      if (!visibleRef.current) {
        const fromSupport = data.messages.filter((m) => m.sender === 'admin');
        if (fromSupport.length) {
          setUnread((n) => n + fromSupport.length);
          setPeek(fromSupport[fromSupport.length - 1].body || 'Sent you an attachment');
        }
      }
    }
  }, [conversation]);

  /* ---------- real-time ---------- */

  const onIncoming = useCallback(
    (data: unknown) => {
      const d = data as { message?: SupportMessage; conversation?: CustomerConversation; refetch?: boolean };
      if (d.refetch || !d.message) {
        void backfill();
        return;
      }
      if (d.conversation) setConversation(d.conversation);
      setMessages((current) => mergeMessages(current, [d.message!]));
      if (d.message.sender === 'admin') {
        setAdminTyping(false);
        if (!visibleRef.current) {
          setUnread((n) => n + 1);
          setPeek(d.message.body || 'Sent you an attachment');
        }
      }
    },
    [backfill]
  );

  useRealtimeChannel(
    enabled && !onAdmin ? session?.realtime ?? null : null,
    conversation ? conversationChannel(conversation.publicId) : null,
    {
      message: onIncoming,
      conversation: (data) => setConversation((data as { conversation: CustomerConversation }).conversation),
      read: (data) => {
        const { adminReadId } = data as { adminReadId: number };
        setConversation((c) => (c ? { ...c, adminReadId: Math.max(c.adminReadId, adminReadId) } : c));
      },
      typing: () => {
        setAdminTyping(true);
        window.clearTimeout(typingTimer.current);
        typingTimer.current = window.setTimeout(() => setAdminTyping(false), 4500);
      },
    },
    {
      onState: setLink,
      // Every (re)subscription: fetch whatever arrived while disconnected.
      onSynced: () => {
        if (loaded) void backfill();
      },
    }
  );

  // No real-time configured: check for replies, but only while the chat is open.
  useVisiblePolling(() => void backfill(), POLL_MS, visible && Boolean(conversation) && !session?.realtime);

  /* ---------- read receipts ---------- */

  useEffect(() => {
    if (!visible || !conversation || document.visibilityState !== 'visible') return;
    const lastFromSupport = messages.reduce(
      (max, m) => (m.sender === 'admin' && !m.pending && m.id > max ? m.id : max),
      0
    );
    if (lastFromSupport <= lastReadSent.current) return;
    lastReadSent.current = lastFromSupport;
    void fetch('/api/support/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upToId: lastFromSupport }),
    }).catch(() => {
      lastReadSent.current = 0;
    });
  }, [visible, conversation, messages]);

  /* ---------- actions ---------- */

  const linkOrder = useCallback(async (ref: string, token: string | null) => {
    const res = await fetch('/api/support/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref, token }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      conversation?: CustomerConversation;
      messages?: SupportMessage[];
      error?: string;
    };
    if (!res.ok) {
      setNotice(data.error ?? 'Could not add that order.');
      return false;
    }
    if (data.conversation) setConversation(data.conversation);
    if (data.messages?.length) setMessages((current) => mergeMessages(current, data.messages!));
    return true;
  }, []);

  // Opened from an order page while a conversation already exists: link it.
  useEffect(() => {
    if (!loaded || !conversation || !request?.orderRef) return;
    if (conversation.orderRef !== request.orderRef) void linkOrder(request.orderRef, request.orderToken ?? null);
    setRequest((r) => (r ? { ...r, orderRef: null } : r));
  }, [loaded, conversation, request, linkOrder]);

  const send = useCallback(async (body: string, file: File | null, retryOf?: UiMessage) => {
    const clientId = retryOf?.clientId ?? newClientId();
    const localPreview = file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
    const optimistic: UiMessage = {
      id: Number.MAX_SAFE_INTEGER,
      sender: 'customer',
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

    const failed = (message?: string) => {
      setMessages((current) => current.map((m) => (m.clientId === clientId ? { ...m, pending: 'failed' } : m)));
      if (message) setNotice(message);
    };

    const form = new FormData();
    form.append('body', body);
    form.append('clientId', clientId);
    if (file) form.append('file', file);

    try {
      const res = await fetch('/api/support/messages', { method: 'POST', body: form });
      if (res.status === 413) return failed('That file is too large to send. Try a screenshot instead.');
      const data = (await res.json().catch(() => ({}))) as {
        conversation?: CustomerConversation;
        messages?: SupportMessage[];
        error?: string;
        whatsapp?: string | null;
      };
      if (!res.ok) {
        failed(data.error ?? 'Not sent. Please try again.');
        if (data.whatsapp) setProblem({ error: data.error ?? '', whatsapp: data.whatsapp });
        return;
      }
      if (data.conversation) setConversation(data.conversation);
      setMessages((current) => mergeMessages(current, data.messages ?? []));
    } catch {
      failed('No connection. Your message is kept here — tap it to retry.');
    }
  }, []);

  const typing = useCallback(() => {
    void fetch('/api/support/typing', { method: 'POST' }).catch(() => {});
  }, []);

  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(() => {
      setClosing(false);
      hide();
    }, 160);
  }, [hide]);

  /* ---------- page integration ---------- */

  // Launcher and toasts share the bottom-right corner; CSS lifts the toasts.
  useEffect(() => {
    if (!enabled || onAdmin) return;
    document.body.dataset.supportLauncher = '';
    return () => {
      delete document.body.dataset.supportLauncher;
    };
  }, [enabled, onAdmin]);

  // Full-screen on phones: the page behind must not scroll.
  useEffect(() => {
    if (!visible || window.matchMedia('(min-width: 40rem)').matches) return;
    const html = document.documentElement;
    const previous = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      html.style.overflow = previous;
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, close]);

  if (!enabled || onAdmin) return null;

  /* ---------- render ---------- */

  const status = statusLine(session, link, responseTime);

  return (
    <>
      {/* Launcher */}
      <div className="support-launcher fixed bottom-4 right-4 z-[65] flex flex-col items-end gap-2">
        {peek && !visible && (
          <div className="support-peek relative max-w-[16rem] rounded-[14px] bg-surface p-3 pr-8 text-sm shadow-xl ring-1 ring-line">
            <button
              type="button"
              onClick={() => show()}
              className="block text-left"
              aria-label="Open the reply from support"
            >
              <span className="block text-2xs font-semibold uppercase tracking-[0.14em] text-link">
                Support replied
              </span>
              <span className="mt-1 line-clamp-2 block leading-snug text-ink">{peek}</span>
            </button>
            <button
              type="button"
              onClick={() => setPeek(null)}
              aria-label="Dismiss"
              className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full text-subtle hover:text-ink"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => (visible ? close() : show())}
          aria-expanded={visible}
          aria-controls="support-panel"
          aria-label={visible ? 'Close support chat' : unread ? `Support chat, ${unread} new` : 'Chat with support'}
          className="support-fab relative grid h-14 w-14 place-items-center rounded-full bg-primary text-on-primary shadow-[0_10px_30px_-8px_rgba(94,20,28,0.55)] ring-1 ring-black/5 transition-transform hover:scale-[1.04] active:scale-95 motion-reduce:transition-none motion-reduce:hover:scale-100"
        >
          {visible ? <CloseIcon className="h-6 w-6" /> : <ChatIcon className="h-7 w-7" />}
          {unread > 0 && !visible && (
            <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-gold px-1 text-[0.6875rem] font-bold leading-none text-on-accent ring-2 ring-canvas">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      </div>

      {/* Panel */}
      {visible && (
        <section
          id="support-panel"
          role="dialog"
          aria-label="Support chat"
          data-closing={closing || undefined}
          className="support-panel fixed inset-0 z-[95] flex flex-col overflow-hidden bg-canvas sm:inset-auto sm:bottom-[5.75rem] sm:right-4 sm:h-[min(40rem,calc(100dvh-7.5rem))] sm:w-[23.5rem] sm:rounded-[18px] sm:shadow-[0_24px_60px_-12px_rgba(0,0,0,0.35)] sm:ring-1 sm:ring-line"
        >
          <header className="flex items-center gap-3 border-b border-line bg-surface px-3 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] sm:px-4 sm:pt-3">
            <button
              type="button"
              onClick={close}
              aria-label="Close chat"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink hover:bg-canvas sm:hidden"
            >
              <ArrowLeftIcon className="h-5 w-5" />
            </button>
            <span className="relative shrink-0">
              <PlateMark className="h-10 w-10" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-surface ${status.dot}`}
                aria-hidden="true"
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-lg uppercase leading-none tracking-wide text-ink">
                M.A Support
              </span>
              <span className="mt-1 block truncate text-2xs text-muted">{status.text}</span>
            </span>
            <button
              type="button"
              onClick={close}
              aria-label="Close chat"
              className="hidden h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-canvas hover:text-ink sm:grid"
            >
              <CloseIcon className="h-4.5 w-4.5" />
            </button>
          </header>

          {problem ? (
            <Unavailable problem={problem} onRetry={() => void loadSession(true).catch(() => {})} />
          ) : loading && !loaded ? (
            <Loading />
          ) : !conversation ? (
            <StartForm
              user={session?.user ?? null}
              accountOrders={session?.orders ?? []}
              request={request}
              onStarted={(conv, msgs) => {
                markActive();
                setConversation(conv);
                setMessages(msgs);
                setLoaded(true);
                setRequest(null);
              }}
              onProblem={setProblem}
            />
          ) : (
            <>
              <OrderBar
                conversation={conversation}
                accountOrders={session?.orders ?? []}
                onLink={linkOrder}
              />
              {conversation.status === 'resolved' && (
                <p className="border-b border-line bg-surface px-4 py-2 text-center text-2xs leading-relaxed text-muted">
                  This conversation is marked resolved. Send a message to reopen it.
                </p>
              )}
              {link === 'offline' && session?.realtime && (
                <p className="bg-gold/15 px-4 py-1.5 text-center text-2xs text-ink" role="status">
                  Reconnecting… your messages are safe.
                </p>
              )}
              <MessageList
                messages={messages}
                self="customer"
                readUpTo={conversation.adminReadId}
                typingLabel={adminTyping ? 'Support is typing…' : null}
                onRetry={(m) => m.retry && void send(m.retry.body, m.retry.file, m)}
                header={<Welcome name={conversation.customerName} responseTime={responseTime} />}
              />
              {notice && (
                <p role="alert" className="border-t border-line bg-surface px-4 pt-2 text-2xs text-link">
                  {notice}
                </p>
              )}
              <Composer
                onSend={(body, file) => void send(body, file)}
                onTyping={typing}
                initialText={request?.draft}
                autoFocus
                placeholder="Write a message…"
              />
              <p className="bg-surface px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] text-center text-[0.6875rem] text-subtle sm:pb-2">
                Never send card numbers or passwords here.
              </p>
            </>
          )}
        </section>
      )}
    </>
  );
}

/* ================= pieces ================= */

function statusLine(session: SessionInfo | null, link: LinkState, responseTime: string | null) {
  if (session?.realtime && session.online) {
    // Factual: an admin has the panel open right now. No reply-time promise.
    return { dot: 'bg-emerald-500', text: 'Online now' };
  }
  const away = responseTime ? `We usually reply within ${responseTime}` : 'Leave a message — we reply right here';
  if (session?.realtime && link === 'live') return { dot: 'bg-subtle', text: `Away · ${away}` };
  return { dot: 'bg-subtle', text: away };
}

function Welcome({ name, responseTime }: { name: string; responseTime: string | null }) {
  return (
    <div className="mb-3 rounded-[14px] bg-surface p-3.5 text-sm leading-relaxed text-ink ring-1 ring-line">
      <p>
        Hi {name.split(' ')[0]} — thanks for getting in touch. Tell us what happened and we will sort it out
        here. Screenshots help.
      </p>
      <p className="mt-1.5 text-2xs text-muted">
        This chat stays with this browser, so we can reach you even if the email or phone on your order was
        wrong.{responseTime ? ` We usually reply within ${responseTime}.` : ''}
      </p>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex flex-1 items-center justify-center" role="status">
      <span className="support-typing flex gap-1 rounded-full bg-surface px-3 py-2 ring-1 ring-line" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="sr-only">Loading chat</span>
    </div>
  );
}

function Unavailable({ problem, onRetry }: { problem: Problem; onRetry: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-sm leading-relaxed text-ink">{problem.error}</p>
      {problem.whatsapp && (
        <a
          href={problem.whatsapp}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-full bg-[#25D366] px-5 py-2.5 text-sm font-semibold text-white"
        >
          <WhatsAppIcon className="h-4 w-4" /> Message us on WhatsApp
        </a>
      )}
      <button type="button" onClick={onRetry} className="text-2xs font-semibold uppercase tracking-[0.14em] text-link">
        Try again
      </button>
    </div>
  );
}

/** Orders the customer can attach: their account's, plus ones placed in this browser. */
function useOrderOptions(accountOrders: PickableOrder[]) {
  return useMemo(() => {
    const local = typeof window === 'undefined' ? [] : recentOrders();
    const byRef = new Map<string, PickableOrder>();
    for (const o of [...local, ...accountOrders]) {
      const existing = byRef.get(o.reference);
      byRef.set(o.reference, { ...o, token: o.token ?? existing?.token ?? null });
    }
    return [...byRef.values()];
  }, [accountOrders]);
}

const field =
  'w-full rounded-[10px] border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-subtle focus:border-primary focus:outline-none';
const label = 'mb-1.5 block text-2xs font-semibold uppercase tracking-[0.16em] text-subtle';

function StartForm({
  user,
  accountOrders,
  request,
  onStarted,
  onProblem,
}: {
  user: SessionInfo['user'];
  accountOrders: PickableOrder[];
  request: SupportRequest | null;
  onStarted: (conversation: CustomerConversation, messages: SupportMessage[]) => void;
  onProblem: (p: Problem) => void;
}) {
  const options = useOrderOptions(accountOrders);
  const [name, setName] = useState(user?.name ?? '');
  const [contact, setContact] = useState('');
  const [topic, setTopic] = useState<string>(request?.topic ?? '');
  const [orderChoice, setOrderChoice] = useState<string>(request?.orderRef ?? '');
  const [typedRef, setTypedRef] = useState('');
  const [message, setMessage] = useState(request?.draft ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (user?.name) setName((n) => n || user.name);
  }, [user]);

  const chosen = orderChoice === 'other' ? null : options.find((o) => o.reference === orderChoice) ?? null;
  const ref = orderChoice === 'other' ? typedRef.trim().toUpperCase() : orderChoice || '';
  const refProblem = ref && !ORDER_REF_PATTERN.test(ref) ? 'Order numbers look like MA-7QK2F.' : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || refProblem) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/support/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          contact,
          topic: topic || null,
          orderRef: ref || null,
          orderToken: chosen?.token ?? (request?.orderRef === ref ? request?.orderToken : null) ?? null,
          message,
          clientId: newClientId(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        conversation?: CustomerConversation;
        messages?: SupportMessage[];
        error?: string;
        whatsapp?: string | null;
      };
      if (!res.ok || !data.conversation) {
        if (data.whatsapp) onProblem({ error: data.error ?? 'Chat is unavailable.', whatsapp: data.whatsapp });
        else setError(data.error ?? 'Could not start the chat. Please try again.');
        return;
      }
      onStarted(data.conversation, data.messages ?? []);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="support-scroll flex-1 overflow-y-auto px-4 py-5">
      <p className="font-display text-2xl uppercase leading-none text-ink">How can we help?</p>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        Talk to us directly — no email or phone needed. Payment trouble, a screenshot that would not upload, an
        order that did not go through: we will sort it out here.
      </p>

      <fieldset className="mt-5">
        <legend className={label}>What is it about?</legend>
        <div className="flex flex-wrap gap-1.5">
          {SUPPORT_TOPICS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={topic === t.id}
              onClick={() => setTopic(topic === t.id ? '' : t.id)}
              className={`rounded-full px-3 py-1.5 text-2xs font-semibold transition-colors ${
                topic === t.id
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface text-ink ring-1 ring-line hover:ring-primary/50'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="mt-4">
        <label htmlFor="support-name" className={label}>
          Your name
        </label>
        <input
          id="support-name"
          required
          maxLength={80}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </div>

      <div className="mt-4">
        <label htmlFor="support-order" className={label}>
          Order (if you have one)
        </label>
        <select
          id="support-order"
          value={orderChoice}
          onChange={(e) => setOrderChoice(e.target.value)}
          className={field}
        >
          <option value="">No order / not sure</option>
          {options.map((o) => (
            <option key={o.reference} value={o.reference}>
              {o.reference}
              {o.createdAt ? ` · ${new Date(o.createdAt).toLocaleDateString()}` : ''}
            </option>
          ))}
          <option value="other">Type an order number…</option>
        </select>
        {orderChoice === 'other' && (
          <input
            aria-label="Order number"
            placeholder="MA-7QK2F"
            autoCapitalize="characters"
            value={typedRef}
            onChange={(e) => setTypedRef(e.target.value)}
            className={`${field} mt-2 uppercase`}
          />
        )}
        {refProblem && <p className="mt-1.5 text-2xs text-link">{refProblem}</p>}
      </div>

      <div className="mt-4">
        <label htmlFor="support-contact" className={label}>
          Email or WhatsApp <span className="normal-case tracking-normal">(optional)</span>
        </label>
        <input
          id="support-contact"
          maxLength={120}
          autoComplete="email"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
          placeholder={user?.email ?? 'Only if you want us to reach you outside this chat'}
          className={field}
        />
      </div>

      <div className="mt-4">
        <label htmlFor="support-message" className={label}>
          Message
        </label>
        <textarea
          id="support-message"
          required
          rows={4}
          maxLength={2000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Tell us what happened. You can send screenshots once the chat starts."
          className={`${field} resize-none`}
        />
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-link">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy || !name.trim() || message.trim().length < 2 || Boolean(refProblem)}
        className="mt-5 w-full rounded-full bg-primary px-6 py-3.5 font-display text-sm uppercase tracking-wide text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-40"
      >
        {busy ? 'Starting…' : 'Start chat'}
      </button>
      <p className="mt-3 text-center text-[0.6875rem] leading-relaxed text-subtle">
        Never share card numbers or passwords. We will never ask for them.
      </p>
    </form>
  );
}

/** Shows the linked order, or lets the customer attach one. */
function OrderBar({
  conversation,
  accountOrders,
  onLink,
}: {
  conversation: CustomerConversation;
  accountOrders: PickableOrder[];
  onLink: (ref: string, token: string | null) => Promise<boolean>;
}) {
  const options = useOrderOptions(accountOrders);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  if (conversation.orderRef && !editing) {
    return (
      <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2 text-2xs text-muted">
        <ReceiptIcon className="h-4 w-4 text-gold" />
        <span>
          Order <strong className="font-semibold text-ink">{conversation.orderRef}</strong>
        </span>
      </div>
    );
  }

  if (!editing) {
    return (
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2">
        <span className="flex items-center gap-2 text-2xs text-muted">
          <ReceiptIcon className="h-4 w-4" /> No order linked
        </span>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="text-2xs font-semibold uppercase tracking-[0.12em] text-link hover:underline"
        >
          Add order
        </button>
      </div>
    );
  }

  const submit = async (ref: string) => {
    const reference = ref.trim().toUpperCase();
    if (!ORDER_REF_PATTERN.test(reference)) return;
    setBusy(true);
    const token = options.find((o) => o.reference === reference)?.token ?? null;
    const ok = await onLink(reference, token);
    setBusy(false);
    if (ok) {
      setEditing(false);
      setValue('');
    }
  };

  return (
    <div className="border-b border-line bg-surface px-4 py-2.5">
      <div className="flex flex-wrap gap-1.5">
        {options.slice(0, 4).map((o) => (
          <button
            key={o.reference}
            type="button"
            disabled={busy}
            onClick={() => void submit(o.reference)}
            className="rounded-full bg-canvas px-3 py-1 text-2xs font-semibold text-ink ring-1 ring-line hover:ring-primary/50"
          >
            {o.reference}
          </button>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <input
          aria-label="Order number"
          placeholder="MA-7QK2F"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className={`${field} py-2 uppercase`}
        />
        <button
          type="button"
          disabled={busy || !ORDER_REF_PATTERN.test(value.trim().toUpperCase())}
          onClick={() => void submit(value)}
          className="shrink-0 rounded-full bg-primary px-4 text-2xs font-semibold uppercase tracking-[0.12em] text-on-primary disabled:opacity-40"
        >
          Add
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="shrink-0 px-1 text-2xs text-muted hover:text-ink"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
