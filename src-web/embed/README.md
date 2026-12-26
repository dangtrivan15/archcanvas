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

## License

Elastic License 2.0 (ELv2).
