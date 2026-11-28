'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useCart, selectSubtotal } from '@/lib/cart';
import { formatPrice } from '@/lib/format';
import { prepareImageForUpload } from '@/lib/prepareImage';
import { openSupport } from '@/lib/support/client';

/*
 * Must match app/api/payments/manual/route.ts. Vercel refuses request bodies
 * over 4.5 MB before our code runs, so anything bigger can never arrive — the
 * point of checking here is to say so before the customer presses submit.
 */
const MAX_PROOF_BYTES = 4 * 1024 * 1024;
const ALLOWED_PROOF = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** Keeps a phone screenshot at full resolution so the transaction ID stays sharp. */
const PROOF_MAX_EDGE = 2560;

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

export interface Wallet {
  label: string;
  network: string;
  address: string;
}

interface Props {
  method: 'crypto' | 'paypal';
  wallets?: Wallet[];
  paypalEmail?: string | null;
}

/**
 * Manual payment: the customer pays outside the site, then tells us the
 * reference and attaches a screenshot.
 *
 * One component for crypto and PayPal because the flow is identical — pay,
 * prove, we verify. Only the destination and the wording differ, and
 * duplicating the whole form for that would just be two things to keep in step.
 */
export default function ManualPayment({ method, wallets = [], paypalEmail }: Props) {
  const items = useCart((s) => s.items);
  const subtotal = useCart(selectSubtotal);
  const clear = useCart((s) => s.clear);

  const [open, setOpen] = useState(false);
  const [wallet, setWallet] = useState<Wallet | null>(wallets[0] ?? null);
  const [copied, setCopied] = useState(false);
  const [txReference, setTx] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  /** WhatsApp link carrying everything they entered, when the order could not be saved. */
  const [handoff, setHandoff] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string } | null>(null);
  const router = useRouter();

  const isPayPal = method === 'paypal';
  const destination = isPayPal ? paypalEmail : wallet?.address;

  // Checked BEFORE the empty-cart guard below: submitting clears the cart,
  // so gating this on a non-empty cart would hide it the moment it applies.
  if (done) {
    return (
      <div role="status" className="rounded-[--radius-plate] border border-line p-5 text-center">
        <p className="font-display text-2xl text-ink">Payment submitted</p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your reference is <strong className="text-ink">{done.reference}</strong>. Taking you to
          your order&hellip;
        </p>
      </div>
    );
  }

  if (items.length === 0 || !destination) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(destination);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  /**
   * Compresses the screenshot as it is chosen, then checks what will actually
   * be sent. Phone photos of a screen are often 4–8 MB; the same image as a
   * WebP/JPEG at screen resolution is a few hundred KB.
   */
  const choose = async (picked: File | null) => {
    if (!picked) return;
    setError('');
    setPreparing(true);
    try {
      const file = picked.type.startsWith('image/')
        ? await prepareImageForUpload(picked, { maxEdge: PROOF_MAX_EDGE })
        : picked;

      if (!ALLOWED_PROOF.includes(file.type)) {
        setError('Attach a JPG, PNG, WebP or PDF screenshot of your payment.');
        return;
      }
      if (file.size > MAX_PROOF_BYTES) {
        setError(
          `That file is ${mb(file.size)} MB — the limit is 4 MB. Take a screenshot of the receipt and attach that instead.`
        );
        return;
      }

      if (preview) URL.revokeObjectURL(preview);
      setProof(file);
      // Object URLs keep large files out of React state.
      setPreview(file.type.startsWith('image/') ? URL.createObjectURL(file) : null);
    } finally {
      setPreparing(false);
    }
  };

  const submit = async () => {
    setSending(true);
    setError('');
    setHandoff(null);

    const form = new FormData();
    form.append('method', method);
    form.append('txReference', txReference);
    form.append('network', wallet?.network ?? '');
    form.append('name', name);
    form.append('phone', phone);
    form.append('email', email);
    form.append('note', note);
    form.append(
      'items',
      JSON.stringify(
        items.map((i) => ({
          slug: i.slug,
          variantId: typeof i.selection.variant === 'string' ? i.selection.variant : null,
          quantity: i.quantity,
        }))
      )
    );
    if (proof) form.append('proof', proof);

    try {
      const res = await fetch('/api/payments/manual', { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as {
        reference?: string;
        accessToken?: string;
        error?: string;
        whatsapp?: string;
      };

      // The host's own size limit answers in plain text, not JSON, so it has
      // no `error` to show. Say what happened rather than "could not record".
      if (res.status === 413) {
        setError('That screenshot is too large to send. Remove it and attach a smaller one (under 4 MB).');
        return;
      }

      if (res.ok && data.reference) {
        setDone({ reference: data.reference });
        clear();
        const query = new URLSearchParams({ ref: data.reference });
        if (data.accessToken) query.set('t', data.accessToken);
        router.push(`/order-confirmation?${query}`);
        return;
      }
      setError(data.error ?? 'Could not record your payment.');
      if (data.whatsapp) setHandoff(data.whatsapp);
    } catch {
      setError('Could not reach the server. Please try again.');
    } finally {
      setSending(false);
    }
  };

  const field =
    'w-full rounded-[--radius-plate] border border-subtle/25 bg-canvas px-4 py-2.5 font-body text-sm text-ink placeholder:text-subtle/60 focus:border-primary focus:outline-none';
  const label =
    'mb-1.5 block font-body text-2xs font-semibold uppercase tracking-[0.2em] text-subtle';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-[--radius-plate] border border-subtle/40 px-6 py-3.5 font-display text-sm uppercase tracking-wide text-ink transition-colors hover:border-primary hover:text-link"
      >
        {isPayPal ? 'Pay with PayPal' : 'Pay with crypto'}
      </button>
    );
  }

  return (
    <div className="rounded-[--radius-plate] border border-line p-5">
      <p className="font-body text-sm font-semibold text-ink">
        {isPayPal ? 'Pay with PayPal' : 'Pay with crypto'}
      </p>
      <p className="mt-1.5 text-2xs leading-relaxed text-muted">
        Send {formatPrice(subtotal)}, then paste the transaction ID below so we can confirm it.
      </p>

      {!isPayPal && wallets.length > 1 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {wallets.map((w) => (
            <button
              key={w.address}
              type="button"
              onClick={() => setWallet(w)}
              className={`rounded-[--radius-plate] border px-3 py-1.5 font-body text-2xs font-semibold transition-colors ${
                wallet?.address === w.address
                  ? 'border-primary bg-primary/10 text-link'
                  : 'border-subtle/30 text-muted hover:border-subtle/60'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      )}

      <div className="mt-4 rounded-[--radius-plate] border border-line p-4">
        <p className="font-body text-2xs font-semibold uppercase tracking-[0.16em] text-link">
          {isPayPal ? 'Send to this PayPal account' : `Send on ${wallet?.network} only`}
        </p>
        <p className="mt-2 break-all font-body text-sm tracking-wide text-ink">{destination}</p>
        <button
          type="button"
          onClick={copy}
          className="mt-3 rounded-[--radius-plate] border border-subtle/40 px-4 py-2 font-body text-2xs font-semibold uppercase tracking-[0.14em] text-ink hover:border-primary hover:text-link"
        >
          {copied ? 'Copied' : isPayPal ? 'Copy address' : 'Copy wallet address'}
        </button>
        <p className="mt-3 text-2xs leading-relaxed text-muted">
          {isPayPal
            ? 'Send as “Goods and Services” so you keep PayPal’s buyer protection. Include your email in the note.'
            : 'Crypto transfers cannot be reversed. Check the address and the network before you send.'}
        </p>
      </div>

      <div className="mt-5 grid gap-4">
        <div>
          <label htmlFor={`mp-tx-${method}`} className={label}>
            {isPayPal ? 'PayPal transaction ID' : 'Transaction ID / hash'}
          </label>
          <input
            id={`mp-tx-${method}`}
            value={txReference}
            onChange={(e) => setTx(e.target.value)}
            placeholder={isPayPal ? 'From your PayPal receipt' : 'Paste from your wallet'}
            className={field}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`mp-name-${method}`} className={label}>
              Your name
            </label>
            <input
              id={`mp-name-${method}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={field}
            />
          </div>
          <div>
            <label htmlFor={`mp-email-${method}`} className={label}>
              Email
            </label>
            <input
              id={`mp-email-${method}`}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={field}
            />
          </div>
        </div>

        <div>
          <label htmlFor={`mp-phone-${method}`} className={label}>
            Phone / WhatsApp
          </label>
          <input
            id={`mp-phone-${method}`}
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className={field}
          />
          <p className="mt-1.5 text-2xs text-muted">
            Optional. Either your email or your phone will find this order later.
          </p>
        </div>

        {/*
          A bare file input is easy to miss entirely, and this is the step that
          makes verification quick. Drop zone, thumbnail and filename so it
          reads as a real part of the flow rather than an afterthought.
        */}
        <div>
          <span className={label}>Screenshot of your payment</span>

          <input
            id={`mp-proof-${method}`}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="sr-only"
            onChange={(e) => {
              void choose(e.target.files?.[0] ?? null);
              // Cleared so picking the same file again (after "Remove") still fires.
              e.target.value = '';
            }}
          />

          {preparing ? (
            <div
              role="status"
              className="rounded-[--radius-plate] border-2 border-dashed border-subtle/30 px-4 py-6 text-center text-sm text-muted"
            >
              Preparing your screenshot&hellip;
            </div>
          ) : proof ? (
            <div className="flex items-center gap-3 rounded-[--radius-plate] border border-line p-3">
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob: URL, not a remote asset
                <img
                  src={preview}
                  alt=""
                  className="h-14 w-14 shrink-0 rounded-[--radius-plate] object-cover"
                />
              ) : (
                <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[--radius-plate] border border-line font-body text-2xs uppercase text-subtle">
                  PDF
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-body text-sm text-ink">{proof.name}</span>
                <span className="block text-2xs text-muted">
                  {(proof.size / 1024 / 1024).toFixed(1)} MB
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  if (preview) URL.revokeObjectURL(preview);
                  setProof(null);
                  setPreview(null);
                }}
                className="shrink-0 font-body text-2xs font-semibold uppercase tracking-[0.14em] text-link hover:text-link-hover"
              >
                Remove
              </button>
            </div>
          ) : (
            <label
              htmlFor={`mp-proof-${method}`}
              className="flex cursor-pointer flex-col items-center rounded-[--radius-plate] border-2 border-dashed border-subtle/30 px-4 py-6 text-center transition-colors hover:border-primary"
            >
              <span className="font-body text-sm font-semibold text-ink">
                Attach your payment screenshot
              </span>
              <span className="mt-1 text-2xs text-muted">
                JPG, PNG or PDF up to 4 MB · optional, but it speeds up confirmation
              </span>
            </label>
          )}
        </div>

        <div>
          <label htmlFor={`mp-note-${method}`} className={label}>
            Anything else?
          </label>
          <textarea
            id={`mp-note-${method}`}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={field}
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-link">
          {error}
        </p>
      )}

      {/*
        Not shown alongside the WhatsApp handoff: that only appears when the
        database is down, and the chat needs the database too.
      */}
      {error && !handoff && (
        <button
          type="button"
          onClick={() =>
            openSupport({
              topic: 'payment',
              draft: `I was paying by ${isPayPal ? 'PayPal' : `crypto (${wallet?.network ?? 'network not chosen'})`}${
                txReference.trim() ? `, transaction ID ${txReference.trim()},` : ''
              } and the website said: "${error}"`,
            })
          }
          className="mt-3 block w-full rounded-[--radius-plate] border border-primary px-6 py-3 text-center font-display text-sm uppercase tracking-wide text-link transition-colors hover:bg-primary/10"
        >
          Chat with support about this
        </button>
      )}

      {handoff && (
        <a
          href={handoff}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 block w-full rounded-[--radius-plate] border border-primary px-6 py-3.5 text-center font-display text-sm uppercase tracking-wide text-link transition-colors hover:bg-primary/10"
        >
          Send my payment details on WhatsApp
        </a>
      )}

      <button
        type="button"
        onClick={submit}
        disabled={sending || preparing || txReference.trim().length < 6 || !email.includes('@')}
        className="mt-5 w-full rounded-[--radius-plate] bg-primary px-6 py-3.5 font-display text-sm uppercase tracking-wide text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-40"
      >
        {sending ? 'Submitting…' : 'I have sent the payment'}
      </button>

      <p className="mt-3 text-2xs leading-relaxed text-muted">
        We check every payment before starting your belt. You will get an email once it clears.{' '}
        <button
          type="button"
          onClick={() => openSupport({ topic: 'payment' })}
          className="font-semibold text-link underline-offset-2 hover:underline"
        >
          Problem paying? Chat with us
        </button>
      </p>
    </div>
  );
}
