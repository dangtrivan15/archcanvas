// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { listProjectFiles, downloadFile } from '@/storage/pins/github';
import { PinError, type Pin } from '@/storage/pins/pin';
import { fakeGitHub } from '../../../helpers/fakeGitHub';

const REV = 'a'.repeat(40);
const pin: Pin = {
  name: 'svc',
  git: 'https://github.com/fixtures/proj',
  owner: 'fixtures',
  repo: 'proj',
  path: 'svc',
  rev: REV,
};

let server: Server | undefined;
afterEach(
  () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
);

// Serves the fake over a real socket and routes the GitHub hosts to it.
async function serve(fake: ReturnType<typeof fakeGitHub>): Promise<typeof fetch> {
  server = createServer(async (req, res) => {
    const m = /^\/(api|raw)(\/.*)$/.exec(req.url ?? '');
    const host = m?.[1] === 'raw' ? 'raw.githubusercontent.com' : 'api.github.com';
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    headers.delete('host');
    const out = await fake.handle(
      new Request(`https://${host}${m?.[2] ?? '/'}`, { method: req.method, headers }),
    );
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    fetch(
      String(input)
        .replace('https://api.github.com', `${base}/api`)
        .replace('https://raw.githubusercontent.com', `${base}/raw`),
      init,
    )) as typeof fetch;
}

describe('GitHub client over a real socket', () => {
  it('round-trips one project', async () => {
    const fake = fakeGitHub([
      {
        owner: 'fixtures',
        repo: 'proj',
        commits: { [REV]: { 'svc/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nname: svc\n', 'svc/readme.md': 'x' } },
      },
    ]);
    const deps = { fetch: await serve(fake) };
    const files = await listProjectFiles(pin, deps);
    expect(files.map((f) => f.path)).toEqual(['archcanvas/main.yaml']);
    const bytes = await downloadFile(pin, files[0], deps);
    expect(new TextDecoder().decode(bytes)).toBe('apiVersion: archcanvas/v1\nname: svc\n');
  });

  it('maps a 404 to needs-token', async () => {
    const fake = fakeGitHub([]);
    const err = await listProjectFiles(pin, { fetch: await serve(fake) }).catch((e) => e);
    expect(err).toBeInstanceOf(PinError);
    expect(err.kind).toBe('needs-token');
  });
});
