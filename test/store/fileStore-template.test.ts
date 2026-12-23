import { describe, it, expect, beforeEach } from 'vitest';
import { useOpenStore, setLocalStorage } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { getTemplateById } from '@/core/templates/loader';
import { parseCanvas } from '@/storage/yamlCodec';
import { currentSession } from '@/shell/currentSession';

/** Simple in-memory localStorage mock */
function createMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    get length() { return store.size; },
    key: (index: number) => [...store.keys()][index] ?? null,
  };
}

describe('fileStore.completeOnboarding with template', () => {
  beforeEach(() => {
    setLocalStorage(createMockStorage());
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
      projectPath: null,
    });
    useOpenStore.setState({ recentProjects: [] });
  });

  it('creates a project from a template', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('microservices')!;
    await useOpenStore.getState().completeOnboarding('template', template);

    // Should have loaded the project
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().file.getState().project).not.toBeNull();
  });

  it('writes template YAML with the correct project name', async () => {
    const fs = new InMemoryFileSystem('MyProject');
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('serverless')!;
    await useOpenStore.getState().completeOnboarding('template', template);

    const content = await fs.readFile('archcanvas/main.yaml');
    const { data } = parseCanvas(content);

    expect(data.project!.name).toBe('MyProject');
  });

  it('loads all template nodes into the project', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('microservices')!;
    await useOpenStore.getState().completeOnboarding('template', template);

    const root = currentSession().file.getState().project!.root;
    expect(root.data.nodes!.length).toBe(template.canvas.nodes!.length);
    expect(root.data.edges!.length).toBe(template.canvas.edges!.length);
  });

  it('adds project to recents', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('monolith')!;
    await useOpenStore.getState().completeOnboarding('template', template);

    const recents = useOpenStore.getState().recentProjects;
    expect(recents.length).toBeGreaterThan(0);
  });

  it('loads the event-driven template', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('event-driven')!;
    await useOpenStore.getState().completeOnboarding('template', template);

    expect(currentSession().file.getState().status).toBe('loaded');
  });
});
