import { describe, it, expect, vi, afterEach } from 'vitest';
import { materializePseudos } from '@/export/materializePseudos';

describe('materializePseudos', () => {
  const elements: HTMLElement[] = [];

  function createElement(): HTMLElement {
    const el = document.createElement('div');
    document.body.appendChild(el);
    elements.push(el);
    return el;
  }

  afterEach(() => {
    for (const el of elements) {
      el.parentNode?.removeChild(el);
    }
    elements.length = 0;
    vi.restoreAllMocks();
  });

  /**
   * Helper to create a mock getComputedStyle that returns pseudo-element data
   * for specific element/pseudo pairs, falling back to the real implementation
   * otherwise.
   */
  function mockGetComputedStyleForPseudos(
    specs: Array<{
      element: HTMLElement;
      pseudo: string;
      props: Record<string, string>;
    }>,
  ) {
    const original = window.getComputedStyle.bind(window);

    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element, pseudoElt?: string | null) => {
        const spec = specs.find(
          (s) => s.element === el && pseudoElt === s.pseudo,
        );

        if (spec) {
          const propNames = Object.keys(spec.props);
          const result = {
            getPropertyValue: (prop: string) => spec.props[prop] ?? '',
            length: propNames.length,
          } as unknown as CSSStyleDeclaration;

          // Add indexed access
          for (let i = 0; i < propNames.length; i++) {
            (result as Record<number, string>)[i] = propNames[i];
          }

          return result;
        }

        return original(el, pseudoElt ?? undefined);
      },
    );
  }

  it('does not add spans when there are no pseudo-elements', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    materializePseudos(original, clone);

    const pseudoSpans = clone.querySelectorAll('[data-pseudo]');
    expect(pseudoSpans.length).toBe(0);
  });

  it('materializes ::before pseudo-element as first child span', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: '""',
          display: 'block',
          position: 'absolute',
        },
      },
    ]);

    materializePseudos(original, clone);

    const beforeSpan = clone.querySelector('[data-pseudo="::before"]');
    expect(beforeSpan).toBeTruthy();
    expect(beforeSpan).toBe(clone.firstChild);
  });

  it('materializes ::after pseudo-element as last child span', () => {
    const original = createElement();
    original.innerHTML = '<span>content</span>';
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::after',
        props: {
          content: '""',
          display: 'block',
        },
      },
    ]);

    materializePseudos(original, clone);

    const afterSpan = clone.querySelector('[data-pseudo="::after"]');
    expect(afterSpan).toBeTruthy();
    expect(afterSpan).toBe(clone.lastChild);
  });

  it('skips pseudo-elements with content: none', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: 'none',
        },
      },
    ]);

    materializePseudos(original, clone);

    const pseudoSpans = clone.querySelectorAll('[data-pseudo]');
    expect(pseudoSpans.length).toBe(0);
  });

  it('skips pseudo-elements with display: none', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: '""',
          display: 'none',
        },
      },
    ]);

    materializePseudos(original, clone);

    const pseudoSpans = clone.querySelectorAll('[data-pseudo]');
    expect(pseudoSpans.length).toBe(0);
  });

  it('copies computed styles to materialized span', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: '""',
          display: 'block',
          position: 'absolute',
          'background-color': 'rgb(255, 0, 0)',
        },
      },
    ]);

    materializePseudos(original, clone);

    const span = clone.querySelector('[data-pseudo="::before"]') as HTMLElement;
    expect(span).toBeTruthy();
    expect(span.style.position).toBe('absolute');
    expect(span.style.backgroundColor).toBe('rgb(255, 0, 0)');
  });

  it('walks child elements and materializes their pseudo-elements', () => {
    const original = createElement();
    const child = document.createElement('div');
    child.className = 'cylinder-cap';
    original.appendChild(child);

    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: child,
        pseudo: '::after',
        props: {
          content: '""',
          display: 'block',
          'border-radius': '50%',
        },
      },
    ]);

    materializePseudos(original, clone);

    const cloneChild = clone.querySelector('.cylinder-cap') as HTMLElement;
    expect(cloneChild).toBeTruthy();
    const afterSpan = cloneChild.querySelector('[data-pseudo="::after"]');
    expect(afterSpan).toBeTruthy();
  });

  it('materializes both ::before and ::after on the same element', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: '""',
          display: 'block',
        },
      },
      {
        element: original,
        pseudo: '::after',
        props: {
          content: '""',
          display: 'block',
        },
      },
    ]);

    materializePseudos(original, clone);

    const beforeSpan = clone.querySelector('[data-pseudo="::before"]');
    const afterSpan = clone.querySelector('[data-pseudo="::after"]');
    expect(beforeSpan).toBeTruthy();
    expect(afterSpan).toBeTruthy();
    expect(beforeSpan).toBe(clone.firstChild);
    expect(afterSpan).toBe(clone.lastChild);
  });

  it('gives every clone element its own pseudo-elements when several elements have them', () => {
    // Mirrors the canvas: nodes whose shape is painted by ::before / ::after
    // (clip-path fill, diamond outline + fill) next to and inside each other.
    const original = createElement();
    original.innerHTML = `
      <div class="a"><span class="a-child"></span></div>
      <div class="b"><div class="c"><span class="c-child"></span></div><span class="b-child"></span></div>
      <div class="d"></div>
      <div class="e"><span class="e-child"></span></div>
    `;
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement;
    const pseudo = (cls: string, which: '::before' | '::after') => ({
      element: q(original, `.${cls}`),
      pseudo: which,
      props: { content: '""', display: 'block', '--source': `${cls}${which}` },
    });
    mockGetComputedStyleForPseudos([
      pseudo('a', '::before'),
      pseudo('b', '::before'),
      pseudo('b', '::after'),
      pseudo('c', '::before'),
      pseudo('e', '::after'),
    ]);

    materializePseudos(original, clone);

    const spans = (cls: string) =>
      [...q(clone, `.${cls}`).children]
        .filter((el) => el.hasAttribute('data-pseudo'))
        .map((el) => `${el.getAttribute('data-pseudo')} ${(el as HTMLElement).style.getPropertyValue('--source')}`);

    expect(spans('a')).toEqual(['::before a::before']);
    expect(spans('b')).toEqual(['::before b::before', '::after b::after']);
    expect(spans('c')).toEqual(['::before c::before']);
    expect(spans('d')).toEqual([]);
    expect(spans('e')).toEqual(['::after e::after']);
    // No pseudo-element lands on an element that has none.
    for (const cls of ['a-child', 'b-child', 'c-child', 'e-child']) {
      expect(spans(cls)).toEqual([]);
    }
    expect(clone.querySelectorAll('[data-pseudo]')).toHaveLength(5);
  });

  it('resolves text content from pseudo-element', () => {
    const original = createElement();
    const clone = original.cloneNode(true) as HTMLElement;
    document.body.appendChild(clone);
    elements.push(clone);

    mockGetComputedStyleForPseudos([
      {
        element: original,
        pseudo: '::before',
        props: {
          content: '"→"',
          display: 'inline',
        },
      },
    ]);

    materializePseudos(original, clone);

    const span = clone.querySelector('[data-pseudo="::before"]');
    expect(span).toBeTruthy();
    expect(span!.textContent).toBe('→');
  });
});
