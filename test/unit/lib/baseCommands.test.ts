import { describe, it, expect } from 'vitest';
import { immediateBase } from '@/lib/baseCommands';
import { useBaseStore } from '@/store/baseStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

describe('base commands', () => {
  it('the immediate base is the last of the chain, and only once ready', () => {
    const outer = new InMemoryFileSystem('outer');
    const inner = new InMemoryFileSystem('inner');
    useBaseStore.setState({ status: 'ready', chain: [{ name: 'outer', fs: outer }, { name: 'inner', fs: inner }] });
    expect(immediateBase()?.name).toBe('inner');
    useBaseStore.setState({ status: 'failed' });
    expect(immediateBase()).toBeUndefined();
  });
});
