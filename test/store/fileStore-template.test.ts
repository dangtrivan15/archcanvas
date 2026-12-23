import { describe, it, expect, beforeEach } from 'vitest';
import { useFileStore } from '@/store/fileStore';
import { useOpenStore, setLocalStorage } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { getTemplateById } from '@/core/templates/loader';
import { parseCanvas } from '@/storage/yamlCodec';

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
    useFileStore.setState({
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
    useFileStore.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('microservices')!;
    await useFileStore.getState().completeOnboarding('template', template);

    // Should have loaded the project
    expect(useFileStore.getState().status).toBe('loaded');
    expect(useFileStore.getState().project).not.toBeNull();
  });

  it('writes template YAML with the correct project name', async () => {
    const fs = new InMemoryFileSystem('MyProject');
    useFileStore.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('serverless')!;
    await useFileStore.getState().completeOnboarding('template', template);

    const content = await fs.readFile('archcanvas/main.yaml');
    const { data } = parseCanvas(content);

    expect(data.project!.name).toBe('MyProject');
  });

  it('loads all template nodes into the project', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    useFileStore.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('microservices')!;
    await useFileStore.getState().completeOnboarding('template', template);

    const root = useFileStore.getState().project!.root;
    expect(root.data.nodes!.length).toBe(template.canvas.nodes!.length);
    expect(root.data.edges!.length).toBe(template.canvas.edges!.length);
  });

  it('adds project to recents', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    useFileStore.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('monolith')!;
    await useFileStore.getState().completeOnboarding('template', template);

    const recents = useOpenStore.getState().recentProjects;
    expect(recents.length).toBeGreaterThan(0);
  });

  it('loads the event-driven template', async () => {
    const fs = new InMemoryFileSystem('TestProject');
    useFileStore.setState({ fs, status: 'needs_onboarding' });

    const template = getTemplateById('event-driven')!;
    await useFileStore.getState().completeOnboarding('template', template);

    expect(useFileStore.getState().status).toBe('loaded');
  });
});
