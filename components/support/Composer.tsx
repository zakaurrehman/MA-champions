'use client';

import { useEffect, useRef, useState } from 'react';
import { prepareImageForUpload } from '@/lib/prepareImage';
import { fileSize, useThrottle } from '@/lib/support/client';
import {
  SUPPORT_ALLOWED_ATTACHMENTS,
  SUPPORT_MAX_ATTACHMENT_BYTES,
  SUPPORT_MAX_MESSAGE_CHARS,
} from '@/lib/support/types';
import { CloseIcon } from '@/components/ui/Icons';
import { PaperclipIcon, SendIcon } from './icons';

interface Props {
  onSend: (body: string, file: File | null) => void;
  onTyping?: () => void;
  disabled?: boolean;
  placeholder?: string;
  /** Pre-filled text, e.g. the error checkout showed. Applied when it changes. */
  initialText?: string;
  autoFocus?: boolean;
}

/** Phone screenshots stay at full resolution so a transaction ID is still legible. */
const MAX_EDGE = 2560;

/**
 * Message input shared by both sides.
 *
 * Attachments are compressed in the browser before upload: a 6 MB phone photo
 * of a receipt becomes a few hundred KB, under the 4 MB limit Vercel puts on a
 * request. Anything still too big is refused here with a reason, rather than
 * failing after the customer presses send.
 */
export default function Composer({
  onSend,
  onTyping,
  disabled,
  placeholder = 'Write a message…',
  initialText,
  autoFocus,
}: Props) {
  const [text, setText] = useState(initialText ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const typing = useThrottle(() => onTyping?.(), 2500);

  useEffect(() => {
    if (initialText) setText(initialText);
  }, [initialText]);

  useEffect(() => {
    if (autoFocus) input.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // Grow with the text, up to about five lines.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const choose = async (picked: File | null) => {
    if (!picked) return;
    setError('');
    setPreparing(true);
    try {
      const prepared = picked.type.startsWith('image/')
        ? await prepareImageForUpload(picked, { maxEdge: MAX_EDGE })
        : picked;
      if (!SUPPORT_ALLOWED_ATTACHMENTS.includes(prepared.type)) {
        setError('Send a JPG, PNG or WebP image, or a PDF.');
        return;
      }
      if (prepared.size > SUPPORT_MAX_ATTACHMENT_BYTES) {
        setError(`That file is ${fileSize(prepared.size)} — the limit is 4 MB. A screenshot works best.`);
        return;
      }
      setFile(prepared);
      setPreview(prepared.type.startsWith('image/') ? URL.createObjectURL(prepared) : null);
    } finally {
      setPreparing(false);
    }
  };

  const clearFile = () => {
    setFile(null);
    setPreview(null);
  };

  const canSend = !disabled && !preparing && (text.trim().length > 0 || file);

  const send = () => {
    if (!canSend) return;
    onSend(text.trim(), file);
    setText('');
    setFile(null);
    setPreview(null); // revoked by the cleanup effect; the sender makes its own
    setError('');
    input.current?.focus({ preventScroll: true });
  };

  return (
    <div className="border-t border-line bg-surface px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2.5 sm:px-4 sm:pb-3">
      {(file || preparing) && (
        <div className="mb-2 flex items-center gap-2.5 rounded-[10px] bg-canvas p-2 ring-1 ring-line">
          {preparing ? (
            <p className="px-1 py-2 text-2xs text-muted" role="status">
              Preparing your file…
            </p>
          ) : (
            <>
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob: preview
                <img src={preview} alt="" className="h-11 w-11 shrink-0 rounded-[6px] object-cover" />
              ) : (
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[6px] bg-surface text-[0.625rem] font-bold uppercase text-subtle ring-1 ring-line">
                  PDF
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-ink">{file?.name}</span>
                <span className="block text-[0.6875rem] text-subtle">{file && fileSize(file.size)}</span>
              </span>
              <button
                type="button"
                onClick={clearFile}
                aria-label="Remove attachment"
                className="grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mb-2 px-1 text-2xs leading-relaxed text-link">
          {error}
        </p>
      )}

      <div className="flex items-end gap-2">
        <input
          ref={picker}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            void choose(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => picker.current?.click()}
          disabled={disabled || preparing}
          aria-label="Attach a screenshot or PDF"
          title="Attach a screenshot or PDF"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-canvas hover:text-ink disabled:opacity-40"
        >
          <PaperclipIcon className="h-5 w-5" />
        </button>

        <label className="sr-only" htmlFor="support-composer">
          Message
        </label>
        <textarea
          id="support-composer"
          ref={input}
          rows={1}
          value={text}
          maxLength={SUPPORT_MAX_MESSAGE_CHARS}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value) typing();
          }}
          onKeyDown={(e) => {
            // Enter sends on a keyboard; on a phone the send button does, so
            // Enter can still start a new line.
            const coarse = window.matchMedia?.('(pointer: coarse)').matches;
            if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          className="max-h-[8.25rem] min-h-11 flex-1 resize-none rounded-[22px] border border-line bg-canvas px-4 py-[0.6875rem] text-sm leading-snug text-ink placeholder:text-subtle focus:border-primary focus:outline-none disabled:opacity-50"
        />

        <button
          type="button"
          onClick={send}
          disabled={!canSend}
          aria-label="Send message"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary text-on-primary shadow-sm transition-[transform,background-color,opacity] hover:bg-primary-hover active:scale-95 disabled:opacity-35 motion-reduce:transition-none"
        >
          <SendIcon className="h-5 w-5 -translate-x-px translate-y-px" />
        </button>
      </div>

      {text.length > SUPPORT_MAX_MESSAGE_CHARS - 200 && (
        <p className="mt-1 text-right text-[0.6875rem] tabular-nums text-subtle">
          {SUPPORT_MAX_MESSAGE_CHARS - text.length} characters left
        </p>
      )}
    </div>
  );
}
