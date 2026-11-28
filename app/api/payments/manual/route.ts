import { NextResponse } from 'next/server';
import { createHash, randomBytes } from 'node:crypto';
import { put } from '@vercel/blob';
import { db } from '@/lib/db';
import { ensureOrdersTable } from '@/lib/db-schema';
import { getAllProducts } from '@/lib/products';
import { authoritativeLineTotal } from '@/lib/pricing';
import { getSessionUser } from '@/lib/session';
import { createOrderAccessToken } from '@/lib/orderAccess';
import { site, whatsAppHref } from '@/lib/site';
import { linkPlacedOrderToSupport } from '@/lib/support/orders';
import type { Product } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/*
 * 4 MB, not more. Vercel refuses any request body over 4.5 MB before this code
 * runs, with a plain-text 413 — so the old 6 MB allowance accepted files that
 * could never arrive, and the customer just saw "Could not record your
 * payment". The form compresses screenshots in the browser (ManualPayment.tsx)
 * so a real one is far under this; the margin covers the other form fields.
 */
const MAX_PROOF_BYTES = 4 * 1024 * 1024;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const RATE_WINDOW_HOURS = 1;
const RATE_MAX = 5;

type Method = 'crypto' | 'paypal';

function makeReference(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (const byte of randomBytes(5)) out += alphabet[byte % alphabet.length];
  return `MA-${out}`;
}

function submitterKey(request: Request): string {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown';
  return createHash('sha256').update(ip).digest('hex').slice(0, 32);
}

function methodEnabled(method: Method): boolean {
  return method === 'crypto'
    ? site.cryptoWallets.length > 0
    : Boolean(site.paypalManual.email);
}

interface PricedLine {
  slug: string;
  name: string;
  variantId: string | null;
  variantName: string | null;
  quantity: number;
  unitPrice: number;
  total: number;
  specLines: string[];
}

/** Rebuilds the cart from the catalogue, so the amount is ours, not the page's. */
function priceCart(items: Record<string, unknown>[], products: Product[]) {
  const lines: PricedLine[] = [];
  let subtotal = 0;
  let currency = 'USD';

  for (const line of items.slice(0, 50)) {
    const product = products.find((p) => p.slug === String(line.slug));
    if (!product) continue;

    const quantity = Math.min(99, Math.max(1, Math.floor(Number(line.quantity) || 1)));
    const priced = authoritativeLineTotal(
      product,
      line.variantId ? String(line.variantId) : null,
      quantity
    );
    if (!priced) continue;

    subtotal += priced.total;
    currency = product.currency;
    lines.push({
      slug: product.slug,
      name: product.name,
      variantId: priced.variant?.id ?? null,
      variantName: priced.variant?.name ?? null,
      quantity,
      unitPrice: priced.unitPrice,
      total: priced.total,
      specLines: [],
    });
  }

  return { lines, subtotal: Math.round(subtotal * 100) / 100, currency };
}

/**
 * The message a customer sends us when their payment could not be saved.
 *
 * By this point they have usually ALREADY PAID. "Please message us on
 * WhatsApp" on its own leaves them retyping everything from memory, and
 * whatever they forget is what we need to match the payment. This carries it
 * all, so nothing they entered is lost with the failed request.
 */
function handoffMessage(input: {
  method: Method;
  reference: string;
  network: string;
  name: string;
  email: string;
  phone: string;
  note: string;
  lines: PricedLine[];
  subtotal: number;
  currency: string;
  proofUrl: string | null;
}): string {
  const out = [
    `Hi, I have paid for an order but the website could not save it.`,
    ``,
    `Paid by: ${input.method === 'paypal' ? 'PayPal' : `Crypto (${input.network || 'network not given'})`}`,
    `Transaction ID: ${input.reference}`,
  ];
  if (input.lines.length > 0) {
    out.push(``, `Order:`);
    for (const l of input.lines) {
      out.push(`- ${l.quantity} x ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`);
    }
    out.push(`Total: ${input.subtotal} ${input.currency}`);
  }
  out.push(``, `Name: ${input.name || '-'}`, `Email: ${input.email}`);
  if (input.phone) out.push(`Phone: ${input.phone}`);
  if (input.note) out.push(`Note: ${input.note.slice(0, 300)}`);
  if (input.proofUrl) out.push(`Screenshot: ${input.proofUrl}`);
  else out.push(``, `I will attach my payment screenshot here.`);
  return out.join('\n');
}

/**
 * Records a manual payment claim — crypto or PayPal.
 *
 * Both work the same way: the customer pays outside the site, then tells us
 * the reference and optionally attaches a screenshot. This endpoint does NOT
 * confirm payment. A screenshot is trivial to fabricate, so the order is
 * stored unverified and an admin checks the real account before anything is
 * built.
 *
 * The order total is recomputed from the catalogue, so the amount we expect is
 * ours rather than whatever the page claimed.
 */
