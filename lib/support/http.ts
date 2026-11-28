import 'server-only';
import { NextResponse } from 'next/server';
import { whatsAppHref } from '../site';
import { SUPPORT_COOKIE, supportCookieOptions, supportToken } from './identity';

/** Chat responses are per-person and must never be cached by anything. */
export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function fail(error: string, status: number, extra: Record<string, unknown> = {}): NextResponse {
  return json({ error, ...extra }, status);
}

/** Issues the signed cookie that proves this browser owns the conversation. */
export function withSupportCookie(res: NextResponse, publicId: string): NextResponse {
  const token = supportToken(publicId);
  if (token) res.cookies.set(SUPPORT_COOKIE, token, supportCookieOptions);
  return res;
}

/**
 * When chat itself cannot work (database down), the customer still needs a
 * way to reach someone — and this is exactly when they need it most.
 */
export function unavailable(): NextResponse {
  return fail(
    'Live chat is temporarily unavailable. Please message us on WhatsApp instead — we will pick it up from there.',
    503,
    { whatsapp: whatsAppHref('Hi, I need help with an order. Your website chat was not working.') }
  );
}

export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const cleanClientId = (value: unknown): string | null => {
  const s = typeof value === 'string' ? value : '';
  return CLIENT_ID_PATTERN.test(s) ? s : null;
};
