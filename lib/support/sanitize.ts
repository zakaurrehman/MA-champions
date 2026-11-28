/*
 * No imports on purpose: scripts/test-support.ts runs this file under bare
 * Node, which cannot resolve the app's extensionless imports.
 */
export const SUPPORT_MAX_MESSAGE_CHARS = 2000;

/**
 * Message text rules, applied on the server before anything is stored.
 *
 * Messages are always rendered as plain text (React escapes them), so this is
 * not about HTML injection. It is about keeping the stored log clean and
 * keeping things out of it that should never be there.
 */

/**
 * Characters removed from every message: ASCII control codes (except newline
 * and tab), zero-width characters, the Unicode line/paragraph separators and
 * the bidirectional overrides that can make text display differently from
 * what it says.
 *
 * Built from code points rather than written as escapes in a regex literal:
 * U+2028/U+2029 are line terminators, and one that ends up literally inside a
 * regex in the source breaks the whole file.
 */
const INVISIBLE_RANGES: [number, number][] = [
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x7f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2066, 0x2069],
];
const esc = (cp: number) => '\\u' + cp.toString(16).padStart(4, '0');
const classOf = (ranges: [number, number][]) =>
  '[' + ranges.map(([a, b]) => (a === b ? esc(a) : `${esc(a)}-${esc(b)}`)).join('') + ']';

const INVISIBLE = new RegExp(classOf(INVISIBLE_RANGES), 'g');
/** Single-line fields also lose tabs and newlines. */
const INVISIBLE_OR_BREAK = new RegExp(classOf([...INVISIBLE_RANGES, [0x09, 0x0a], [0x0d, 0x0d]]), 'g');

/** Luhn check, so only things that really could be card numbers are redacted. */
function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Card numbers are removed before they are stored. Customers trying to prove a
 * payment sometimes paste one, and a chat log is the wrong place to keep it:
 * it is read by staff, backed up and exported.
 *
 * 13–19 digits, optionally grouped by spaces or dashes, that pass Luhn. A PayPal
 * transaction ID (letters and digits) or a crypto hash never matches, so the
 * references support actually needs survive.
 */
export function redactCardNumbers(text: string): { text: string; redacted: boolean } {
  let redacted = false;
  const out = text.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return match;
    redacted = true;
    return '[card number removed]';
  });
  return { text: out, redacted };
}

/**
 * Normalises a message body. Returns '' for anything that is only whitespace.
 *
 * - Invisible and control characters are stripped (newlines and tabs kept).
 * - Runs of blank lines are collapsed, so one message cannot push a thread
 *   off screen.
 * - Length is capped. The client caps too; this is the one that counts.
 */
export function cleanMessage(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, SUPPORT_MAX_MESSAGE_CHARS);
}

/** One-line, length-capped text for names and contact fields. */
export function cleanLine(raw: unknown, max: number): string {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(INVISIBLE_OR_BREAK, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** A short preview for the inbox list. */
export function previewOf(body: string, attachmentType: string | null): string {
  const text = body.replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 140);
  if (!attachmentType) return '';
  return attachmentType === 'application/pdf' ? 'PDF attachment' : 'Photo';
}
