'use client';

import { useState } from 'react';
import { capitalize } from '../lib/describe';
import { parseTheme, type Theme, THEME_COOKIE, THEMES } from '../lib/theme';

const YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Light, dark or as the system says. Kept in a cookie so the next page arrives in it. */
export function ThemeSwitch({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState(initial);
  return (
    <label className="theme-switch">
      Theme
      <select
        value={theme}
        onChange={(event) => {
          const next = parseTheme(event.target.value);
          setTheme(next);
          document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=${YEAR_SECONDS}; samesite=lax`;
          if (next === 'system') delete document.documentElement.dataset.theme;
          else document.documentElement.dataset.theme = next;
        }}
      >
        {THEMES.map((t) => (
          <option key={t} value={t}>
            {capitalize(t)}
          </option>
        ))}
      </select>
    </label>
  );
}
