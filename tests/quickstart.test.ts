import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the copyable README example identical to the runnable quickstart', () => {
  const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  expect(read('README.md')).toContain('```js\n' + read('examples/quickstart.mjs') + '```');
});
