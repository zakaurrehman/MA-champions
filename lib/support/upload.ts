import 'server-only';
import { randomBytes } from 'node:crypto';
import { put } from '@vercel/blob';
import { sniffImageType } from '../imageSniff';
import type { SupportAttachment } from './types';
import { SUPPORT_MAX_ATTACHMENT_BYTES } from './types';

/** A refusal the customer should see, as opposed to an internal failure. */
export class AttachmentError extends Error {}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/**
 * Validates and stores a chat attachment.
 *
 * The type is decided by the file's own bytes, never by its name or by what
 * the browser claimed: a "receipt.png" that is really an HTML page or a script
 * is refused here, whatever it is called. Only JPEG, PNG, WebP and PDF are
 * accepted, up to 4 MB — the same ceiling Vercel puts on a request.
 *
 * Stored under an unguessable random name. The path does not contain the
 * conversation id, so a shared link to one image reveals nothing else.
 */
export async function storeAttachment(file: File, who: 'customer' | 'admin'): Promise<SupportAttachment> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new AttachmentError(
      'Attachments are not available right now. Please describe the problem in a message instead.'
    );
  }
  if (file.size === 0) throw new AttachmentError('That file is empty.');
  if (file.size > SUPPORT_MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError('That file is over 4 MB. Please send a screenshot instead.');
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf =
    bytes.length > 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d; // %PDF-
  const type = isPdf ? 'application/pdf' : sniffImageType(bytes);
  if (!type) {
    throw new AttachmentError('Only JPG, PNG, WebP images or PDF files can be sent.');
  }

  const ext = EXTENSIONS[type];
  const baseName =
    file.name
      .replace(/\.[^.]*$/, '')
      .replace(/[^\w .-]+/g, '')
      .trim()
      .slice(0, 60) || (isPdf ? 'document' : 'image');

  const blob = await put(
    `support/${who === 'admin' ? 'a' : 'c'}/${randomBytes(16).toString('hex')}.${ext}`,
    Buffer.from(bytes),
    { access: 'public', contentType: type, addRandomSuffix: false }
  );

  return { url: blob.url, type, name: `${baseName}.${ext}`, size: bytes.length };
}
