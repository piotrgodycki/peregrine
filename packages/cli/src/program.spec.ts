import { describe, expect, it } from 'vitest';
import { buildProgram } from './program.js';

describe('peregrine CLI', () => {
  it('prints the CLI and config format versions', () => {
    let output = '';
    const program = buildProgram()
      .exitOverride()
      .configureOutput({ writeOut: (text) => (output += text) });

    expect(() => program.parse(['node', 'peregrine', '--version'])).toThrow();
    expect(output.trim()).toBe('0.0.0 (config format v1)');
  });
});
