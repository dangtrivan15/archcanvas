import { describe, it, expect } from 'vitest';
import { PinError, copyDir, describePin, gitHubTreeUrl, parsePin, parsePinTarget } from '@/storage/pins/pin';

const REV = '3f2a9c1e4b5d6f708192a3b4c5d6e7f809182736';

function catchPinError(fn: () => unknown): PinError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PinError);
    return e as PinError;
  }
  throw new Error('expected a PinError');
}

describe('parsePin', () => {
  it('parses a pin at the repo root', () => {
    expect(parsePin('core', { git: 'https://github.com/Acme/Design.git', rev: REV })).toEqual({
      name: 'core', git: 'https://github.com/Acme/Design', owner: 'Acme', repo: 'Design', path: '', rev: REV,
    });
  });

  it('keeps a trailing-slash URL without the slash', () => {
    expect(parsePin('core', { git: 'https://github.com/acme/d/', rev: REV }).git).toBe('https://github.com/acme/d');
  });

  it('normalises path', () => {
    for (const p of ['services/core', './services/core', 'services/core/', 'services//core'])
      expect(parsePin('c', { git: 'https://github.com/acme/d', rev: REV, path: p }).path).toBe('services/core');
    for (const p of ['', '.', './'])
      expect(parsePin('c', { git: 'https://github.com/acme/d', rev: REV, path: p }).path).toBe('');
  });

  it.each(['../x', 'a/../b', '/abs', 'a\\b', 'C:/x'])('refuses path %s', (p) => {
    expect(() => parsePin('core', { git: 'https://github.com/acme/d', rev: REV, path: p }))
      .toThrow("projects.core: path must be a folder inside the repo: relative, without '..' or a leading '/'");
  });

  it.each(['https://github.com/a/..', 'https://github.com/a/.', 'https://github.com/a/...git'])(
    'refuses a dot repo name %s', (g) => {
      expect(() => parsePin('core', { git: g, rev: REV }))
        .toThrow('projects.core: only GitHub repositories are supported: git: https://github.com/<owner>/<repo>');
    });

  it('recognises the old local-path form', () => {
    const e = catchPinError(() => parsePin('core', { path: '../core' }));
    expect(e.kind).toBe('invalid');
    expect(e.message).toBe('projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).');
  });

  it('needs git', () => {
    expect(() => parsePin('core', { rev: REV })).toThrow('projects.core needs git: https://github.com/<owner>/<repo>');
  });

  it.each(['http://github.com/a/b', 'https://gitlab.com/a/b', 'git@github.com:a/b.git', 'https://github.com/a', 'https://github.com/a/b/c'])(
    'refuses git %s', (g) => {
      expect(() => parsePin('core', { git: g, rev: REV }))
        .toThrow('projects.core: only GitHub repositories are supported: git: https://github.com/<owner>/<repo>');
    });

  it('an absent rev is no-rev', () => {
    const e = catchPinError(() => parsePin('core', { git: 'https://github.com/acme/d' }));
    expect(e.kind).toBe('no-rev');
    expect(e.message).toBe("projects.core has no rev yet: run 'archcanvas update core', or use Update in the app");
  });

  it.each(['main', '3f2a9c1', REV + '0', 'g'.repeat(40)])('refuses rev %s', (rev) => {
    expect(() => parsePin('core', { git: 'https://github.com/acme/d', rev }))
      .toThrow('projects.core: rev must be a full 40-character commit id');
  });

  it('refuses a non-mapping entry', () => {
    expect(() => parsePin('core', 'x')).toThrow('projects.core must be a mapping with git: and rev:');
  });

  it('marks invalid entries with the invalid kind', () => {
    expect(catchPinError(() => parsePin('core', 'x')).kind).toBe('invalid');
  });
});

describe('parsePinTarget', () => {
  it('accepts an absent rev', () => {
    expect(parsePinTarget('core', { git: 'https://github.com/acme/d' }).repo).toBe('d');
  });
});

describe('pin helpers', () => {
  it('copyDir lowercases owner, repo and rev', () => {
    expect(copyDir(parsePin('c', { git: 'https://github.com/Acme/Design', rev: REV.toUpperCase(), path: 'svc' })))
      .toBe(`.archcanvas/vendor/github.com/acme/design/${REV}/svc`);
  });

  it('copyDir omits the path at the repo root', () => {
    expect(copyDir(parsePin('c', { git: 'https://github.com/acme/d', rev: REV })))
      .toBe(`.archcanvas/vendor/github.com/acme/d/${REV}`);
  });

  it('describePin and gitHubTreeUrl', () => {
    const pin = parsePin('c', { git: 'https://github.com/acme/d', rev: REV, path: 'svc' });
    expect(describePin(pin)).toBe('https://github.com/acme/d@3f2a9c1/svc');
    expect(gitHubTreeUrl(pin)).toBe(`https://github.com/acme/d/tree/${REV}/svc`);
  });

  it('describePin and gitHubTreeUrl omit the path at the repo root', () => {
    const pin = parsePin('c', { git: 'https://github.com/acme/d', rev: REV });
    expect(describePin(pin)).toBe('https://github.com/acme/d@3f2a9c1');
    expect(gitHubTreeUrl(pin)).toBe(`https://github.com/acme/d/tree/${REV}`);
  });
});
