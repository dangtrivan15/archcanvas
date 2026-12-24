import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useOpenStore } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { currentSession, replaceSession } from '@/shell/currentSession';

// Finishing onboarding through the open store includes the new project's own types, as an open does: it shows
// ('loaded') once they are loaded. Opening a project on a session of the test's own is in fileStore-typesGate.test.ts.

const TYPE_FILE = 'archcanvas/nodedefs/local-queue.yaml';
const QUEUE = `kind: NodeDef
apiVersion: v1
metadata:
  name: queue
  namespace: local
  version: 1.0.0
  displayName: Queue
  description: This project's own queue type.
  icon: MessageSquare
  shape: pipe
spec: {}
`;
const MAIN = `apiVersion: archcanvas/v1
project:
  name: own-types
nodes:
  - { id: q, type: local/queue }
  - { id: svc, type: compute/service }
`;

/** A project whose reads of one file can be held until released. */
class HeldFs extends InMemoryFileSystem {
  private held = new Map<string, { gate: Promise<void>; reached: () => void }>();

  constructor(name: string) {
    super(name);
    this.seed({ 'archcanvas/main.yaml': MAIN, [TYPE_FILE]: QUEUE });
  }

  /** Holds the next reads of `path`. `reached` resolves once one is waiting; `release` lets them through. */
  hold(path: string): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const reachedP = new Promise<void>((r) => (reached = r));
    this.held.set(path, { gate, reached });
    return {
      reached: reachedP,
      release: () => {
        this.held.delete(path);
        release();
      },
    };
  }

  async readFile(path: string): Promise<string> {
    const h = this.held.get(path);
    if (h) {
      h.reached();
      await h.gate;
    }
    return super.readFile(path);
  }
}

const resolvesQueue = () => currentSession().types.getState().resolve('local/queue') !== undefined;

describe('opening a project waits for its own types', () => {
  beforeEach(async () => {
    // As at app start: a fresh website session, with the built-ins before any project.
    replaceSession();
    await vi.waitFor(() => expect(currentSession().types.getState().status).toBe('ready'));
  });

  afterEach(() => currentSession().dispose());

  it('finishing onboarding loads the new project\'s types before it shows', async () => {
    const fs = new HeldFs('app');
    const read = fs.hold(TYPE_FILE);
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const done = useOpenStore.getState().completeOnboarding('blank');
    await read.reached;
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
    read.release();
    await done;

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(resolvesQueue()).toBe(true);
  });
});
