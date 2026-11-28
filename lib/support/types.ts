/**
 * Support chat types shared by the browser and the server. Nothing in here may
 * import server-only code: the widget and the admin inbox both use these.
 */

export type SupportStatus = 'open' | 'pending' | 'resolved';
export type SupportSender = 'customer' | 'admin' | 'system';

export interface SupportAttachment {
  url: string;
  type: string;
  name: string;
  size: number;
}

export interface SupportMessage {
  id: number;
  sender: SupportSender;
  body: string;
  attachment: SupportAttachment | null;
  /** ISO timestamp. */
  createdAt: string;
  /** Echo of the sender's own id, so an optimistic bubble can be matched up. */
  clientId: string | null;
}

/** What the CUSTOMER is allowed to know about their own conversation. */
export interface CustomerConversation {
  publicId: string;
  status: SupportStatus;
  customerName: string;
  /** Only present when ownership was proven — never a typed-in guess. */
  orderRef: string | null;
  /** Support has read every message up to this id. Drives the ✓✓ ticks. */
  adminReadId: number;
  unreadCustomer: number;
  createdAt: string;
}

/** Order details shown alongside a conversation. */
export interface SupportOrderContext {
  reference: string;
  status: string;
  createdAt: string;
  subtotal: number;
  currency: string;
  items: { name: string; quantity: number; variantName?: string | null }[];
  paymentMethod: string | null;
  paymentReference: string | null;
  paymentVerified: boolean;
  paymentProofUrl: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
}

/** One row of the admin inbox. */
export interface AdminConversationSummary {
  id: string; // public id
  status: SupportStatus;
  customerName: string;
  customerContact: string | null;
  customerEmail: string | null;
  signedIn: boolean;
  orderRef: string | null;
  orderVerified: boolean;
  topic: string | null;
  unreadAdmin: number;
  lastMessageAt: string;
  lastPreview: string | null;
  lastSender: SupportSender | null;
  createdAt: string;
}

export interface AdminConversationDetail extends AdminConversationSummary {
  customerReadId: number;
  messages: SupportMessage[];
  order: SupportOrderContext | null;
}

export interface AdminInboxCounts {
  all: number;
  open: number;
  pending: number;
  resolved: number;
  unread: number;
  /** Total unread messages across every conversation. */
  unreadMessages: number;
}

/** Real-time transport settings handed to the browser. Public values only. */
export interface RealtimeClientConfig {
  key: string;
  cluster: string;
  /** Only set for a self-hosted Pusher-compatible server (e.g. soketi). */
  host?: string;
  port?: number;
  forceTLS?: boolean;
}

/** An order the customer can attach to their conversation. */
export interface PickableOrder {
  reference: string;
  createdAt: string | null;
  /** Present for orders remembered in this browser; proves ownership. */
  token?: string | null;
}

export const SUPPORT_TOPICS = [
  { id: 'payment', label: 'Payment or screenshot problem' },
  { id: 'order', label: 'Order did not go through' },
  { id: 'contact', label: 'I entered the wrong email or phone' },
  { id: 'existing', label: 'Question about my order' },
  { id: 'other', label: 'Something else' },
] as const;

export type SupportTopic = (typeof SUPPORT_TOPICS)[number]['id'];

export const ORDER_REF_PATTERN = /^MA-[A-Z0-9]{5}$/;

/* Real-time channel names. Shared so the browser and server can never disagree. */

/** Every admin tab listens here: new conversations, messages, typing. */
export const ADMIN_CHANNEL = 'private-support-admin';

/** One per conversation: the customer's browser listens here. */
export const conversationChannel = (publicId: string) => `private-support-c-${publicId}`;

/** Shared with the server's own check; the server is the one that counts. */
export const SUPPORT_MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const SUPPORT_ALLOWED_ATTACHMENTS = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export { SUPPORT_MAX_MESSAGE_CHARS } from './sanitize';
