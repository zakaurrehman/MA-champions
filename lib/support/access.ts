import 'server-only';
import { getSessionUser, type SessionUser } from '../session';
import { cookieConversationId } from './identity';
import {
  attachAccount,
  getConversation,
  latestConversationForAccount,
  supportSql,
  type ConversationRow,
} from './store';

type Sql = NonNullable<Awaited<ReturnType<typeof supportSql>>>;

export interface CustomerAccess {
  sql: Sql;
  user: SessionUser | null;
  conversation: ConversationRow | null;
  /**
   * True when the conversation was found through the signed-in account rather
   * than this browser's cookie — the caller should then issue the cookie, so
   * the rest of the session (and the real-time channel) can use it.
   */
  needsCookie: boolean;
}

/**
 * The conversation the CURRENT CALLER may access, and nothing else.
 *
 * 1. This browser's signed cookie, if it names a conversation that exists.
 * 2. Otherwise, the signed-in account's latest conversation.
 *
 * There is deliberately no way to name a conversation in the request — every
 * customer endpoint acts on whatever this returns, so one customer can never
 * point an endpoint at another customer's thread.
 */
export async function customerAccess(
  { lookUpAccount = true }: { lookUpAccount?: boolean } = {}
): Promise<CustomerAccess | null> {
  const sql = await supportSql();
  if (!sql) return null;

  const user = await getSessionUser();
  const cookieId = await cookieConversationId();

  let conversation = cookieId ? await getConversation(sql, cookieId) : null;
  let needsCookie = false;

  if (!conversation && user && lookUpAccount) {
    conversation = await latestConversationForAccount(sql, user.sub);
    needsCookie = Boolean(conversation);
  }

  // A guest who later signs in keeps their thread, now tied to the account.
  if (conversation && user && !conversation.customer_sub) {
    conversation = await attachAccount(sql, conversation, user);
  }

  return { sql, user, conversation, needsCookie };
}
