/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

// Source text through Vite, so the test needs no Node typings.
const SOURCES = import.meta.glob(['../components/ReopenDialog.tsx', './messages.ts', './adminApiError.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const read = (file: string) => {
  const key = file.startsWith('components/') ? `../${file}` : `./${file.replace('errors/', '')}`;
  const source = SOURCES[key];
  if (source === undefined) throw new Error(`missing source ${file}`);
  return source;
};

/** Files that make up the reopen call. None may render `.message` of a caught value. */
const REOPEN_FILES = ['components/ReopenDialog.tsx', 'errors/messages.ts', 'errors/adminApiError.ts'];

describe('reopen call renders no raw errors', () => {
  it.each(REOPEN_FILES)('%s never reads or renders .message of a caught value', (file) => {
    const source = read(file).replace(/super\('[^']*'\)/g, '');
    expect(source).not.toMatch(/\b(?:err|error|e|ex|cause)\.message\b/);
    expect(source).not.toMatch(/\.message\s*\}/);
  });

  it('ReopenDialog maps the caught value with describeReopenError', () => {
    const source = read('components/ReopenDialog.tsx');
    expect(source).toContain('describeReopenError(');
  });
});
