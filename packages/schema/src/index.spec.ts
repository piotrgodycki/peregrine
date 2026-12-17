import { describe, expect, it } from 'vitest';
import { CONFIG_FORMAT_VERSION, INGEST_FORMAT_VERSION } from './index.js';

describe('format versions', () => {
  it('start at version 1', () => {
    expect(CONFIG_FORMAT_VERSION).toBe(1);
    expect(INGEST_FORMAT_VERSION).toBe(1);
  });
});
