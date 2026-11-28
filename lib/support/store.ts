import 'server-only';
import { db } from '../db';
import { ensureOrdersTable, ensureSupportTables } from '../db-schema';
import type {
  AdminConversationSummary,
  AdminInboxCounts,
  CustomerConversation,
  PickableOrder,
  SupportAttachment,
  SupportMessage,
  SupportOrderContext,
  SupportSender,
  SupportStatus,
} from './types';
import { previewOf } from './sanitize';

/**
 * Every support-chat query lives here. Route handlers authorise; this module
 * only reads and writes.
 */

type Sql = NonNullable<ReturnType<typeof db>>;

/*
 * Tables are created on first use, like the rest of the app — but once per
 * server instance, not once per request. A chat sends many small requests and
 * each DDL statement is a round trip.
 */
let ready: Promise<void> | null = null;

export async function supportSql(): Promise<Sql | null> {
  const sql = db();
  if (!sql) return null;
  ready ??= (async () => {
    // Orders first: the inbox joins against it, and a fresh database may not
    // have taken an order yet.
    await ensureOrdersTable(sql);
    await ensureSupportTables(sql);
  })().catch((error) => {
    ready = null; // retry on the next request rather than caching the failure
    throw error;
  });
  await ready;
  return sql;
}

/* ---------------- rows and mapping ---------------- */

export interface ConversationRow {
  id: string | number;
  public_id: string;
  status: SupportStatus;
  customer_name: string;
  customer_contact: string | null;
  customer_sub: string | null;
  customer_email: string | null;
  order_ref: string | null;
  order_verified: boolean;
  topic: string | null;
  unread_admin: number;
  unread_customer: number;
  admin_read_id: string | number;
  customer_read_id: string | number;
  last_message_at: Date | string;
  last_preview: string | null;
  last_sender: SupportSender | null;
  created_at: Date | string;
}

interface MessageRow {
  id: string | number;
  conversation_id: string | number;
  sender: SupportSender;
  body: string;
  attachment_url: string | null;
  attachment_type: string | null;
  attachment_name: string | null;
  attachment_size: number | null;
  client_id: string | null;
  created_at: Date | string;
}

/** Postgres JSON timestamps carry microseconds; trim to what Date reads everywhere. */
const iso = (value: Date | string): string =>
  new Date(typeof value === 'string' ? value.replace(/(\.\d{3})\d+/, '$1') : value).toISOString();
const num = (value: unknown): number => Number(value ?? 0) || 0;

export function toMessage(r: MessageRow): SupportMessage {
  return {
    id: num(r.id),
    sender: r.sender,
    body: r.body,
    attachment: r.attachment_url
      ? {
          url: r.attachment_url,
          type: r.attachment_type ?? 'application/octet-stream',
          name: r.attachment_name ?? 'attachment',
          size: num(r.attachment_size),
        }
      : null,
    createdAt: iso(r.created_at),
    clientId: r.client_id,
  };
}

export function toCustomerConversation(r: ConversationRow): CustomerConversation {
  return {
    publicId: r.public_id,
    status: r.status,
    customerName: r.customer_name,
    // A typed-in reference is never echoed back to the customer as if it were
    // theirs — only one they proved.
    orderRef: r.order_verified ? r.order_ref : null,
    adminReadId: num(r.admin_read_id),
    unreadCustomer: num(r.unread_customer),
    createdAt: iso(r.created_at),
  };
}

export function toAdminSummary(r: ConversationRow): AdminConversationSummary {
  return {
    id: r.public_id,
    status: r.status,
    customerName: r.customer_name,
    customerContact: r.customer_contact,
    customerEmail: r.customer_email,
    signedIn: Boolean(r.customer_sub),
    orderRef: r.order_ref,
    orderVerified: r.order_verified,
    topic: r.topic,
    unreadAdmin: num(r.unread_admin),
    lastMessageAt: iso(r.last_message_at),
    lastPreview: r.last_preview,
    lastSender: r.last_sender,
    createdAt: iso(r.created_at),
  };
}

