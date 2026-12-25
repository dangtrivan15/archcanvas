import type { Settings } from '@/embed/contract';
import { memorySettings, type SettingsPort } from '@/settings/port';

/** A memory port that records each save: every setting as it was handed on, and the fields the save named. */
export function recordingPort(seed: Settings = {}): { port: SettingsPort; writes: Array<{ next: Required<Settings>; change: Partial<Settings> }> } {
  const writes: Array<{ next: Required<Settings>; change: Partial<Settings> }> = [];
  const inner = memorySettings(seed);
  return {
    writes,
    port: {
      read: () => inner.read(),
      write: (next, change) => {
        writes.push({ next, change });
        inner.write(next, change);
      },
    },
  };
}
