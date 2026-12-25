'use client';

import { useSyncExternalStore } from 'react';
import { formatTime, timeAgo } from '../lib/format';

const subscribe = () => () => undefined;

/**
 * A moment in the reader's own time zone. The server does not know the zone, so the page
 * arrives with UTC and the browser replaces it.
 */
export function Time({ at, relative = false }: { at: Date; relative?: boolean }) {
  const inBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const local = inBrowser
    ? new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
        hour: '2-digit',
        minute: '2-digit',
      }).format(at)
    : formatTime(at);
  return (
    <time
      dateTime={at.toISOString()}
      title={relative ? local : formatTime(at)}
      suppressHydrationWarning
    >
      {relative ? timeAgo(at) : local}
    </time>
  );
}
