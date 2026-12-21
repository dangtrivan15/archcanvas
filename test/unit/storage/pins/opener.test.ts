import { describe, it, expect } from 'vitest';
import { createPinOpener } from '@/storage/pins/opener';
import { PinError } from '@/storage/pins/pin';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { fakeGitHub } from '../../../helpers/fakeGitHub';

const REV = 'a'.repeat(40);
const entry = { git: 'https://github.com/fixtures/proj', rev: REV };

function setup() {
  const fake = fakeGitHub([
    { owner: 'fixtures', repo: 'proj', commits: { [REV]: { 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nname: svc\n' } } },
  ]);
  const root = new InMemoryFileSystem('opened');
  const open = createPinOpener(root, { fetch: fake.fetch, tokenFor: async () => undefined });
  return { fake, root, open };
}

describe('createPinOpener', () => {
  it('returns the same filesystem for the same pin across calls', async () => {
    const { open, root } = setup();
    const a = await open({ name: 'svc', entry, from: root });
    const b = await open({ name: 'other', entry, from: root });
    expect(b).toBe(a);
  });

  it('shares one download between concurrent calls', async () => {
    const { open, root, fake } = setup();
    const [a, b] = await Promise.all([
      open({ name: 'svc', entry, from: root }),
      open({ name: 'svc', entry, from: root }),
    ]);
    expect(b).toBe(a);
    expect(fake.requests.filter((r) => r.includes('/git/trees/'))).toHaveLength(1);
  });

  it('does not keep a failed open', async () => {
    const { open, root, fake } = setup();
    const missing = { git: 'https://github.com/fixtures/nope', rev: REV };
    await expect(open({ name: 'x', entry: missing, from: root })).rejects.toThrow(PinError);
    await expect(open({ name: 'x', entry: missing, from: root })).rejects.toThrow(PinError);
    expect(fake.requests.length).toBeGreaterThan(1);
  });

  it('propagates parse errors as PinError', async () => {
    const { open, root } = setup();
    await expect(open({ name: 'svc', entry: { path: '../x' }, from: root })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(
      open({ name: 'svc', entry: { git: entry.git }, from: root }),
    ).rejects.toMatchObject({ kind: 'no-rev' });
  });
});