/* ---------------- conversations ---------------- */

export async function getConversation(sql: Sql, publicId: string): Promise<ConversationRow | null> {
  const rows = (await sql`
    SELECT * FROM support_conversations WHERE public_id = ${publicId} LIMIT 1
  `) as unknown as ConversationRow[];
  return rows[0] ?? null;
}

/** A signed-in customer's most recent thread, so it follows them across devices. */
export async function latestConversationForAccount(
  sql: Sql,
  sub: string
): Promise<ConversationRow | null> {
  const rows = (await sql`
    SELECT * FROM support_conversations
    WHERE customer_sub = ${sub}
    ORDER BY last_message_at DESC
    LIMIT 1
  `) as unknown as ConversationRow[];
  return rows[0] ?? null;
}

export async function createConversation(
  sql: Sql,
  input: {
    publicId: string;
    name: string;
    contact: string | null;
    sub: string | null;
    email: string | null;
    orderRef: string | null;
    orderVerified: boolean;
    topic: string | null;
    submitterKey: string;
  }
): Promise<ConversationRow> {
  const rows = (await sql`
    INSERT INTO support_conversations (
      public_id, customer_name, customer_contact, customer_sub, customer_email,
      order_ref, order_verified, topic, submitter_key
    ) VALUES (
      ${input.publicId}, ${input.name}, ${input.contact}, ${input.sub}, ${input.email},
      ${input.orderRef}, ${input.orderVerified}, ${input.topic}, ${input.submitterKey}
    )
    RETURNING *
  `) as unknown as ConversationRow[];
  return rows[0];
}

/** Links a guest thread to the account they have since signed in to. */
export async function attachAccount(
  sql: Sql,
  conv: ConversationRow,
  user: { sub: string; email: string }
): Promise<ConversationRow> {
  const rows = (await sql`
    UPDATE support_conversations
    SET customer_sub = ${user.sub}, customer_email = ${user.email}, updated_at = NOW()
    WHERE id = ${conv.id} AND customer_sub IS NULL
    RETURNING *
  `) as unknown as ConversationRow[];
  return rows[0] ?? conv;
}

/* ---------------- spam limits ---------------- */

export async function recentConversationCount(
  sql: Sql,
  submitterKey: string,
  minutes: number
): Promise<number> {
  const rows = (await sql`
    SELECT COUNT(*)::int AS n FROM support_conversations
    WHERE submitter_key = ${submitterKey}
      AND created_at > NOW() - make_interval(mins => ${minutes})
  `) as unknown as { n: number }[];
  return rows[0]?.n ?? 0;
}

export async function recentMessageCounts(
  sql: Sql,
  submitterKey: string
): Promise<{ minute: number; hour: number; attachmentsHour: number }> {
  const rows = (await sql`
    SELECT
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 minute')::int AS minute,
      COUNT(*)::int AS hour,
      COUNT(*) FILTER (WHERE attachment_url IS NOT NULL)::int AS attachments_hour
    FROM support_messages
    WHERE submitter_key = ${submitterKey}
      AND created_at > NOW() - INTERVAL '1 hour'
  `) as unknown as { minute: number; hour: number; attachments_hour: number }[];
  const r = rows[0];
  return { minute: r?.minute ?? 0, hour: r?.hour ?? 0, attachmentsHour: r?.attachments_hour ?? 0 };
}

/* ---------------- messages ---------------- */

/**
 * Stores a message and updates the conversation in ONE statement, so the
 * unread counters, read positions and status can never disagree with the
 * messages that exist.
 *
 * - A customer message reopens the thread and is unread for support.
 * - A support reply moves an open thread to "pending" (waiting on the
 *   customer) and is unread for the customer. Replying never un-resolves.
 * - Sending implies you have read everything before it.
 * - System notes ("order linked") change neither counters nor ordering.
 *
 * A repeated client id (a retry after a dropped connection) inserts nothing and
 * returns the original message, flagged as a duplicate.
 */
