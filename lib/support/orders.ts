import 'server-only';
import type { SessionUser } from '../session';
import { verifyOrderAccessToken } from '../orderAccess';
import { cookieConversationId } from './identity';
import { announceConversation, announceMessage } from './events';
import { getConversation, linkOrder, ordersForAccount, supportSql } from './store';
import { ORDER_REF_PATTERN } from './types';

type Sql = NonNullable<Awaited<ReturnType<typeof supportSql>>>;

export const normaliseRef = (value: unknown): string | null => {
  const ref = String(value ?? '').trim().toUpperCase();
  return ORDER_REF_PATTERN.test(ref) ? ref : null;
};

/**
 * Has the customer PROVEN this order is theirs?
 *
 *  - an order access token (issued to the browser that placed it, and shown
 *    in the confirmation link), or
 *  - the order is on their signed-in account.
 *
 * Anything else is a claim: stored for support to check, never treated as
 * proof, and never shown back to the customer as theirs.
 */
export async function orderIsProven(
  sql: Sql,
  reference: string,
  token: string | null,
  user: SessionUser | null
): Promise<boolean> {
  if (token && verifyOrderAccessToken(reference, token)) return true;
  if (!user) return false;
  const mine = await ordersForAccount(sql, user.email);
  return mine.some((o) => o.reference === reference);
}

/**
 * Called by checkout right after an order is saved: if this browser already
 * has a support conversation, the new order number appears in it — so when a
 * customer who was chatting about a failed payment finally gets through, the
 * admin sees which order it became without asking.
 *
 * Best-effort. It never throws, and it costs nothing for the large majority
 * of customers, who have no support cookie: that check needs no database.
 */
export async function linkPlacedOrderToSupport(reference: string): Promise<void> {
  try {
    const publicId = await cookieConversationId();
    if (!publicId) return;
    const sql = await supportSql();
    if (!sql) return;
    const conv = await getConversation(sql, publicId);
    if (!conv) return;

    const { conversation, note } = await linkOrder(
      sql,
      conv,
      reference,
      true,
      `Order ${reference} was placed from this browser and is linked to this conversation.`
    );
    if (note) await announceMessage(conversation, note);
    else await announceConversation(conversation);
  } catch (error) {
    console.warn('[support] could not link placed order:', String(error).slice(0, 200));
  }
}
