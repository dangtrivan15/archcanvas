// The scratch host: a page that uses the packed @archcanvas/react the way a host would, with every prop and the
// whole event union, so the shipped declarations are checked end to end.
import { ArchCanvas, CONTRACT_VERSION } from '@archcanvas/react';
import type { ArchCanvasEvent, ArchCanvasHandle, ArchCanvasProps, ProjectFile } from '@archcanvas/react';
// @ts-expect-error the package exports only its entry, so the contract file is not a subpath
import type { Mode } from '@archcanvas/react/contract';
import { StrictMode, useRef } from 'react';
import { createRoot } from 'react-dom/client';

const files: readonly ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: 'apiVersion: archcanvas/v1\nnodes: []\n' },
];
const baseline: readonly ProjectFile[] = [];
const modeNote: Mode | undefined = undefined;

function handleEvent(event: ArchCanvasEvent): void {
  switch (event.type) {
    case 'ready':
      console.log(event.contractVersion, event.version);
      break;
    case 'error':
      console.log(event.code, event.message, event.fatal);
      break;
    case 'issues':
      console.log(event.findings.length, event.summary.total);
      break;
    case 'selection':
      console.log(event.nodes, event.edges);
      break;
    case 'navigate':
      console.log(event.canvas, event.path);
      break;
    case 'openExternal':
      console.log(event.url);
      break;
    case 'settings':
      console.log(event.settings);
      break;
    default: {
      const unreachable: never = event;
      throw new Error(`unhandled event ${String(unreachable)}`);
    }
  }
}

const props: ArchCanvasProps = {
  contractVersion: CONTRACT_VERSION,
  files,
  mode: 'view',
  baseline,
  theme: { mode: 'dark', palette: { background: '#101010', namespaces: { compute: '#3366ff' } } },
  settings: { showStatusBar: false, sidebarWidth: 'narrow' },
  onEvent: handleEvent,
  className: 'host-box',
  style: { width: '100%', height: '100%' },
};

function Host() {
  const handle = useRef<ArchCanvasHandle>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          handle.current?.setFiles(files);
          handle.current?.reveal('main:web');
          handle.current?.fitView();
        }}
      >
        {String(modeNote)}
      </button>
      <ArchCanvas ref={handle} {...props} />
      {/* @ts-expect-error contract version 1 only */}
      <ArchCanvas contractVersion={2} files={files} mode="view" />
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Host />
  </StrictMode>,
);