export async function insertMessage(
  sql: Sql,
  conv: ConversationRow,
  input: {
    sender: SupportSender;
    body: string;
    attachment: SupportAttachment | null;
    clientId: string | null;
    submitterKey: string | null;
  }
): Promise<{ message: SupportMessage; conversation: ConversationRow; duplicate: boolean }> {
  const preview = previewOf(input.body, input.attachment?.type ?? null);
  const a = input.attachment;

  const rows = (await sql`
    WITH ins AS (
      INSERT INTO support_messages (
        conversation_id, sender, body,
        attachment_url, attachment_type, attachment_name, attachment_size,
        client_id, submitter_key
      ) VALUES (
        ${conv.id}, ${input.sender}, ${input.body},
        ${a?.url ?? null}, ${a?.type ?? null}, ${a?.name ?? null}, ${a?.size ?? null},
        ${input.clientId}, ${input.submitterKey}
      )
      ON CONFLICT (conversation_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
      RETURNING *
    ),
    upd AS (
      UPDATE support_conversations c SET
        last_message_at = CASE WHEN ins.sender = 'system' THEN c.last_message_at ELSE ins.created_at END,
        last_preview    = CASE WHEN ins.sender = 'system' THEN c.last_preview ELSE ${preview} END,
        last_sender     = CASE WHEN ins.sender = 'system' THEN c.last_sender ELSE ins.sender END,
        status = CASE
          WHEN ins.sender = 'customer' THEN 'open'
          WHEN ins.sender = 'admin' AND c.status = 'open' THEN 'pending'
          ELSE c.status
        END,
        unread_admin = CASE
          WHEN ins.sender = 'customer' THEN c.unread_admin + 1
          WHEN ins.sender = 'admin' THEN 0
          ELSE c.unread_admin
        END,
        admin_read_id = CASE WHEN ins.sender = 'admin' THEN ins.id ELSE c.admin_read_id END,
        unread_customer = CASE
          WHEN ins.sender = 'admin' THEN c.unread_customer + 1
          WHEN ins.sender = 'customer' THEN 0
          ELSE c.unread_customer
        END,
        customer_read_id = CASE WHEN ins.sender = 'customer' THEN ins.id ELSE c.customer_read_id END,
        updated_at = NOW()
      FROM ins
      WHERE c.id = ins.conversation_id
      RETURNING c.*
    )
    SELECT (SELECT row_to_json(ins) FROM ins) AS message,
           (SELECT row_to_json(upd) FROM upd) AS conversation
  `) as unknown as { message: MessageRow | null; conversation: ConversationRow | null }[];

  const result = rows[0];
  if (result?.message && result.conversation) {
    return {
      message: toMessage(result.message),
      conversation: result.conversation,
      duplicate: false,
    };
  }

  // Duplicate client id: hand back what was stored the first time.
  const existing = (await sql`
    SELECT * FROM support_messages
    WHERE conversation_id = ${conv.id} AND client_id = ${input.clientId}
    LIMIT 1
  `) as unknown as MessageRow[];
  const fresh = (await getConversation(sql, conv.public_id)) ?? conv;
  if (!existing[0]) throw new Error('message insert returned nothing');
  return { message: toMessage(existing[0]), conversation: fresh, duplicate: true };
}

/**
 * Messages in a conversation, oldest first. With `afterId`, only newer ones —
 * what a client asks for after reconnecting, so nothing missed while offline
 * is lost. Without it, the latest `limit`.
 */
