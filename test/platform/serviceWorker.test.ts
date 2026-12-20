import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Answers = Record<string, unknown>;

/** A worker that answers each message type on the port it was handed, as `public/sw.js` does. */
class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  constructor(
    public state: ServiceWorkerState,
    private answers: Answers,
  ) {
    super();
  }
  postMessage(message: { type: string }, transfer: MessagePort[]) {
    this.posted.push(message);
    const answer = this.answers[message.type];
    if (answer !== undefined) transfer[0].postMessage(answer);
  }
  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  active: FakeWorker | null = null;
  update = vi.fn(async () => {});
}

function fakeContainer(opts: { controller?: FakeWorker; registration?: FakeRegistration } = {}) {
  const registration = opts.registration ?? new FakeRegistration();
  return {
    controller: opts.controller ?? null,
    registration,
    register: vi.fn(async () => registration),
  };
}

function installContainer(container: ReturnType<typeof fakeContainer> | undefined) {
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true });
}

function setPageBuild(build: string | null) {
  document.head.querySelector('meta[name="archcanvas-build"]')?.remove();
  if (build === null) return;
  const meta = document.createElement('meta');
  meta.name = 'archcanvas-build';
  meta.content = build;
  document.head.append(meta);
}

const SAVED_AT = '2026-12-01T09:30:00.000Z';
const flush = () => new Promise((r) => setTimeout(r, 20));

async function load() {
  vi.resetModules();
  return import('@/platform/serviceWorker');
}

describe('registerServiceWorker', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', false);
    setPageBuild('build-a');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    installContainer(undefined);
    setPageBuild(null);
  });

  it('does nothing in a browser without service workers', async () => {
    installContainer(undefined);
    const sw = await load();
    expect(() => sw.registerServiceWorker()).not.toThrow();
    expect(sw.getServiceWorkerSignals()).toEqual({ startedFromCache: null, updateWaiting: false });
  });

  it('does nothing on the dev server', async () => {
    vi.stubEnv('DEV', true);
    const container = fakeContainer();
    installContainer(container);
    const sw = await load();
    sw.registerServiceWorker();
    expect(container.register).not.toHaveBeenCalled();
  });

  it('registers /sw.js', async () => {
    const container = fakeContainer();
    installContainer(container);
    const sw = await load();
    sw.registerServiceWorker();
    expect(container.register).toHaveBeenCalledWith('/sw.js');
  });

  it("sets startedFromCache from the worker's served-how reply", async () => {
    const controller = new FakeWorker('activated', {
      'archcanvas:served-how': { fromCache: true, savedAt: SAVED_AT },
    });
    installContainer(fakeContainer({ controller }));
    const sw = await load();
    const seen = vi.fn();
    sw.subscribeServiceWorker(seen);
    sw.registerServiceWorker();
    await flush();
    expect(controller.posted).toEqual([{ type: 'archcanvas:served-how' }]);
    expect(sw.getServiceWorkerSignals().startedFromCache).toEqual({ savedAt: SAVED_AT });
    expect(seen).toHaveBeenLastCalledWith({ startedFromCache: { savedAt: SAVED_AT }, updateWaiting: false });
  });

  it('leaves startedFromCache unset when the network served the page', async () => {
    const controller = new FakeWorker('activated', {
      'archcanvas:served-how': { fromCache: false, savedAt: SAVED_AT },
    });
    installContainer(fakeContainer({ controller }));
    const sw = await load();
    sw.registerServiceWorker();
    await flush();
    expect(sw.getServiceWorkerSignals().startedFromCache).toBeNull();
  });

  it('asks nothing of an uncontrolled page (the first visit)', async () => {
    installContainer(fakeContainer());
    const sw = await load();
    sw.registerServiceWorker();
    await flush();
    expect(sw.getServiceWorkerSignals()).toEqual({ startedFromCache: null, updateWaiting: false });
  });

  it("sets updateWaiting when a waiting worker holds another build than this page's", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker('installed', { 'archcanvas:build': { build: 'build-b' } });
    installContainer(fakeContainer({ registration }));
    const sw = await load();
    sw.registerServiceWorker();
    await flush();
    expect(sw.getServiceWorkerSignals().updateWaiting).toBe(true);
  });

  // Page loads go to the network first, so a page loaded after a deploy already runs the new
  // build while the old worker still controls the tab and the new one waits.
  it("leaves updateWaiting unset when the waiting worker holds this page's own build", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker('installed', { 'archcanvas:build': { build: 'build-a' } });
    installContainer(fakeContainer({ registration }));
    const sw = await load();
    sw.registerServiceWorker();
    await flush();
    expect(sw.getServiceWorkerSignals().updateWaiting).toBe(false);
  });

  it('sets updateWaiting when a newer worker finishes installing while the page is open', async () => {
    const registration = new FakeRegistration();
    installContainer(fakeContainer({ registration }));
    const sw = await load();
    const seen = vi.fn();
    sw.subscribeServiceWorker(seen);
    sw.registerServiceWorker();
    await flush();
    expect(sw.getServiceWorkerSignals().updateWaiting).toBe(false);

    const next = new FakeWorker('installing', { 'archcanvas:build': { build: 'build-b' } });
    registration.installing = next;
    registration.dispatchEvent(new Event('updatefound'));
    registration.installing = null;
    registration.waiting = next;
    next.become('installed');
    await flush();
    expect(sw.getServiceWorkerSignals().updateWaiting).toBe(true);
    expect(seen).toHaveBeenLastCalledWith({ startedFromCache: null, updateWaiting: true });
  });

  it('checks for a new deploy when the page becomes visible again', async () => {
    const registration = new FakeRegistration();
    installContainer(fakeContainer({ registration }));
    const sw = await load();
    sw.registerServiceWorker();
    await flush();
    expect(registration.update).not.toHaveBeenCalled();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('stops telling a listener once it unsubscribes', async () => {
    const controller = new FakeWorker('activated', {
      'archcanvas:served-how': { fromCache: true, savedAt: SAVED_AT },
    });
    installContainer(fakeContainer({ controller }));
    const sw = await load();
    const seen = vi.fn();
    const stop = sw.subscribeServiceWorker(seen);
    stop();
    sw.registerServiceWorker();
    await flush();
    expect(seen).not.toHaveBeenCalled();
  });
});
