/**
 * Support chat message-cleaning tests.
 *
 * Run: npm run test:support
 *
 * These guard what is allowed into the stored chat log. A regression here
 * either stores something that should never be kept (a card number) or
 * mangles something support needs (a transaction ID or phone number).
 */

import assert from 'node:assert/strict';
import {
  SUPPORT_MAX_MESSAGE_CHARS,
  cleanLine,
  cleanMessage,
  previewOf,
  redactCardNumbers,
} from '../lib/support/sanitize.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('\n=== card numbers are never stored ===');

test('a spaced Visa test number is removed', () => {
  const r = redactCardNumbers('my card is 4111 1111 1111 1111 thanks');
  assert.equal(r.text, 'my card is [card number removed] thanks');
  assert.equal(r.redacted, true);
});
test('a dashed Mastercard number is removed', () =>
  assert.equal(redactCardNumbers('5555-5555-5555-4444').text, '[card number removed]'));
test('an unbroken Amex number is removed', () =>
  assert.equal(redactCardNumbers('378282246310005').text, '[card number removed]'));

console.log('\n=== references support needs are kept ===');

test('a PayPal transaction ID survives', () => {
  const r = redactCardNumbers('PayPal ID 7XK29384AB1234567');
  assert.equal(r.text, 'PayPal ID 7XK29384AB1234567');
  assert.equal(r.redacted, false);
});
test('a phone number survives', () =>
  assert.equal(redactCardNumbers('+92 302 405 7417').text, '+92 302 405 7417'));
test('a long number that fails Luhn survives', () =>
  assert.equal(redactCardNumbers('1234567890123').text, '1234567890123'));
test('an order reference survives', () =>
  assert.equal(redactCardNumbers('order MA-7QK2F').text, 'order MA-7QK2F'));
test('a crypto hash survives', () => {
  const hash = '0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060';
  assert.equal(redactCardNumbers(hash).text, hash);
});

console.log('\n=== message bodies ===');

test('zero-width and bidi-override characters are stripped', () =>
  assert.equal(cleanMessage('pa​y‮pal'), 'paypal'));
test('line and paragraph separators are stripped', () =>
  assert.equal(cleanMessage('a b c'), 'abc'));
test('control characters are stripped, newlines kept', () =>
  assert.equal(cleanMessage('line one\u0007\nline two'), 'line one\nline two'));
test('runs of blank lines collapse', () => assert.equal(cleanMessage('a\n\n\n\n\n\nb'), 'a\n\n\nb'));
test('Windows line endings are normalised', () => assert.equal(cleanMessage('a\r\nb'), 'a\nb'));
test('whitespace-only is empty', () => assert.equal(cleanMessage('  \n\t '), ''));
test('length is capped', () =>
  assert.equal(cleanMessage('x'.repeat(SUPPORT_MAX_MESSAGE_CHARS + 500)).length, SUPPORT_MAX_MESSAGE_CHARS));
test('non-string input is handled', () => assert.equal(cleanMessage(null), ''));

console.log('\n=== single-line fields ===');

test('names lose tabs, newlines and invisible characters', () =>
  assert.equal(cleanLine('  Bob\t\nSmith​ ', 80), 'Bob Smith'));
test('names are length-capped', () => assert.equal(cleanLine('y'.repeat(200), 80).length, 80));

console.log('\n=== inbox previews ===');

test('text preview is one line', () => assert.equal(previewOf('hello\n  there', null), 'hello there'));
test('an image with no text previews as Photo', () => assert.equal(previewOf('', 'image/png'), 'Photo'));
test('a PDF with no text previews as PDF', () =>
  assert.equal(previewOf('', 'application/pdf'), 'PDF attachment'));

console.log(`\nALL ${passed} SUPPORT TESTS PASSED\n`);
