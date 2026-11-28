/** Small line icons for the support chat, drawn at 24px and scaled by className. */

type P = { className?: string };
const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const ChatIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M20 12.5c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4 20l1.2-3.7C4.4 15.2 4 13.9 4 12.5c0-3.9 3.6-7 8-7s8 3.1 8 7Z" />
    <path d="M8.5 12.5h.01M12 12.5h.01M15.5 12.5h.01" strokeWidth={2.6} />
  </svg>
);

export const SendIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M4.5 12 19.5 4.5l-3.6 15-4.4-6-7-1.5Z" />
    <path d="m11.5 13.5 8-9" />
  </svg>
);

export const PaperclipIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="m20 11.5-7.8 7.8a4.6 4.6 0 0 1-6.5-6.5l8.3-8.3a3.1 3.1 0 0 1 4.4 4.4l-8.3 8.3a1.5 1.5 0 0 1-2.2-2.2l7.6-7.6" />
  </svg>
);

export const CheckIcon = ({ className }: P) => (
  <svg {...base} className={className} viewBox="0 0 16 16">
    <path d="m3 8.5 3 3 7-7" />
  </svg>
);

export const DoubleCheckIcon = ({ className }: P) => (
  <svg {...base} className={className} viewBox="0 0 20 16">
    <path d="m1.5 8.5 3 3 7-7" />
    <path d="m8 11.5 7-7" />
  </svg>
);

export const ClockIcon = ({ className }: P) => (
  <svg {...base} className={className} viewBox="0 0 16 16">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3l2 1.5" />
  </svg>
);

export const ArrowLeftIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M19 12H5m6-6-6 6 6 6" />
  </svg>
);

export const FileIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5l-5-5Z" />
    <path d="M14 3.5v5h5" />
  </svg>
);

export const ReceiptIcon = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M6 3.5h12v17l-2.5-1.5-2 1.5-1.5-1.5-1.5 1.5-2-1.5L6 20.5v-17Z" />
    <path d="M9 8h6M9 11.5h6M9 15h3.5" />
  </svg>
);

export const ChevronDownSmall = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
