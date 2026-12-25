import type { ReactNode } from 'react';

/* Line icons on a 20 px grid. They stand next to a label, so screen readers skip them. */

const PATHS = {
  overview: <path d="M3 10.5 10 4l7 6.5M5 9v7.5h10V9M8.5 16.5v-4h3v4" />,
  incidents: <path d="M10 3.5 17.5 16.5h-15ZM10 8.5v3.5M10 14.2v.1" />,
  chat: <path d="M3.5 4.5h13v9h-7l-3.5 3v-3H3.5Z" />,
  config: (
    <path d="M6 5.5v9M6 5.5a1.5 1.5 0 1 0 0-.1M6 14.6a1.5 1.5 0 1 0 0 .1M14 7.4a1.5 1.5 0 1 0 0-.1M14 9c0 3-4 2.5-8 3.5" />
  ),
  menu: <path d="M3 5.5h14M3 10h14M3 14.5h14" />,
  close: <path d="m5 5 10 10M15 5 5 15" />,
  check: <path d="m4.5 10.5 3.7 3.7 7.3-8" />,
  clock: <path d="M10 3a7 7 0 1 0 .01 0M10 6v4.2l2.8 1.6" />,
  alert: <path d="M10 4v7.5M10 15.2v.1" />,
  search: <path d="M8.8 3.5a5.3 5.3 0 1 0 .01 0M12.7 12.7l4 4" />,
  external: <path d="M8 4.5H4.5v11h11V12M11 4h5v5M16 4l-7 7" />,
  up: <path d="M10 16V4.5M5 9.5l5-5 5 5" />,
  stop: <path d="M6 6h8v8H6Z" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
