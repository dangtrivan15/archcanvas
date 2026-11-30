import { describe, it, expect } from 'vitest';
import { parseAddress, formatAddress, isUnsafeId, canvasNameOf } from '@/core/overlay';

describe('parseAddress', () => {
  const table: [string, { canvas: string; node?: string } | null][] = [
    ['main', { canvas: 'main' }],
    ['main:api', { canvas: 'main', node: 'api' }],
    ['main:a:b', { canvas: 'main', node: 'a:b' }],
    ['', null],
    ['a:', null],
    [':b', null],
  ];
  it.each(table)('parses %j', (input, expected) => {
    expect(parseAddress(input)).toEqual(expected);
  });

  it.each(table.filter(([, e]) => e !== null))('formatAddress round-trips %j', (input, expected) => {
    expect(formatAddress(expected!)).toBe(input);
  });
});

describe('isUnsafeId', () => {
  it.each(['a:b', 'a/b', '@a', 'a b'])('flags %j', (id) => expect(isUnsafeId(id)).toBe(true));
  it('accepts safe ids', () => expect(isUnsafeId('svc-orders_1')).toBe(false));
});

describe('canvasNameOf', () => {
  it('strips directory and extension', () => {
    expect(canvasNameOf('.archcanvas/svc-orders.yaml')).toBe('svc-orders');
    expect(canvasNameOf('.archcanvas/main.yaml')).toBe('main');
  });
});