export async function POST(request: Request) {
  const sql = db();
  if (!sql) {
    return NextResponse.json(
      { error: 'We cannot record payments right now. Please message us on WhatsApp.' },
      { status: 503 }
    );
  }

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });

  const method = (String(form.get('method') ?? 'crypto') as Method) === 'paypal'
    ? 'paypal'
    : 'crypto';

  if (!methodEnabled(method)) {
    return NextResponse.json({ error: 'That payment method is not enabled.' }, { status: 503 });
  }

  const reference = String(form.get('txReference') ?? '').trim();
  const network = String(form.get('network') ?? '').trim();
  const name = String(form.get('name') ?? '').trim();
  const phone = String(form.get('phone') ?? '').trim().slice(0, 60);
  const email = String(form.get('email') ?? '').trim();
  const note = String(form.get('note') ?? '').trim();

  if (reference.length < 6) {
    return NextResponse.json(
      {
        error:
          method === 'paypal'
            ? 'Please paste the PayPal transaction ID from your receipt.'
            : 'Please paste the transaction ID or hash from your wallet.',
      },
      { status: 400 }
    );
  }
  if (!email.includes('@')) {
    return NextResponse.json(
      { error: 'Please add an email so we can confirm your order.' },
      { status: 400 }
    );
  }

  let items: Record<string, unknown>[] = [];
  try {
    items = JSON.parse(String(form.get('items') ?? '[]')) as Record<string, unknown>[];
  } catch {
    return NextResponse.json({ error: 'Invalid cart.' }, { status: 400 });
  }

  const key = submitterKey(request);
  const user = await getSessionUser();

  // Hoisted so the failure path below can still tell the customer exactly
  // what to send us.
  let priced: ReturnType<typeof priceCart> = { lines: [], subtotal: 0, currency: 'USD' };
  let proofUrl: string | null = null;

  try {
    await ensureOrdersTable(sql);

    const recent = (await sql`
      SELECT COUNT(*)::int AS n
      FROM orders
      WHERE submitter_key = ${key}
        AND created_at > NOW() - make_interval(hours => ${RATE_WINDOW_HOURS})
    `) as unknown as { n: number }[];

    if ((recent[0]?.n ?? 0) >= RATE_MAX) {
      return NextResponse.json(
        { error: 'Too many submissions. Please contact us on WhatsApp.' },
        { status: 429 }
      );
    }

    /* ---- rebuild the cart from the catalogue ---- */

    priced = priceCart(items, await getAllProducts());
    const { lines, subtotal, currency } = priced;

    if (lines.length === 0) {
      /*
       * "Empty" and "sent lines we could not price" are different failures and
       * must not share a message. Saying "your cart is empty" to someone
       * looking at a belt in their cart tells them the site is broken and
       * tells us nothing about why.
       */
      if (items.length > 0) {
        console.error(
          '[payments/manual] no line could be priced. Sent:',
          JSON.stringify(items.slice(0, 10))
        );
        return NextResponse.json(
          {
            error:
              'We could not confirm the price of what is in your cart. Please remove the item, add it again choosing a build, and retry.',
          },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: 'Your cart is empty.' }, { status: 400 });
    }

    /* ---- optional screenshot ---- */

    const file = form.get('proof');

    if (file instanceof File && file.size > 0) {
      if (!ALLOWED.includes(file.type)) {
        return NextResponse.json(
          { error: 'Upload a JPG, PNG, WebP or PDF screenshot.' },
          { status: 400 }
        );
      }
      if (file.size > MAX_PROOF_BYTES) {
        return NextResponse.json(
          { error: 'That file is over 4 MB. Please attach a screenshot of the receipt instead.' },
          { status: 400 }
        );
      }
      if (process.env.BLOB_READ_WRITE_TOKEN) {
        const ext = file.type === 'application/pdf' ? 'pdf' : file.type.split('/')[1] ?? 'jpg';
        const blob = await put(`payment-proofs/${method}-${Date.now()}.${ext}`, file, {
          access: 'public',
          addRandomSuffix: true,
        });
        proofUrl = blob.url;
      } else {
        // Not fatal — the transaction reference is the verifiable part.
        console.warn('[payments/manual] no blob token; proof not stored');
      }
    }

    const orderRef = makeReference();

    await sql`
      INSERT INTO orders (
        reference, kind, channel, status,
        customer_name, customer_email, customer_phone, customer_note,
        items, subtotal, currency, submitter_key,
        payment_method, payment_reference, payment_network, payment_proof_url, payment_verified
      ) VALUES (
        ${orderRef}, 'cart', ${method}, 'new',
        ${name || user?.name || null},
        ${email},
        ${phone || null},
        ${note || null},
        ${JSON.stringify(lines)},
        ${subtotal},
        ${currency},
        ${key},
        ${method},
        ${reference.slice(0, 200)},
        ${method === 'paypal' ? 'PayPal' : network.slice(0, 60) || null},
        ${proofUrl},
        FALSE
      )
    `;

    // If they were already talking to support (say, about this very payment),
    // the new order number appears in that chat. Never throws.
    await linkPlacedOrderToSupport(orderRef);

    /*
     * The token is what lets the confirmation page show the full order without
     * asking the customer to re-enter the email they just typed. It is minted
     * here, server-side, over this reference only.
     */
    return NextResponse.json({
      ok: true,
      reference: orderRef,
      accessToken: createOrderAccessToken(orderRef),
      expected: subtotal,
      currency,
    });
  } catch (error) {
    console.error('[payments/manual] failed:', error);

    /*
     * The usual cause is the database refusing every query (provider quota),
     * which no retry fixes. If pricing had not run yet, run it now — the
     * catalogue is cached, so this works even with the database down — so the
     * WhatsApp message lists the belts and the amount.
     */
    if (priced.lines.length === 0) {
      try {
        priced = priceCart(items, await getAllProducts());
      } catch {
        /* the message still carries the transaction ID and contact details */
      }
    }

    const message = 'Your payment details have NOT been saved — our order system is temporarily unavailable. Please send them to us on WhatsApp so nothing is lost. The message is already written for you.';
    const whatsapp = whatsAppHref(
      handoffMessage({ method, reference, network, name, email, phone, note, proofUrl, ...priced })
    );

    const status = /quota|\b402\b|connect|fetch failed|ECONN|timed? ?out/i.test(String(error))
      ? 503
      : 500;
    return NextResponse.json(
      whatsapp
        ? { error: message, whatsapp }
        : { error: 'Your payment details have NOT been saved. Please contact us so nothing is lost.' },
      { status }
    );
  }
}
