import { describe, it, expect } from 'vitest';
import { commentLines } from '@/storage/yamlCodec';

describe('commentLines', () => {
  it('finds own-line and end-of-line comments, before the first key and at the end of the file', () => {
    const text = [
      '# header', //               1
      'apiVersion: v1', //         2
      'nodes:', //                 3
      '  # group', //              4
      '  - id: a # trailing', //   5
      '    type: t', //            6
      '# last', //                 7
    ].join('\n');
    expect(commentLines(text)).toEqual([1, 4, 5, 7]);
  });

  it('finds comments inside flow collections', () => {
    const text = ['args: { a: 1, # one', '  b: 2 }', 'list: [x, # two', '  y]'].join('\n');
    expect(commentLines(text)).toEqual([1, 3]);
  });

  it('does not count # inside plain, quoted or block scalars', () => {
    const text = [
      'url: http://x/#a',
      'q: "a # b"',
      "s: 'c # d'",
      'block: |',
      '  # not a comment',
      'folded: >-',
      '  also # not one',
    ].join('\n');
    expect(commentLines(text)).toEqual([]);
  });

  it('is empty for a file without comments, and counts CRLF line ends once', () => {
    expect(commentLines('a: 1\nb: 2\n')).toEqual([]);
    expect(commentLines('a: 1\r\n# c\r\nb: 2\r\n')).toEqual([2]);
  });
});
