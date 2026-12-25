import { expect, it } from 'vitest';
import { parseTheme } from './theme';

it('reads the theme and follows the system otherwise', () => {
  expect(parseTheme('dark')).toBe('dark');
  expect(parseTheme('neon')).toBe('system');
  expect(parseTheme(undefined)).toBe('system');
});
