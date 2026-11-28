import 'server-only';
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { hasDatabase } from '../db';

/**
 * Who is allowed to read a support conversation.
 *
 * A guest has no account, and by design may have typed a wrong email and
 * phone — so ownership is a signed cookie naming the conversation, not a
 * contact detail. The signature is an HMAC with AUTH_SECRET, so a cookie for
 * one conversation cannot be edited into a cookie for another, and checking it
 * costs no database query (which matters: the database is billed by time
 * awake).
 *
 * httpOnly so page scripts can never read it; SameSite=strict so another site
 * cannot make the browser send it with a forged request.
 */

export const SUPPORT_COOKIE = 'ma-support';
const MAX_AGE_DAYS = 180;

function secret(): string | null {
  const value = process.env.AUTH_SECRET;
  // A short secret is no secret. Treat it as unset rather than pretend.
  return value && value.length >= 32 ? value : null;
}

/** Chat needs somewhere to store messages and a key to sign ownership with. */
export function supportAvailable(): boolean {
  return hasDatabase() && secret() !== null;
}

/** 24 URL-safe characters. Unguessable, and safe inside a channel name. */
export function newPublicId(): string {
  return randomBytes(18).toString('base64url');
}

function sign(publicId: string, key: string): string {
  return createHmac('sha256', key).update(`support:${publicId}`).digest('base64url');
}

export function supportToken(publicId: string): string | null {
  const key = secret();
  return key ? `${publicId}.${sign(publicId, key)}` : null;
}

/** Returns the conversation id the token proves, or null. */
export function verifySupportToken(token: string | undefined | null): string | null {
  const key = secret();
  if (!key || !token) return null;

  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const publicId = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(publicId)) return null;

  const a = Buffer.from(signature);
  const b = Buffer.from(sign(publicId, key));
  return a.length === b.length && timingSafeEqual(a, b) ? publicId : null;
}

/** The conversation this browser has proven it owns, if any. No DB query. */
export async function cookieConversationId(): Promise<string | null> {
  const store = await cookies();
  return verifySupportToken(store.get(SUPPORT_COOKIE)?.value);
}

export const supportCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/',
  maxAge: MAX_AGE_DAYS * 24 * 60 * 60,
};

/** Hashed IP, for spam limits only. The raw address is never stored. */
export function submitterKey(request: Request): string {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown';
  return createHash('sha256').update(`support:${ip}`).digest('hex').slice(0, 32);
}

/* ---- real-time channel names (defined in types.ts, shared with the browser) ---- */

export { ADMIN_CHANNEL, conversationChannel } from './types';

/** Inverse of conversationChannel(), or null if it is not one. */
export function conversationIdFromChannel(channel: string): string | null {
  const m = /^private-support-c-([A-Za-z0-9_-]{16,64})$/.exec(channel);
  return m ? m[1] : null;
}
