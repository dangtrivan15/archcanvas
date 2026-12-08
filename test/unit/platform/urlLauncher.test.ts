import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createUrlLauncher } from '@/platform/urlLauncher';

describe('createUrlLauncher', () => {
  it('returns the override when provided', () => {
    const override = { open: vi.fn() };
    const launcher = createUrlLauncher(override);
    expect(launcher).toBe(override);
  });

  describe('WebUrlLauncher', () => {
    let windowOpenSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      windowOpenSpy = vi.spyOn(window, 'open').mockReturnValue(window);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('calls window.open with correct arguments', async () => {
      const launcher = createUrlLauncher();
      await launcher.open('https://example.com');
      expect(windowOpenSpy).toHaveBeenCalledWith(
        'https://example.com',
        '_blank',
        'noopener,noreferrer',
      );
    });

    describe('popup blocked fallback', () => {
      let origLocationDescriptor: PropertyDescriptor | undefined;

      beforeEach(() => {
        origLocationDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
      });

      afterEach(() => {
        if (origLocationDescriptor) {
          Object.defineProperty(window, 'location', origLocationDescriptor);
        } else {
          delete (window as any).location;
        }
      });

      it('falls back to window.location.href when popup is blocked', async () => {
        windowOpenSpy.mockReturnValue(null);
        let assignedHref: string | undefined;
        Object.defineProperty(window, 'location', {
          value: {
            ...window.location,
            set href(url: string) { assignedHref = url; },
            get href() { return assignedHref ?? ''; },
          },
          writable: true,
          configurable: true,
        });
        const launcher = createUrlLauncher();
        await launcher.open('https://example.com');
        expect(assignedHref).toBe('https://example.com');
      });
    });
  });
});
