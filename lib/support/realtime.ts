import 'server-only';
import Pusher from 'pusher';
import type { RealtimeClientConfig } from './types';
import { ADMIN_CHANNEL } from './identity';

/**
 * Real-time delivery for support chat, over Pusher Channels.
 *
 * WHY A HOSTED SERVICE: the site runs on Vercel serverless functions, which
 * cannot hold a WebSocket open, and the database is billed by time awake —
 * polling it every few seconds from every open chat would keep it awake around
 * the clock and spend the free allowance in about two weeks. Pusher carries the
 * live traffic (new messages, typing, read receipts, who is online) so the
 * database is touched only when a message is actually written or a thread is
 * loaded. Pusher's free plan is far beyond this shop's volume.
 *
 * OPTIONAL, like every other service here. Without the PUSHER_* variables the
 * chat still works: the widget and the inbox fall back to polling, but only
 * while a chat is actually open on screen.
 *
 * Publishing is best-effort and never throws. The message is already saved by
 * the time anything is published, so a delivery hiccup costs a refresh at
 * worst — and clients re-fetch from the database whenever they reconnect.
 */

let instance: Pusher | null | undefined;

function settings() {
  const appId = process.env.PUSHER_APP_ID;
  const key = process.env.PUSHER_KEY;
  const secret = process.env.PUSHER_SECRET;
  const cluster = process.env.PUSHER_CLUSTER;
  if (!appId || !key || !secret || !cluster) return null;

  // Only for a self-hosted Pusher-compatible server (e.g. soketi). Leave unset
  // for Pusher itself.
  const host = process.env.PUSHER_HOST || undefined;
  const port = process.env.PUSHER_PORT ? Number(process.env.PUSHER_PORT) : undefined;
  const useTLS = process.env.PUSHER_USE_TLS !== 'false';
  return { appId, key, secret, cluster, host, port, useTLS };
}

export function realtimeServer(): Pusher | null {
  if (instance !== undefined) return instance;
  const s = settings();
  instance = s
    ? new Pusher({
        appId: s.appId,
        key: s.key,
        secret: s.secret,
        cluster: s.cluster,
        useTLS: s.useTLS,
        ...(s.host ? { host: s.host, port: s.port ? String(s.port) : undefined } : {}),
      })
    : null;
  return instance;
}

/** Public settings for the browser. The secret never leaves the server. */
export function realtimeClientConfig(): RealtimeClientConfig | null {
  const s = settings();
  if (!s) return null;
  return {
    key: s.key,
    cluster: s.cluster,
    ...(s.host ? { host: s.host, port: s.port, forceTLS: s.useTLS } : {}),
  };
}

/** Pusher refuses events over 10 KB. Leave headroom for the envelope. */
const MAX_EVENT_BYTES = 9000;

/**
 * Sends one event. If `data` is too large it sends `fallback` instead — a small
 * "something changed, fetch it" signal the clients already understand.
 */
export async function publish(
  channels: string | string[],
  event: string,
  data: object,
  fallback?: object
): Promise<void> {
  const client = realtimeServer();
  if (!client) return;

  let payload = data;
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_EVENT_BYTES) {
    if (!fallback) return;
    payload = fallback;
  }

  try {
    await client.trigger(channels, event, payload);
  } catch (error) {
    console.warn('[support/realtime] publish failed:', event, String(error).slice(0, 200));
  }
}

/** Signs a private-channel subscription the caller has ALREADY been authorised for. */
export function authorizeChannel(socketId: string, channel: string): object | null {
  const client = realtimeServer();
  if (!client) return null;
  try {
    return client.authorizeChannel(socketId, channel);
  } catch {
    return null; // malformed socket id
  }
}

/*
 * "Is anyone from support online?" — true while at least one admin has the
 * panel open, because every admin page holds the admin channel. Answered by
 * Pusher, not the database, and cached briefly so a burst of widget opens is
 * one API call.
 */
let onlineCache: { value: boolean; at: number } | null = null;
const ONLINE_TTL_MS = 20_000;

export async function supportOnline(): Promise<boolean | null> {
  const client = realtimeServer();
  if (!client) return null;
  if (onlineCache && Date.now() - onlineCache.at < ONLINE_TTL_MS) return onlineCache.value;

  try {
    const res = await client.get({ path: `/channels/${ADMIN_CHANNEL}` });
    const body = (await res.json()) as { occupied?: boolean };
    onlineCache = { value: Boolean(body.occupied), at: Date.now() };
    return onlineCache.value;
  } catch {
    return null;
  }
}
