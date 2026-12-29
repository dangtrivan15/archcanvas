import { describe, it, expect } from 'vitest';
import { jobHandleId, jobOfHandle } from '@/components/canvas/jobHandles';

describe('job handle ids', () => {
  it('names the job in a default handle and in a port handle', () => {
    expect(jobHandleId('embeddings', 'target')).toBe('job:embeddings:in');
    expect(jobHandleId('embeddings', 'source')).toBe('job:embeddings:out');
    expect(jobHandleId('embeddings', 'target', 'query-in')).toBe('job:embeddings#query-in');
  });

  it('reads the job back from a job handle, and nothing from any other id', () => {
    expect(jobOfHandle('job:embeddings:in')).toBe('embeddings');
    expect(jobOfHandle('job:embeddings#query-in')).toBe('embeddings');
    expect(jobOfHandle('query-in')).toBeUndefined();
    expect(jobOfHandle('target')).toBeUndefined();
    expect(jobOfHandle(null)).toBeUndefined();
    expect(jobOfHandle(undefined)).toBeUndefined();
  });
});
