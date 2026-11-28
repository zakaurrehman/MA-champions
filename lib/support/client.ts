'use client';

import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type Pusher from 'pusher-js';
import type { PickableOrder, RealtimeClientConfig, SupportMessage, SupportTopic } from './types';

/* ================= opening the widget from anywhere ================= */

/** Context another part of the site can hand the chat when it opens it. */
export interface SupportRequest {
  topic?: SupportTopic;
  orderRef?: string | null;
  orderToken?: string | null;
  /** Pre-filled message, e.g. the error checkout just showed. */
  draft?: string;
}

interface WidgetState {
  open: boolean;
  request: SupportRequest | null;
  show: (request?: SupportRequest) => void;
  hide: () => void;
  /** The widget takes the request once, so it is not re-applied on every render. */
  takeRequest: () => SupportRequest | null;
}

export const useSupportWidget = create<WidgetState>()((set, get) => ({
  open: false,
  request: null,
  show: (request) => set({ open: true, request: request ?? null }),
  hide: () => set({ open: false }),
  takeRequest: () => {
    const r = get().request;
    if (r) set({ request: null });
    return r;
  },
}));

/** Opens the support chat, optionally with context. Safe to call anywhere on the client. */
export const openSupport = (request?: SupportRequest) => useSupportWidget.getState().show(request);

/* ================= orders placed in this browser ================= */

const RECENT_ORDERS_KEY = 'ma-recent-orders';

/**
 * Remembers an order this browser placed, with its access token — the token is
 * what lets a guest prove the order is theirs in chat later. Stored locally
 * only; it is the same token already in their confirmation link.
 */
export function rememberOrder(reference: string, token: string | null) {
  try {
    const list = recentOrders().filter((o) => o.reference !== reference);
    list.unshift({ reference, token, createdAt: new Date().toISOString() });
    localStorage.setItem(RECENT_ORDERS_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {
    /* private mode or storage full: the chat still accepts a typed number */
  }
}

export function recentOrders(): PickableOrder[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_ORDERS_KEY) ?? '[]') as PickableOrder[];
    return Array.isArray(parsed)
      ? parsed.filter((o) => typeof o?.reference === 'string').slice(0, 10)
      : [];
  } catch {
    return [];
  }
}

/* ================= "this browser has a conversation" marker ================= */

/*
 * The real proof is an httpOnly cookie that scripts cannot read. This marker
 * only answers "is it worth asking the server?", so a first-time visitor
 * costs no request — and the database stays asleep.
 */
const ACTIVE_KEY = 'ma-support-active';
export const markActive = () => {
  try {
    localStorage.setItem(ACTIVE_KEY, '1');
  } catch {
    /* ignore */
  }
};
export const hasActiveConversation = (): boolean => {
  try {
    return localStorage.getItem(ACTIVE_KEY) === '1';
  } catch {
    return false;
  }
};

/* ================= messages ================= */

/** A message as the UI holds it: server messages, plus our own not yet confirmed. */
export interface UiMessage extends SupportMessage {
  pending?: 'sending' | 'failed';
  /** Local preview of an attachment that is still uploading. */
  localPreview?: string | null;
  /** What to resend if it failed. */
  retry?: { body: string; file: File | null };
}

export const newClientId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Adds server messages into a list: replaces the optimistic copy of our own
 * (matched by client id), drops ones already present, keeps order by id.
 */
export function mergeMessages(current: UiMessage[], incoming: SupportMessage[]): UiMessage[] {
  if (incoming.length === 0) return current;
  let next = current;
  for (const message of incoming) {
    if (next.some((m) => m.id === message.id && !m.pending)) continue;
    const pendingIndex = message.clientId
      ? next.findIndex((m) => m.pending && m.clientId === message.clientId)
      : -1;
    if (pendingIndex >= 0) {
      const old = next[pendingIndex];
      if (old.localPreview) URL.revokeObjectURL(old.localPreview);
      next = [...next.slice(0, pendingIndex), message, ...next.slice(pendingIndex + 1)];
    } else {
      next = [...next, message];
    }
  }
  // Confirmed messages sorted by id; anything still pending stays at the end.
  const confirmed = next.filter((m) => !m.pending).sort((a, b) => a.id - b.id);
  return [...confirmed, ...next.filter((m) => m.pending)];
}

