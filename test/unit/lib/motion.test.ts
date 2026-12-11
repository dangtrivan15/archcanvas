import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  duration,
  ease,
  spring,
  entrance,
  modalMotion,
  modalTransition,
  popIn,
  prefersReducedMotion,
  reducedFade,
  viewportDuration,
  withReducedMotion,
} from '@/lib/motion';

describe('motion constants', () => {
  describe('duration', () => {
    it('exports expected duration values', () => {
      expect(duration.fast).toBe(0.12);
      expect(duration.normal).toBe(0.15);
      expect(duration.moderate).toBe(0.2);
    });

    it('all durations are positive numbers', () => {
      for (const value of Object.values(duration)) {
        expect(typeof value).toBe('number');
        expect(value).toBeGreaterThan(0);
      }
    });
  });

  describe('ease', () => {
    it('out is the strong ease-out curve', () => {
      expect(ease.out).toEqual([0.23, 1, 0.32, 1]);
    });

    it('inOut is the strong ease-in-out curve', () => {
      expect(ease.inOut).toEqual([0.77, 0, 0.175, 1]);
    });

    it('matches the CSS --ease-out / --ease-in-out tokens', () => {
      const css = readFileSync(resolve(__dirname, '../../../src-web/index.css'), 'utf8');
      expect(css).toContain(`--ease-out: cubic-bezier(${ease.out.join(', ')});`);
      expect(css).toContain(`--ease-in-out: cubic-bezier(${ease.inOut.join(', ')});`);
    });
  });

  describe('spring', () => {
    it('snappy is a no-overshoot spring', () => {
      expect(spring.snappy).toEqual({ type: 'spring', duration: 0.25, bounce: 0 });
    });
  });

  describe('entrance presets', () => {
    it('fadeUp has initial with opacity and y', () => {
      expect(entrance.fadeUp.initial).toEqual({ opacity: 0, y: 8 });
      expect(entrance.fadeUp.animate).toEqual({ opacity: 1, y: 0 });
    });
  });

  describe('modalMotion', () => {
    it('enters in 200 ms and exits in 150 ms with the strong ease-out', () => {
      const m = modalMotion(false);
      expect(m.content.initial).toEqual({ opacity: 0, scale: 0.95 });
      expect(m.content.animate.transition).toEqual(modalTransition.enter);
      expect(m.content.exit.transition).toEqual(modalTransition.exit);
      expect(m.overlay.initial).toEqual({ opacity: 0 });
      expect(modalTransition.enter).toEqual({ duration: 0.2, ease: [0.23, 1, 0.32, 1] });
      expect(modalTransition.exit).toEqual({ duration: 0.15, ease: [0.23, 1, 0.32, 1] });
    });

    it('only fades, over 150 ms, under reduced motion', () => {
      const m = modalMotion(true);
      expect(m.content.initial).toEqual({ opacity: 0 });
      expect(m.content.animate).toEqual({ opacity: 1, transition: reducedFade });
      expect(m.overlay.exit).toEqual({ opacity: 0, transition: reducedFade });
      expect(reducedFade).toEqual({ duration: 0.15, ease: [0.23, 1, 0.32, 1] });
    });
  });
});

describe('withReducedMotion', () => {
  const preset = entrance.fadeUp;

  it('returns preset as-is when prefersReduced is false', () => {
    const result = withReducedMotion(false, preset);
    expect(result.initial).toEqual(preset.initial);
    expect(result.animate).toEqual(preset.animate);
    expect(result.transition).toEqual(preset.transition);
  });

  it('keeps only a 150 ms fade when prefersReduced is true', () => {
    const result = withReducedMotion(true, preset);
    expect(result.initial).toEqual({ opacity: 0 });
    expect(result.animate).toEqual({ opacity: 1 });
    expect(result.exit).toBeUndefined();
    expect(result.transition).toEqual({ duration: 0.15, ease: [0.23, 1, 0.32, 1] });
  });

  it('skips the entrance under reduced motion when the preset does not fade', () => {
    const result = withReducedMotion(true, { initial: { y: 8 }, animate: { y: 0 }, transition: { duration: 0.2 } });
    expect(result.initial).toBe(false);
    expect(result.transition).toEqual({ duration: 0 });
  });

  it('treats null (unknown) as normal motion — plays animations', () => {
    const result = withReducedMotion(null, preset);
    expect(result.initial).toEqual(preset.initial);
    expect(result.transition).toEqual(preset.transition);
  });
});

describe('popIn', () => {
  it('never starts from scale 0', () => {
    const p = popIn(false);
    expect(p.initial).toEqual({ opacity: 0, scale: 0.9 });
    expect(p.transition).toEqual({ duration: 0.15, ease: [0.23, 1, 0.32, 1] });
    expect(p.exit).toEqual({ opacity: 0, scale: 0.9, transition: { duration: 0.12, ease: [0.23, 1, 0.32, 1] } });
  });

  it('keeps only the fade under reduced motion', () => {
    const p = popIn(true);
    expect(p.initial).toEqual({ opacity: 0 });
    expect(p.exit).toEqual({ opacity: 0 });
  });
});

describe('prefersReducedMotion / viewportDuration', () => {
  afterEach(() => vi.restoreAllMocks());

  const stubReducedMotion = (reduce: boolean) =>
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === '(prefers-reduced-motion: reduce)' ? reduce : false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    );

  it('passes the tween duration through normally', () => {
    stubReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(viewportDuration(300)).toBe(300);
  });

  it('makes viewport tweens instant under reduced motion', () => {
    stubReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(viewportDuration(400)).toBe(0);
  });
});