export async function listMessages(
  sql: Sql,
  conversationId: string | number,
  { afterId = 0, limit = 200 }: { afterId?: number; limit?: number } = {}
): Promise<SupportMessage[]> {
  const rows = (
    afterId > 0
      ? await sql`
          SELECT * FROM support_messages
          WHERE conversation_id = ${conversationId} AND id > ${afterId}
          ORDER BY id ASC
          LIMIT ${limit}
        `
      : await sql`
          SELECT * FROM (
            SELECT * FROM support_messages
            WHERE conversation_id = ${conversationId}
            ORDER BY id DESC
            LIMIT ${limit}
          ) latest
          ORDER BY id ASC
        `
  ) as unknown as MessageRow[];
  return rows.map(toMessage);
}

/**
 * Records that one side has read up to a message. Clamped to messages that
 * exist, so a client cannot mark the future as read and break the ticks.
 */
export async function markRead(
  sql: Sql,
  conv: ConversationRow,
  side: 'admin' | 'customer',
  upToId: number
): Promise<ConversationRow> {
  const rows = (
    side === 'admin'
      ? await sql`
          WITH lim AS (
            SELECT LEAST(${upToId}::bigint, COALESCE(MAX(id), 0)) AS upto
            FROM support_messages WHERE conversation_id = ${conv.id}
          )
          UPDATE support_conversations c SET
            admin_read_id = GREATEST(c.admin_read_id, lim.upto),
            unread_admin = (
              SELECT COUNT(*)::int FROM support_messages m
              WHERE m.conversation_id = c.id AND m.sender = 'customer'
                AND m.id > GREATEST(c.admin_read_id, lim.upto)
            )
          FROM lim
          WHERE c.id = ${conv.id}
          RETURNING c.*
        `
      : await sql`
          WITH lim AS (
            SELECT LEAST(${upToId}::bigint, COALESCE(MAX(id), 0)) AS upto
            FROM support_messages WHERE conversation_id = ${conv.id}
          )
          UPDATE support_conversations c SET
            customer_read_id = GREATEST(c.customer_read_id, lim.upto),
            unread_customer = (
              SELECT COUNT(*)::int FROM support_messages m
              WHERE m.conversation_id = c.id AND m.sender = 'admin'
                AND m.id > GREATEST(c.customer_read_id, lim.upto)
            )
          FROM lim
          WHERE c.id = ${conv.id}
          RETURNING c.*
        `
  ) as unknown as ConversationRow[];
  return rows[0] ?? conv;
}

const STATUS_NOTES: Partial<Record<SupportStatus, string>> = {
  resolved: 'Support marked this conversation as resolved. Send a message any time to reopen it.',
  open: 'Conversation reopened.',
};

/** Changes status and leaves a visible note for both sides where it matters. */
export async function setStatus(
  sql: Sql,
  conv: ConversationRow,
  status: SupportStatus
): Promise<{ conversation: ConversationRow; note: SupportMessage | null }> {
  if (conv.status === status) return { conversation: conv, note: null };

  const rows = (await sql`
    UPDATE support_conversations SET status = ${status}, updated_at = NOW()
    WHERE id = ${conv.id}
    RETURNING *
  `) as unknown as ConversationRow[];
  let conversation = rows[0] ?? conv;

  const text = STATUS_NOTES[status];
  if (!text) return { conversation, note: null };
  const inserted = await insertMessage(sql, conversation, {
    sender: 'system',
    body: text,
    attachment: null,
    clientId: null,
    submitterKey: null,
  });
  conversation = inserted.conversation;
  return { conversation, note: inserted.message };
}

/** The note left in the thread when an order is attached, so it stays searchable. */
export const orderNote = (reference: string, verified: boolean) =>
  verified
    ? `Order ${reference} is linked to this conversation.`
    : `Order number ${reference} added — support will check it.`;

/**
 * Attaches an order. A proven link (access token, or the order is on their
 * account) replaces anything; a typed-in one never overwrites a proven one.
 *
 * Every link leaves a note in the thread. The conversation only holds its
 * latest order, so the note is what keeps an earlier order number findable.
 */
