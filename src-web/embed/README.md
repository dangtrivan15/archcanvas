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

export function Architecture({ files }: { files: readonly ProjectFile[] }) {
  return (
    <div style={{ width: '100%', height: 600 }}>
      <ArchCanvas
        contractVersion={CONTRACT_VERSION}
        files={files} // paths relative to the project root: 'archcanvas/main.yaml'
        mode="view"
        theme={{ mode: 'dark' }}
        onEvent={(event) => {
          if (event.type === 'error') console.warn(event.code, event.message);
        }}
      />
    </div>
  );
}
```

The types in `index.d.ts` are the contract: the props, the events the box sends through `onEvent`, and the handle a
`ref` receives.

## On the host page

What a host should know before it puts the box on a page.

- **Size.** The box fills the element it renders, so give that element a size.
- **One box per page.** A second `<ArchCanvas>` shows a message and sends a fatal `one-per-page` error.
- **Fonts.** The box adds its fonts to `document.fonts`, under `ArchCanvas …` families, so they sit beside the
  host's own faces. They stay on the page after the box is gone.
- **Escape.** Every Escape typed in the box stays in it: a host dialog around the box doesn't close on it.
  Three limits:
  - a host `window` capture listener registered before the box still sees it;
  - an Escape can still close a popover on WebKit;
  - on WebKit, a second Escape with no activation in between may still close a host dialog.
- **Content security policy.** The box needs neither `'unsafe-inline'` nor `'unsafe-eval'`. Its fonts ship inside its
  script as `data:` URLs, so `font-src 'self' data:` is the one addition beyond `'self'`. This policy, measured on
  Chromium and WebKit with the box browsed and an SVG exported, is enough:

  ```
  default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'
  ```
- **Export.** An exported SVG embeds the box's fonts, so it looks the same when opened on its own.
- **Errors in `onEvent`.** Every event goes to the host's `onEvent` through one guard. If it throws, the error is
  passed to `window.reportError` (or `console.error` where there is none) and the box carries on.
- **A crash inside the box.** It is logged once, the box shows a "stopped" card, and a fatal `crashed` event is sent.
- **Teardown errors.** An error thrown while the box is taken down surfaces as an uncaught error. The box doesn't hide it.
- **React tests.** The box unmounts in a microtask, so after `unmount()` run `await act(async () => {})` before you
  check what it released.
- **`StrictMode`.** The host's `StrictMode` doesn't reach the box's tree, which runs in its own React root.

## License

Elastic License 2.0 (ELv2).
