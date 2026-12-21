import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES } from './icon-names';
import { MATERIAL_SYMBOLS_PLACEHOLDER } from '../vite.config';

const SRC = resolve(__dirname);
const RAW_ICON_SPAN = /className=(?:"ms[\s"]|\{`ms[\s`$])/;

describe('icon font subset', () => {
  it('lists each icon once, as a valid Material Symbols name', () => {
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
    for (const name of ICON_NAMES) expect(name).toMatch(/^[a-z0-9_]+$/);
  });

  it('renders icons only through <Icon>, so TypeScript checks every name against the list', () => {
    const offenders = readdirSync(SRC)
      .filter((file) => file.endsWith('.tsx') && file !== 'shell.tsx')
      .flatMap((file) => readFileSync(resolve(SRC, file), 'utf8').split('\n')
        .map((line, index) => (RAW_ICON_SPAN.test(line) ? `${file}:${index + 1}` : null))
        .filter((hit): hit is string => hit !== null));
    expect(offenders).toEqual([]);
  });

  it('index.html links the icon font through the build placeholder', () => {
    expect(readFileSync(resolve(SRC, '..', 'index.html'), 'utf8')).toContain(MATERIAL_SYMBOLS_PLACEHOLDER);
  });
});