export const lastConfirmedId = (messages: UiMessage[]): number =>
  messages.reduce((max, m) => (!m.pending && m.id > max ? m.id : max), 0);

/* ================= real-time ================= */

let shared: { key: string; client: Promise<Pusher> } | null = null;

/** One connection per tab, created on first use. pusher-js is only downloaded then. */
function connection(config: RealtimeClientConfig): Promise<Pusher> {
  const key = JSON.stringify(config);
  if (shared?.key === key) return shared.client;
  const client = import('pusher-js').then(
    ({ default: PusherClient }) =>
      new PusherClient(config.key, {
        cluster: config.cluster,
        channelAuthorization: { endpoint: '/api/support/realtime-auth', transport: 'ajax' },
        ...(config.host
          ? {
              wsHost: config.host,
              wsPort: config.port,
              wssPort: config.port,
              forceTLS: config.forceTLS ?? false,
              enabledTransports: ['ws', 'wss'] as ('ws' | 'wss')[],
            }
          : {}),
      })
  );
  shared = { key, client };
  return client;
}

export type LinkState = 'live' | 'connecting' | 'offline';

/**
 * Subscribes to a private channel. `onSynced` fires every time the
 * subscription (re)succeeds — including after a dropped connection comes back
 * — which is the moment to fetch anything missed while offline.
 *
 * pusher-js reconnects by itself with back-off; this just reports the state.
 */
export function useRealtimeChannel(
  config: RealtimeClientConfig | null,
  channel: string | null,
  handlers: Record<string, (data: unknown) => void>,
  { onState, onSynced }: { onState?: (state: LinkState) => void; onSynced?: () => void } = {}
) {
  // Handlers change every render; the subscription must not.
  const ref = useRef({ handlers, onState, onSynced });
  ref.current = { handlers, onState, onSynced };

  const configKey = config ? JSON.stringify(config) : null;

  useEffect(() => {
    if (!configKey || !channel) return;
    const cfg = JSON.parse(configKey) as RealtimeClientConfig;
    let disposed = false;
    let cleanup = () => {};

    connection(cfg)
      .then((pusher) => {
        if (disposed) return;
        const sub = pusher.subscribe(channel);
        const report = (state: string) =>
          ref.current.onState?.(
            state === 'connected' ? 'live' : state === 'connecting' || state === 'initialized' ? 'connecting' : 'offline'
          );
        const onStateChange = ({ current }: { current: string }) => report(current);
        pusher.connection.bind('state_change', onStateChange);
        report(pusher.connection.state);

        sub.bind_global((event: string, data: unknown) => {
          if (event === 'pusher:subscription_succeeded') {
            ref.current.onSynced?.();
            return;
          }
          if (event === 'pusher:subscription_error') {
            ref.current.onState?.('offline');
            return;
          }
          ref.current.handlers[event]?.(data);
        });

        cleanup = () => {
          sub.unbind_all();
          pusher.unsubscribe(channel);
          pusher.connection.unbind('state_change', onStateChange);
        };
      })
      .catch(() => ref.current.onState?.('offline'));

    return () => {
      disposed = true;
      cleanup();
    };
  }, [configKey, channel]);
}

/**
 * Runs `fn` every `ms` while `active` and the tab is visible — the fallback when
 * real-time is not configured. Stops completely in a background tab, so a
 * forgotten chat window does not keep the database awake.
 */
export function useVisiblePolling(fn: () => void, ms: number, active: boolean) {
  const ref = useRef(fn);
  ref.current = fn;

  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const tick = () => {
      if (document.visibilityState === 'visible') ref.current();
      timer = window.setTimeout(tick, ms);
    };
    timer = window.setTimeout(tick, ms);
    const onVisible = () => {
      if (document.visibilityState === 'visible') ref.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ms, active]);
}

/** Calls `fn` at most once per `ms` — typing pings. */
export function useThrottle(fn: () => void, ms: number) {
  const last = useRef(0);
  const ref = useRef(fn);
  ref.current = fn;
  return () => {
    const now = Date.now();
    if (now - last.current < ms) return;
    last.current = now;
    ref.current();
  };
}

/* ================= formatting ================= */

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatDay(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "2m", "3h", "Mon" — compact relative time for list rows. */
export function formatAgo(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 7 * 86400) return new Date(iso).toLocaleDateString([], { weekday: 'short' });
  return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export const fileSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