export async function linkOrder(
  sql: Sql,
  conv: ConversationRow,
  reference: string,
  verified: boolean,
  note?: string
): Promise<{ conversation: ConversationRow; note: SupportMessage | null }> {
  if (conv.order_ref === reference && (conv.order_verified || !verified)) {
    return { conversation: conv, note: null };
  }
  if (conv.order_verified && !verified) {
    // Keep the proven link; still tell support what the customer said.
    const inserted = await insertMessage(sql, conv, {
      sender: 'system',
      body: `Order number ${reference} mentioned — support will check it.`,
      attachment: null,
      clientId: null,
      submitterKey: null,
    });
    return { conversation: inserted.conversation, note: inserted.message };
  }

  const rows = (await sql`
    UPDATE support_conversations
    SET order_ref = ${reference}, order_verified = ${verified}, updated_at = NOW()
    WHERE id = ${conv.id}
    RETURNING *
  `) as unknown as ConversationRow[];
  const updated = rows[0] ?? conv;

  const inserted = await insertMessage(sql, updated, {
    sender: 'system',
    body: note ?? orderNote(reference, verified),
    attachment: null,
    clientId: null,
    submitterKey: null,
  });
  return { conversation: inserted.conversation, note: inserted.message };
}

/* ---------------- admin inbox ---------------- */

export type InboxFilter = 'all' | SupportStatus | 'unread';

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The inbox. Searches the details given in the chat, the details on the
 * linked order (the customer this was built for may have typed a different
 * email at checkout than the one they give support), and the messages
 * themselves — so an order number mentioned anywhere in a thread finds it.
 */
export async function adminList(
  sql: Sql,
  { filter = 'all', q = '', limit = 100 }: { filter?: InboxFilter; q?: string; limit?: number }
): Promise<AdminConversationSummary[]> {
  const term = q.trim().slice(0, 100);
  const like = `%${escapeLike(term)}%`;
  const digits = term.replace(/\D/g, '');
  const digitsLike = digits.length >= 4 ? `%${digits}%` : '';

  const rows = (await sql`
    SELECT c.*
    FROM support_conversations c
    LEFT JOIN orders o ON o.reference = c.order_ref
    WHERE (
        ${filter} = 'all'
        OR (${filter} = 'unread' AND c.unread_admin > 0)
        OR c.status = ${filter}
      )
      AND (
        ${term} = ''
        OR c.customer_name ILIKE ${like}
        OR c.customer_contact ILIKE ${like}
        OR c.customer_email ILIKE ${like}
        OR c.order_ref ILIKE ${like}
        OR o.customer_name ILIKE ${like}
        OR o.customer_email ILIKE ${like}
        OR EXISTS (
          SELECT 1 FROM support_messages m
          WHERE m.conversation_id = c.id AND m.body ILIKE ${like}
        )
        OR (
          ${digitsLike} <> ''
          AND (
            regexp_replace(COALESCE(c.customer_contact, ''), '\\D', '', 'g') LIKE ${digitsLike}
            OR regexp_replace(COALESCE(o.customer_phone, ''), '\\D', '', 'g') LIKE ${digitsLike}
          )
        )
      )
    ORDER BY c.last_message_at DESC
    LIMIT ${Math.min(Math.max(limit, 1), 200)}
  `) as unknown as ConversationRow[];
  return rows.map(toAdminSummary);
}

