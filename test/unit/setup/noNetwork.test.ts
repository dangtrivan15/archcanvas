import { describe, it, expect } from 'vitest';

describe('the test setup', () => {
  it.each(['https://api.github.com/x', 'https://raw.githubusercontent.com/o/r/rev/f'])(
    'rejects a direct request to %s',
    async (url) => {
      await expect(fetch(url)).rejects.toThrow(/fake GitHub/);
    },
  );
});
