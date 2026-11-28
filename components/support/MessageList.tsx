'use client';

import { Fragment, useEffect, useRef } from 'react';
import { fileSize, formatDay, formatTime, type UiMessage } from '@/lib/support/client';
import type { SupportSender } from '@/lib/support/types';
import { CheckIcon, ClockIcon, DoubleCheckIcon, FileIcon } from './icons';

interface Props {
  messages: UiMessage[];
  /** Whose messages sit on the right. */
  self: Exclude<SupportSender, 'system'>;
  /** The other side has read everything up to this id. */
  readUpTo: number;
  typingLabel?: string | null;
  onRetry?: (message: UiMessage) => void;
  /** Rendered above the first message (welcome text, order card). */
  header?: React.ReactNode;
  emptyText?: string;
}

/**
 * The conversation itself, shared by the customer widget and the admin inbox
 * so both sides see the same thing.
 *
 * Plain text only: bodies are rendered as React text, so nothing a customer
 * types can become markup. Line breaks are preserved with whitespace-pre-wrap.
 */
export default function MessageList({
  messages,
  self,
  readUpTo,
  typingLabel,
  onRetry,
  header,
  emptyText,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follow new messages only if the reader is already at the bottom — never
  // yank someone back down while they scroll up through history.
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  const lastKey = messages.length ? `${messages.length}:${messages[messages.length - 1].id}` : '0';
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lastKey, typingLabel]);

  let lastDay = '';

  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      className="support-scroll flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-4"
    >
      {header}

      {messages.length === 0 && emptyText && (
        <p className="mx-auto mt-6 max-w-[18rem] text-center text-2xs leading-relaxed text-subtle">{emptyText}</p>
      )}

      <ol aria-live="polite" aria-relevant="additions" className="flex flex-col gap-1.5">
        {messages.map((m, i) => {
          const day = formatDay(m.createdAt);
          const showDay = day !== lastDay;
          lastDay = day;

          if (m.sender === 'system') {
            return (
              <Fragment key={m.clientId ?? m.id}>
                {showDay && <DaySeparator label={day} />}
                <li className="my-1.5 flex justify-center">
                  <p className="max-w-[85%] rounded-full bg-surface px-3 py-1 text-center text-2xs leading-relaxed text-muted ring-1 ring-line">
                    {m.body}
                  </p>
                </li>
              </Fragment>
            );
          }

          const mine = m.sender === self;
          const prev = messages[i - 1];
          const grouped = prev && prev.sender === m.sender && !showDay;

          return (
            <Fragment key={m.clientId ?? m.id}>
              {showDay && <DaySeparator label={day} />}
              <li className={`flex ${mine ? 'justify-end' : 'justify-start'} ${grouped ? '' : 'mt-2'}`}>
                <div className={`support-bubble group max-w-[82%] ${mine ? 'items-end' : 'items-start'} flex flex-col`}>
                  <div
                    className={`overflow-hidden rounded-[14px] px-3.5 py-2 text-sm leading-relaxed shadow-[0_1px_1px_rgba(0,0,0,0.04)] ${
                      mine
                        ? 'rounded-br-[4px] bg-primary text-on-primary'
                        : 'rounded-bl-[4px] bg-surface text-ink ring-1 ring-line'
                    } ${m.pending === 'failed' ? 'opacity-70' : ''}`}
                  >
                    {m.attachment && <Attachment message={m} mine={mine} />}
                    {m.body && (
                      <p className={`whitespace-pre-wrap break-words ${m.attachment ? 'mt-2' : ''}`}>{m.body}</p>
                    )}
                  </div>

                  <div
                    className={`mt-0.5 flex items-center gap-1 px-1 text-[0.6875rem] tabular-nums text-subtle ${
                      mine ? 'justify-end' : ''
                    }`}
                  >
                    {m.pending === 'failed' ? (
                      <button
                        type="button"
                        onClick={() => onRetry?.(m)}
                        className="font-semibold text-link underline-offset-2 hover:underline"
                      >
                        Not sent — tap to retry
                      </button>
                    ) : (
                      <>
                        <time dateTime={m.createdAt}>{formatTime(m.createdAt)}</time>
                        {mine && <Ticks message={m} readUpTo={readUpTo} />}
                      </>
                    )}
                  </div>
                </div>
              </li>
            </Fragment>
          );
        })}
      </ol>

      {typingLabel && (
        <div className="mt-3 flex items-center gap-2 px-1 text-2xs text-subtle" role="status">
          <span className="support-typing flex gap-1 rounded-full bg-surface px-3 py-2 ring-1 ring-line" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          {typingLabel}
        </div>
      )}
    </div>
  );
}

function DaySeparator({ label }: { label: string }) {
  return (
    <li className="my-3 flex items-center gap-3" aria-label={label}>
      <span className="h-px flex-1 bg-line" />
      <span className="font-body text-[0.625rem] font-semibold uppercase tracking-[0.18em] text-subtle">{label}</span>
      <span className="h-px flex-1 bg-line" />
    </li>
  );
}

/** Sending → sent (one tick) → read (two ticks, gold). */
function Ticks({ message, readUpTo }: { message: UiMessage; readUpTo: number }) {
  if (message.pending === 'sending') {
    return (
      <span title="Sending" className="inline-flex">
        <ClockIcon className="h-3 w-3" />
        <span className="sr-only">Sending</span>
      </span>
    );
  }
  const read = message.id <= readUpTo;
  return read ? (
    <span title="Read" className="inline-flex text-gold">
      <DoubleCheckIcon className="h-3 w-4" />
      <span className="sr-only">Read</span>
    </span>
  ) : (
    <span title="Sent" className="inline-flex">
      <CheckIcon className="h-3 w-3" />
      <span className="sr-only">Sent</span>
    </span>
  );
}

function Attachment({ message, mine }: { message: UiMessage; mine: boolean }) {
  const a = message.attachment!;
  const src = message.localPreview ?? a.url;
  const isImage = a.type.startsWith('image/');

  if (isImage) {
    return (
      <a
        href={message.pending ? undefined : a.url}
        target="_blank"
        rel="noopener noreferrer"
        className="-mx-2 -mt-1 block"
        aria-label={`Open image ${a.name}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- user upload on Blob; sizes vary */}
        <img
          src={src}
          alt={a.name}
          loading="lazy"
          className="max-h-64 w-full max-w-[15rem] rounded-[10px] bg-canvas object-cover"
        />
      </a>
    );
  }

  return (
    <a
      href={message.pending ? undefined : a.url}
      target="_blank"
      rel="noopener noreferrer"
      className={`flex items-center gap-2.5 rounded-[8px] px-2.5 py-2 ${
        mine ? 'bg-black/15' : 'bg-canvas ring-1 ring-line'
      }`}
    >
      <FileIcon className="h-5 w-5 shrink-0" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold">{a.name}</span>
        <span className="block text-[0.6875rem] opacity-80">PDF · {fileSize(a.size)}</span>
      </span>
    </a>
  );
}