export async function adminCounts(sql: Sql): Promise<AdminInboxCounts> {
  const rows = (await sql`
    SELECT
      COUNT(*)::int                                           AS total,
      COUNT(*) FILTER (WHERE status = 'open')::int            AS open,
      COUNT(*) FILTER (WHERE status = 'pending')::int         AS pending,
      COUNT(*) FILTER (WHERE status = 'resolved')::int        AS resolved,
      COUNT(*) FILTER (WHERE unread_admin > 0)::int           AS unread,
      COALESCE(SUM(unread_admin), 0)::int                     AS unread_messages
    FROM support_conversations
  `) as unknown as Record<string, number>[];
  const r = rows[0] ?? {};
  return {
    all: r.total ?? 0,
    open: r.open ?? 0,
    pending: r.pending ?? 0,
    resolved: r.resolved ?? 0,
    unread: r.unread ?? 0,
    unreadMessages: r.unread_messages ?? 0,
  };
}

/* ---------------- orders ---------------- */

interface OrderRow {
  reference: string;
  status: string;
  created_at: Date | string;
  subtotal: string | number;
  currency: string;
  items: unknown;
  payment_method: string | null;
  payment_reference: string | null;
  payment_verified: boolean | null;
  payment_proof_url: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
}

/** Everything support needs to see about an order, next to the chat. Admin only. */
export async function orderContext(sql: Sql, reference: string): Promise<SupportOrderContext | null> {
  const rows = (await sql`
    SELECT reference, status, created_at, subtotal, currency, items,
           payment_method, payment_reference, payment_verified, payment_proof_url,
           customer_name, customer_email, customer_phone
    FROM orders WHERE reference = ${reference} LIMIT 1
  `) as unknown as OrderRow[];
  const r = rows[0];
  if (!r) return null;

  const items = Array.isArray(r.items) ? (r.items as Record<string, unknown>[]) : [];
  return {
    reference: r.reference,
    status: r.status,
    createdAt: iso(r.created_at),
    subtotal: num(r.subtotal),
    currency: r.currency,
    items: items.map((i) => ({
      name: String(i.name ?? i.slug ?? 'Item'),
      quantity: num(i.quantity) || 1,
      variantName: i.variantName ? String(i.variantName) : null,
    })),
    paymentMethod: r.payment_method,
    paymentReference: r.payment_reference,
    paymentVerified: Boolean(r.payment_verified),
    paymentProofUrl: r.payment_proof_url,
    customerName: r.customer_name,
    customerEmail: r.customer_email,
    customerPhone: r.customer_phone,
  };
}

export async function orderExists(sql: Sql, reference: string): Promise<boolean> {
  const rows = (await sql`
    SELECT 1 AS ok FROM orders WHERE reference = ${reference} LIMIT 1
  `) as unknown as { ok: number }[];
  return rows.length > 0;
}

/**
 * Orders on a signed-in customer's account, matched the same way the account
 * page matches them: by email, or by the phone saved on the account.
 */
export async function ordersForAccount(sql: Sql, email: string): Promise<PickableOrder[]> {
  try {
    const rows = (await sql`
      WITH acct AS (
        SELECT RIGHT(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 9) AS tail
        FROM customers WHERE LOWER(email) = LOWER(${email}) LIMIT 1
      )
      SELECT o.reference, o.created_at
      FROM orders o
      LEFT JOIN acct ON TRUE
      WHERE LOWER(o.customer_email) = LOWER(${email})
         OR (
              LENGTH(COALESCE(acct.tail, '')) = 9
              AND RIGHT(regexp_replace(COALESCE(o.customer_phone, ''), '\\D', '', 'g'), 9) = acct.tail
            )
      ORDER BY o.created_at DESC
      LIMIT 50
    `) as unknown as { reference: string; created_at: Date | string }[];
    return rows.map((r) => ({ reference: r.reference, createdAt: iso(r.created_at) }));
  } catch {
    // No customers table yet: email alone still finds their orders.
    const rows = (await sql`
      SELECT reference, created_at FROM orders
      WHERE LOWER(customer_email) = LOWER(${email})
      ORDER BY created_at DESC LIMIT 50
    `) as unknown as { reference: string; created_at: Date | string }[];
    return rows.map((r) => ({ reference: r.reference, createdAt: iso(r.created_at) }));
  }
}
