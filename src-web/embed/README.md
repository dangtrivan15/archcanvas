# @archcanvas/react

ArchCanvas as a React component: one sized box that shows an ArchCanvas project, in view mode. The host hands it the
project's files; the box renders the canvas, the side panels and the issue list, behind a shadow root so the host's
styles and the box's styles never meet.

## Install

```sh
npm install https://github.com/dangtrivan15/archcanvas/releases/download/v<version>/archcanvas-react-<version>.tgz
```

## Peers

The host provides these; the package never bundles them.

| Package | Range |
| --- | --- |
| `react` | `^19.2` |
| `react-dom` | `^19.2` |
| `@xyflow/react` | `^12.10` |

## Use

The box fills its parent, so give the parent a size.

```tsx
import { ArchCanvas, CONTRACT_VERSION, type ProjectFile } from '@archcanvas/react';

export function Architecture({ files, before }: { files: readonly ProjectFile[]; before: readonly ProjectFile[] }) {
  return (
    <div style={{ width: '100%', height: 600 }}>
      <ArchCanvas
        contractVersion={CONTRACT_VERSION}
        files={files} // paths relative to the project root: 'archcanvas/main.yaml'
        mode="view"
        baseline={before} // the "before" copy: the box shows what changed since
        changeNotes={[{ address: 'main:web', why: 'The entry point now fronts the cache.' }]}
        theme={{ mode: 'dark' }}
        onEvent={(event) => {
          if (event.type === 'error') console.warn(event.code, event.message);
        }}
      />
    </div>
  );
}
```

The `changeNotes` set the order of the walk through the changes and give each one a why line; they never go into the map.

- **Addresses.** A note's `address` is the one a `selection` event reports for the element: `canvas:node` for a node
  (`main:web`, `orders:api`), and the edge's key for an edge (`main:web→main:api`). A whole subsystem that was added
  or removed is one change, named by its ref node (`main:orders`); the elements inside it have no notes of their own.
- **Order.** The changes the notes name come first, in the notes' order; the rest follow in the walk's own order.
- **Notes that match nothing** are skipped, with one console warning that lists their addresses.

The types in `index.d.ts` are the contract: the props, the events the box sends through `onEvent`, and the handle a
`ref` receives.

## On the host page

What a host should know before it puts the box on a page.

- **Size.** The box fills the element it renders, so give that element a size.
- **Client only.** The component renders in the browser. A server-component host imports it from a client component:
  the package ships no `'use client'` directive.
- **One box per package copy.** A second `<ArchCanvas>` from the same copy shows a message and sends a fatal
  `one-per-page` error. Two copies of the package on one page each show a box.
- **What the box adds to the page.** Tests pin the whole list:
  - its fonts, added to `document.fonts` under `ArchCanvas …` families, beside the host's own faces. They stay on the
    page after the box is gone;
  - zod's shared schema registry, `globalThis.__zod_globalRegistry`, created on import;
  - the panel library's cursor sheet, adopted on `document` only while the pointer is over a panel separator;
  - Export's transient `<a download>` in `<body>`, removed once the download starts.
- **Escape.** Every Escape typed in the box stays in it: a host dialog around the box doesn't close on it.
  Three limits:
  - a host `window` capture listener registered before the box still sees it;
  - an Escape can still close a popover on WebKit;
  - on WebKit, a second Escape with no activation in between may still close a host dialog.
- **Content security policy.** The box needs neither `'unsafe-inline'` nor `'unsafe-eval'`. Its fonts ship inside its
  script as `data:` URLs, and its logo is inlined as a `data:` image, so `font-src data:` and `img-src data:` are the
  two additions beyond `'self'`. This policy is enough. It was measured on Chromium and WebKit while the box mounted,
  opened its palette, a menu and a dialog, dived into a canvas and back, and exported an SVG:

  ```
  default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'
  ```
- **Export.** An exported SVG carries the box's font faces in its own markup, so it doesn't depend on the host page's fonts.
- **Errors in `onEvent`.** Every event goes to the host's `onEvent` through one guard. If it throws, the error is
  passed to `window.reportError` (or `console.error` where there is none) and the box carries on.
- **A crash inside the box.** It is logged once, the box shows a "stopped" card, and a fatal `crashed` event is sent.
- **Teardown errors.** An error thrown while the box is taken down surfaces as an uncaught error. The box doesn't hide it.
- **React tests.** The box unmounts in a microtask, so after `unmount()` run `await act(async () => {})` before you
  check what it released.
- **`StrictMode`.** The host's `StrictMode` doesn't reach the box's tree, which runs in its own React root.

## License

Your choice of the Elastic License 2.0 (ELv2) or the GNU Affero General Public License, version 3 only
(`Elastic-2.0 OR AGPL-3.0-only`): `LICENSE` and `LICENSE-AGPL` hold the two texts. The choice covers the source the package is
built from too: the [ArchCanvas repository](https://github.com/dangtrivan15/archcanvas), at the release's tag (`v<version>`).
