import { useState, useCallback, useEffect, useMemo } from 'react';
import { Command } from 'cmdk';
import * as Dialog from '@radix-ui/react-dialog';
import * as VisuallyHidden from '@radix-ui/react-visually-hidden';
import {
  Box,
  CircleSlash,
  ExternalLink,
  EyeOff,
  FileOutput,
  FileText,
  FolderOpen,
  GitCompareArrows,
  Hand,
  Image,
  Layers,
  LayoutGrid,
  LayoutTemplate,
  MousePointer2,
  Package,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  Save,
  Scan,
  Shapes,
  ShieldCheck,
  Square,
  SquareDashedMousePointer,
  SquareStack,
  SwatchBook,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { Node } from '@/types';
import { listNodes } from '@/core/graph/query';
import { listAllEntities } from '@/core/entity/resolver';
import { useProjectWritable } from '@/store/editGate';
import { NEEDS_CONNECTION, isOnline, useConnectivityStore } from '@/store/connectivityStore';
import { useUiStore } from '@/store/uiStore';
import { useDiffStore } from '@/store/diffStore';
import { toggleDiffOverlay } from '@/session/gitDiff';
import { NodeIcon } from '@/components/nodes/NodeIcon';
import { useSession, sendToCanvas, type Session } from '@/session';
import { popupParent, useGuest, type Guest } from '@/guest';
import { useFeatures, type WorkbenchFeatures } from '@/workbench/features';
import { BoxModalHold } from '@/guest/BoxModalHold';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { goToCanvas } from '@/lib/canvasChange';
import { searchRegistry, type RemoteNodeDefSummary } from '@/core/registry/remoteRegistry';
import { ownPins, updatePinnedProject, viewBaseOnGitHub } from '@/lib/baseCommands';

// ---------------------------------------------------------------------------
// Provider interfaces
// ---------------------------------------------------------------------------

interface PaletteResult {
  id: string;
  title: string;
  subtitle?: string;
  /** A lucide component, or a NodeDef icon name rendered by `NodeIcon` exactly as on the canvas. */
  icon?: string | LucideIcon;
  shortcut?: string;
  category: string;
  /** Listed, but can't be chosen; the subtitle says why. */
  disabled?: boolean;
}

interface PaletteProvider {
  category: string;
  search(query: string): PaletteResult[];
  onSelect(result: PaletteResult): void;
}

// ---------------------------------------------------------------------------
// Prefix constants
// ---------------------------------------------------------------------------

const PREFIX_ACTIONS = '>';
const PREFIX_NODES = '@';
const PREFIX_ENTITIES = '#';
const PREFIX_ADD = '+';

/** Commands that change the project, which a view-only project doesn't list. */
const EDIT_ACTION_IDS = new Set([
  'action:save',
  'action:new-from-template',
  'action:undo',
  'action:redo',
  'action:delete-selection',
  'action:create-subsystem',
  'action:auto-layout',
]);
const isEditResult = (id: string) =>
  EDIT_ACTION_IDS.has(id) || id.startsWith('action:update-pin:') || id.startsWith('nodetype:') || id.startsWith('community:');

// Action ids that belong to the git-diff surface. Filtered out of rendered
// results (not just the underlying action list) whenever diffStore.available
// is false, so the feature is hidden entirely — not merely unreachable.
const GIT_DIFF_ACTION_IDS = new Set(['action:toggle-diff', 'action:clear-diff']);

// ---------------------------------------------------------------------------
// Provider implementations
// ---------------------------------------------------------------------------

function nodeSearchProvider(session: Session): PaletteProvider {
  return {
    category: 'Nodes',

    search(query: string): PaletteResult[] {
      const { currentCanvasId } = session.navigation.getState();
      const canvas = session.file.getState().getCanvas(currentCanvasId);
      if (!canvas) return [];

      const nodes: Node[] = listNodes(canvas.data);
      const q = query.toLowerCase();

      return nodes
        .filter((node) => {
          if (q === '') return true;
          const displayName = 'displayName' in node ? (node.displayName ?? node.id) : node.id;
          const type = 'type' in node ? node.type : '';
          return (
            displayName.toLowerCase().includes(q) ||
            node.id.toLowerCase().includes(q) ||
            type.toLowerCase().includes(q)
          );
        })
        .map((node) => {
          const isInline = 'type' in node;
          const displayName = isInline
            ? ((node as { displayName?: string }).displayName ?? node.id)
            : node.id;
          const subtitle = isInline ? (node as { type: string }).type : 'ref';
          return {
            id: `node:${node.id}`,
            title: displayName,
            subtitle,
            icon: Box,
            category: 'Nodes',
          };
        });
    },

    onSelect(result: PaletteResult) {
      const nodeId = result.id.replace(/^node:/, '');
      session.canvas.getState().selectNodes([nodeId]);
    },
  };
}

// ---------------------------------------------------------------------------
// Action helpers
// ---------------------------------------------------------------------------

interface ActionDef {
  id: string;
  title: string;
  subtitle?: string;
  icon: LucideIcon;
  shortcut?: string;
  category: string;
  disabled?: boolean;
  execute: () => void;
}

function filterActions(actions: ActionDef[], query: string): PaletteResult[] {
  if (query === '') return actions;
  const q = query.toLowerCase();
  return actions.filter(
    (a) =>
      a.title.toLowerCase().includes(q) ||
      (a.subtitle ?? '').toLowerCase().includes(q) ||
      (a.shortcut ?? '').toLowerCase().includes(q) ||
      a.category.toLowerCase().includes(q),
  );
}

function createActionProvider(category: string, actions: ActionDef[]): PaletteProvider {
  return {
    category,
    search: (query) => filterActions(actions, query),
    onSelect: (result) => actions.find((a) => a.id === result.id)?.execute(),
  };
}

// ---------------------------------------------------------------------------
// Action definitions by category
// ---------------------------------------------------------------------------

function exportAction(session: Session, guest: Guest, format: 'svg' | 'markdown'): () => void {
  return () => {
    import('@/export').then(({ exportAndSave }) => exportAndSave(session, { format }, popupParent(guest))).catch((err) => {
      console.error('Export failed:', err);
      window.alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };
}

function fileActions(session: Session, guest: Guest, features: WorkbenchFeatures): ActionDef[] {
  const { save } = features;
  return [
    ...(features.open ? [{ id: 'action:open', title: 'Open…', shortcut: '⌘O', icon: FolderOpen, category: 'File', execute: features.open }] : []),
    ...(save ? [{ id: 'action:save', title: 'Save', shortcut: '⌘S', icon: Save, category: 'File', execute: () => save(session) }] : []),
    ...(features.openTemplates ? [{ id: 'action:new-from-template', title: 'New from Template…', icon: LayoutTemplate, category: 'File', execute: features.openTemplates }] : []),
    { id: 'action:export', title: 'Export…', shortcut: '⇧⌘E', icon: FileOutput, category: 'File', execute: () => useUiStore.getState().openExportDialog() },
    { id: 'action:export-svg', title: 'Export as SVG', subtitle: 'Vector image', icon: Image, category: 'File', execute: exportAction(session, guest, 'svg') },
    { id: 'action:export-md', title: 'Export as Markdown', subtitle: 'Text + Mermaid', icon: FileText, category: 'File', execute: exportAction(session, guest, 'markdown') },
  ];
}

function editActions(session: Session): ActionDef[] {
  return [
    { id: 'action:undo', title: 'Undo', shortcut: '⌘Z', icon: Undo2, category: 'Edit', execute: () => session.history.getState().undo() },
    { id: 'action:redo', title: 'Redo', shortcut: '⇧⌘Z', icon: Redo2, category: 'Edit', execute: () => session.history.getState().redo() },
    { id: 'action:select-all', title: 'Select All', shortcut: '⌘A', icon: SquareDashedMousePointer, category: 'Edit', execute: () => {
      const canvasId = session.navigation.getState().currentCanvasId;
      const canvas = session.file.getState().getCanvas(canvasId);
      if (canvas) {
        const nodes = listNodes(canvas.data);
        session.canvas.getState().selectNodes(nodes.map((n) => n.id));
      }
    }},
    { id: 'action:clear-selection', title: 'Clear Selection', shortcut: 'Esc', icon: CircleSlash, category: 'Edit', execute: () => session.canvas.getState().clearSelection() },
    { id: 'action:delete-selection', title: 'Delete Selection', shortcut: 'Delete', icon: Trash2, category: 'Edit', execute: () => session.canvas.getState().deleteSelection(session.navigation.getState().currentCanvasId) },
    { id: 'action:create-subsystem', title: 'Create Subsystem...', icon: SquareStack, category: 'Edit',
      execute: () => setTimeout(() => sendToCanvas(session, { type: 'open-palette', mode: 'subsystem' }), 0),
    },
  ];
}

function viewActions(session: Session, baselineHanded: boolean): ActionDef[] {
  return [
    { id: 'action:fit-view', title: 'Fit View', subtitle: 'Reset viewport to show all nodes', icon: Scan, category: 'View', execute: () => sendToCanvas(session, { type: 'fit-view' }) },
    { id: 'action:auto-layout', title: 'Auto Layout', subtitle: 'Arrange nodes automatically', shortcut: '⇧⌘L', icon: LayoutGrid, category: 'View', execute: () => sendToCanvas(session, { type: 'auto-layout' }) },
    { id: 'action:toggle-diff', title: 'Toggle Diff Overlay', subtitle: baselineHanded ? 'Compare with the baseline' : 'Compare with git HEAD', shortcut: '⇧⌘D', icon: GitCompareArrows, category: 'View', execute: () => toggleDiffOverlay(session) },
    { id: 'action:clear-diff', title: 'Clear Diff Overlay', subtitle: 'Remove diff highlighting', icon: EyeOff, category: 'View', execute: () => session.diff.getState().disable() },
    { id: 'action:toggle-left-panel', title: 'Toggle Left Panel', shortcut: '⌘B', icon: PanelLeft, category: 'View', execute: () => useUiStore.getState().toggleLeftPanel() },
    { id: 'action:toggle-right-panel', title: 'Toggle Right Panel', shortcut: '⇧⌘B', icon: PanelRight, category: 'View', execute: () => useUiStore.getState().toggleRightPanel() },
    { id: 'action:appearance', title: 'Appearance\u2026', subtitle: 'Theme, mode, text size', icon: SwatchBook, category: 'View', execute: () => useUiStore.getState().openAppearanceDialog() },
    { id: 'action:validate-architecture', title: 'Validate Architecture', subtitle: 'Check for anti-patterns and review hints', icon: ShieldCheck, category: 'View', execute: () => {
      session.validation.getState().runValidation();
      useUiStore.getState().openValidationPanel();
    } },
  ];
}

function toolActions(session: Session): ActionDef[] {
  return [
    { id: 'action:tool-select', title: 'Select Mode', subtitle: 'Default pointer tool', icon: MousePointer2, category: 'Tool', execute: () => session.tool.getState().setMode('select') },
    { id: 'action:tool-pan', title: 'Pan Mode', subtitle: 'Drag to pan the canvas', icon: Hand, category: 'Tool', execute: () => session.tool.getState().setMode('pan') },
  ];
}

/** Actions on the git pins of the opened project. */
function pinActions(session: Session, guest: Guest): ActionDef[] {
  const online = isOnline();
  const project = session.file.getState().project;
  const category = 'Base project';
  return [
    ...ownPins(session).map(({ name }): ActionDef => ({
      id: `action:update-pin:${name}`,
      title: `Update pinned project (${name})`,
      subtitle: online ? 'Move the pin to the latest commit' : NEEDS_CONNECTION,
      icon: RefreshCw,
      category,
      disabled: !online,
      execute: () => void updatePinnedProject(session, name),
    })),
    ...(project?.extends
      ? [{
          id: 'action:view-base-on-github',
          title: `View base project on GitHub (${project.extends})`,
          icon: ExternalLink,
          category,
          execute: () => viewBaseOnGitHub(session, guest.openExternal),
        } satisfies ActionDef]
      : []),
  ];
}

function nodeTypeProvider(session: Session): PaletteProvider {
  return {
    category: 'Node types',

    search(query: string): PaletteResult[] {
      const results = session.types.getState().search(query === '' ? '' : query);
      return results
        .map((nodeDef) => ({
          id: `nodetype:${nodeDef.metadata.namespace}/${nodeDef.metadata.name}`,
          title: nodeDef.metadata.displayName ?? nodeDef.metadata.name,
          subtitle: `${nodeDef.metadata.namespace}/${nodeDef.metadata.name}`,
          icon: nodeDef.metadata.icon ?? Square,
          category: 'Node types',
        }));
    },

    onSelect(result: PaletteResult) {
      const typeKey = result.id.replace(/^nodetype:/, '');
      const canvasId = session.navigation.getState().currentCanvasId;
      createNodeFromType(session, canvasId, typeKey);
    },
  };
}

function entityProvider(session: Session): PaletteProvider {
  return {
    category: 'Entities',

    search(query: string): PaletteResult[] {
      const project = session.file.getState().project;
      if (!project) return [];

      const allEntities = listAllEntities(project);
      const q = query.toLowerCase();

      return allEntities
        .filter((entity) => {
          if (q === '') return true;
          return (
            entity.name.toLowerCase().includes(q) ||
            (entity.description ?? '').toLowerCase().includes(q)
          );
        })
        .map((entity) => ({
          id: `entity:${entity.name}`,
          title: entity.name,
          subtitle: entity.description
            ? `${entity.description} — ${entity.definedIn.join(', ')}`
            : entity.definedIn.join(', '),
          icon: Shapes,
          category: 'Entities',
        }));
    },

    onSelect(result: PaletteResult) {
      const entityName = result.id.replace(/^entity:/, '');
      const project = session.file.getState().project;
      if (!project) return;

      // Find the first canvas that defines this entity and navigate there, in turn with a canvas change in flight
      const allEntities = listAllEntities(project);
      const entity = allEntities.find((e) => e.name === entityName);
      if (entity && entity.definedIn.length > 0) {
        goToCanvas(session, entity.definedIn[0]);
      }

      // Switch to entities panel
      useUiStore.getState().setRightPanelMode('entities');
      useUiStore.getState().openRightPanel();
    },
  };
}

function scopeProvider(session: Session): PaletteProvider {
  return {
    category: 'Scopes',

    search(query: string): PaletteResult[] {
      const project = session.file.getState().project;
      if (!project) return [];

      const q = query.toLowerCase();
      const results: PaletteResult[] = [];

      for (const [canvasId, loaded] of project.canvases) {
        const displayName = canvasId === '__root__'
          ? 'Root'
          : (loaded.data.displayName ?? canvasId);
        if (q === '' || displayName.toLowerCase().includes(q) || canvasId.toLowerCase().includes(q)) {
          results.push({
            id: `scope:${canvasId}`,
            title: displayName,
            subtitle: canvasId === '__root__' ? 'Root scope' : canvasId,
            icon: Layers,
            category: 'Scopes',
          });
        }
      }

      return results;
    },

    onSelect(result: PaletteResult) {
      const canvasId = result.id.replace(/^scope:/, '');
      goToCanvas(session, canvasId);
    },
  };
}

// ---------------------------------------------------------------------------
// All providers of one session, in render order
// ---------------------------------------------------------------------------

interface Providers {
  nodeSearch: PaletteProvider;
  nodeType: PaletteProvider;
  entity: PaletteProvider;
  scope: PaletteProvider;
  /** File, Edit, View and Tool, in that order. */
  actions: PaletteProvider[];
  /** Nodes, Node types, Entities and Scopes, in that order. */
  content: PaletteProvider[];
}

/**
 * Every provider reads and writes `session` when it searches or is chosen, never when it is built,
 * so one set serves a session for as long as the session lives.
 * `baselineHanded` words the diff toggle. `features` decides which File commands exist. An export measures its image in `guest`'s pop-up parent.
 */
function buildProviders(session: Session, guest: Guest, features: WorkbenchFeatures, baselineHanded: boolean): Providers {
  const nodeSearch = nodeSearchProvider(session);
  const nodeType = nodeTypeProvider(session);
  const entity = entityProvider(session);
  const scope = scopeProvider(session);
  return {
    nodeSearch,
    nodeType,
    entity,
    scope,
    actions: [
      createActionProvider('File', fileActions(session, guest, features)),
      createActionProvider('Edit', editActions(session)),
      createActionProvider('View', viewActions(session, baselineHanded)),
      createActionProvider('Tool', toolActions(session)),
    ],
    content: [nodeSearch, nodeType, entity, scope],
  };
}

// ---------------------------------------------------------------------------
// Prefix filtering
// ---------------------------------------------------------------------------

function resolveProviders(
  raw: string,
  all: Providers,
  pinProvider: PaletteProvider,
): { providers: PaletteProvider[]; query: string } {
  if (raw.startsWith(PREFIX_ACTIONS)) {
    return { providers: [...all.actions, pinProvider], query: raw.slice(1).trimStart() };
  }
  if (raw.startsWith(PREFIX_NODES)) {
    return { providers: [all.nodeSearch], query: raw.slice(1).trimStart() };
  }
  if (raw.startsWith(PREFIX_ENTITIES)) {
    return { providers: [all.entity], query: raw.slice(1).trimStart() };
  }
  if (raw.startsWith(PREFIX_ADD)) {
    return { providers: [all.nodeType], query: raw.slice(1).trimStart() };
  }
  return { providers: [...all.actions, pinProvider, ...all.content], query: raw };
}

// ---------------------------------------------------------------------------
// CommandPalette component
// ---------------------------------------------------------------------------

const PALETTE_LABEL = 'Command palette';
/** The classes on cmdk's dialog parts. An embed's palette draws the same parts itself. */
const paletteClassName = {
  root: 'fixed inset-0 z-50 flex items-start justify-center pt-[15vh]',
  overlay: 'fixed inset-0 z-40 bg-black/40',
  content: 'w-full max-w-xl',
};

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  initialInput?: string;
  mode?: 'default' | 'subsystem';
  onSelectSubsystemType?: (type: string) => void;
}

export function CommandPalette({ open, onClose, initialInput = '', mode = 'default', onSelectSubsystemType }: CommandPaletteProps) {
  const session = useSession();
  const guest = useGuest();
  const features = useFeatures();
  const [inputValue, setInputValue] = useState('');
  const diffAvailable = useDiffStore((s) => s.available);
  const diffHanded = useDiffStore((s) => s.handed !== null);
  const writable = useProjectWritable();
  const online = useConnectivityStore((s) => s.online);

  // Remote search state
  const [remoteResults, setRemoteResults] = useState<PaletteResult[]>([]);
  const [remoteSummaries, setRemoteSummaries] = useState<RemoteNodeDefSummary[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  // Seed the input when the palette opens with a prefix (e.g. "@" from Add Node button)
  useEffect(() => {
    if (open) setInputValue(initialInput);
  }, [open, initialInput]);

  const handleOpenChange = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) {
        onClose();
        setInputValue('');
      }
    },
    [onClose],
  );

  const all = useMemo(() => buildProviders(session, guest, features, diffHanded), [session, guest, features, diffHanded]);
  const pinProvider = createActionProvider('Base project', pinActions(session, guest));

  const { providers: resolvedProviders, query } = resolveProviders(inputValue, all, pinProvider);

  // In subsystem mode, only show the node-type provider (user picks a type for the subsystem)
  // Adding a node (a node type, a subsystem) is an edit, so a view-only project has none to offer.
  const providers = !writable && mode === 'subsystem' ? [] : mode === 'subsystem' ? [all.nodeType] : resolvedProviders;

  // Guard: only search community registry in node-type contexts.
  // providers.includes(all.nodeType) is the only reliable guard because
  // resolveProviders() already strips the prefix before returning query —
  // checking query.replace(/^[>@#+]/, '') would always be a no-op.
  const shouldSearchRemote =
    open &&
    writable &&
    online &&
    providers.includes(all.nodeType) &&
    query.trim().length >= 2;

  useEffect(() => {
    if (!shouldSearchRemote) return;

    const controller = new AbortController();

    const timeoutId = setTimeout(() => {
      setRemoteLoading(true);
      setRemoteError(null);

      const installedKeys = new Set(
        session.types.getState().list().map(
          (d) => `${d.metadata.namespace}/${d.metadata.name}`
        )
      );

      searchRegistry(query.trim(), controller.signal)
        .then((summaries) => {
          // Filter out already-installed defs
          const fresh = summaries.filter(
            (s) => !installedKeys.has(`${s.namespace}/${s.name}`)
          );
          setRemoteSummaries(fresh);
          setRemoteResults(
            fresh.map((s) => ({
              id: `community:${s.namespace}/${s.name}`,
              title: s.displayName ?? s.name,
              subtitle: `[${s.isOfficial ? 'official' : 'community'}] ${s.namespace}/${s.name} v${s.latestVer}`,
              icon: Package,
              category: s.isOfficial ? 'Official' : 'Community',
            }))
          );
          setRemoteLoading(false);
        })
        .catch((err) => {
          if (err instanceof Error && err.name === 'AbortError') return;
          setRemoteError('Community registry unavailable');
          setRemoteLoading(false);
        });
    }, 300);

    return () => {
      clearTimeout(timeoutId);   // must clear timer first to prevent stale callbacks
      controller.abort();
      setRemoteLoading(false);   // reset loading state on cleanup
    };
  }, [shouldSearchRemote, query, session]);

  // Collect grouped results — we disable cmdk's built-in filter because we
  // handle filtering ourselves per-provider to support the prefix shortcuts.
  // The git-diff actions are filtered out at this consumption point (rather
  // than removed from the underlying action list) so gating stays reactive
  // to diffStore.available without restructuring the provider definitions.
  const groups: { provider: PaletteProvider; results: PaletteResult[] }[] = providers.map(
    (p) => ({
      provider: p,
      results: p
        .search(query)
        .filter((r) => (diffAvailable || !GIT_DIFF_ACTION_IDS.has(r.id)) && (writable || !isEditResult(r.id))),
    }),
  ).filter((g) => g.results.length > 0);

  // Only show community results when search is active
  const activeRemoteResults = shouldSearchRemote ? remoteResults : [];

  // Add community results as a synthetic group after local results
  const allGroups = [...groups];
  // Offline the community search doesn't run; say so where its results would be.
  if (!online && open && writable && providers.includes(all.nodeType) && query.trim().length >= 2) {
    const offlineRow: PaletteResult = {
      id: 'community:needs-connection',
      title: 'Community registry',
      subtitle: NEEDS_CONNECTION,
      icon: Package,
      category: 'Community',
      disabled: true,
    };
    allGroups.push({
      provider: { category: 'Community', search: () => [offlineRow], onSelect: () => {} },
      results: [offlineRow],
    });
  }
  for (const category of ['Official', 'Community']) {
    const results = activeRemoteResults.filter(result => result.category === category);
    if (results.length > 0) {
      allGroups.push({ provider: { category, search: () => results, onSelect: () => {} }, results });
    }
  }

  const handleSelect = useCallback(
    (provider: PaletteProvider, result: PaletteResult) => {
      if (result.disabled) return;
      // Intercept community results — open install confirmation dialog
      if (result.id.startsWith('community:')) {
        const key = result.id.replace(/^community:/, '');
        const summary = remoteSummaries.find(
          (s) => `${s.namespace}/${s.name}` === key
        );
        if (summary) {
          onClose();
          setInputValue('');
          useUiStore.getState().openInstallNodeDefDialog(summary);
        }
        return;
      }
      // Intercept node type selection in subsystem mode — hand off to Canvas
      if (mode === 'subsystem' && result.id.startsWith('nodetype:')) {
        const typeKey = result.id.replace(/^nodetype:/, '');
        onSelectSubsystemType?.(typeKey);
        onClose();
        setInputValue('');
        return;
      }
      provider.onSelect(result);
      onClose();
      setInputValue('');
    },
    [onClose, mode, onSelectSubsystemType, remoteSummaries],
  );

  const body = (
    <>
      {/* Click-outside backdrop — closes palette when clicking outside the content */}
      <div className="fixed inset-0 z-[-1]" onClick={onClose} />
      <div className="w-full max-w-xl rounded-lg border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden">
        <VisuallyHidden.Root asChild>
          <Dialog.Title>{PALETTE_LABEL}</Dialog.Title>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <Dialog.Description>Search commands, nodes, and entities</Dialog.Description>
        </VisuallyHidden.Root>
        <Command.Input
          value={inputValue}
          onValueChange={setInputValue}
          placeholder={mode === 'subsystem'
            ? "Pick a node type for the subsystem..."
            : "Type a command or search… (> actions, @ nodes, # entities, + add node)"}
          className="w-full border-b border-border bg-popover px-4 py-3 text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
        />

        <Command.List className="max-h-96 overflow-y-auto p-1">
          {allGroups.length === 0 && !remoteLoading && (
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">
              No results found.
            </Command.Empty>
          )}

          {allGroups.map(({ provider, results }) => (
            <Command.Group
              key={provider.category}
              heading={provider.category}
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
            >
              {results.map((result) => (
                <Command.Item
                  key={result.id}
                  value={result.id}
                  disabled={result.disabled}
                  onSelect={() => handleSelect(provider, result)}
                  className="flex h-8 cursor-pointer items-center gap-2.5 rounded px-2 text-sm text-popover-foreground aria-selected:bg-accent aria-selected:text-accent-foreground data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground hover:bg-accent/50 data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-60"
                >
                  {typeof result.icon === 'string' ? (
                    // Node-type icons render exactly as on the canvas node (emoji and letter glyphs included).
                    <span className="flex size-4 shrink-0 items-center justify-center text-xs leading-none text-muted-foreground" aria-hidden>
                      <NodeIcon icon={result.icon} fallback="□" className="size-4" />
                    </span>
                  ) : (
                    (() => {
                      const Icon = result.icon ?? Box;
                      return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
                    })()
                  )}
                  <span className="max-w-[70%] shrink-0 truncate">{result.title}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{result.subtitle}</span>
                  {result.shortcut && (
                    <kbd className="ml-2 shrink-0 font-sans text-xs tracking-wide text-muted-foreground">{result.shortcut}</kbd>
                  )}
                </Command.Item>
              ))}
            </Command.Group>
          ))}
        </Command.List>
        {shouldSearchRemote && remoteLoading && (
          <p className="px-4 py-1 text-xs text-muted-foreground border-t border-border">
            Searching community registry…
          </p>
        )}
        {shouldSearchRemote && remoteError && !remoteLoading && (
          <p className="px-4 py-1 text-xs text-muted-foreground border-t border-border">
            {remoteError} — showing local types only
          </p>
        )}
      </div>
    </>
  );

  if (guest.modal === 'box') {
    // cmdk's dialog gives its Radix Root only `open` and `onOpenChange`, so it is always modal to the page. In a box,
    // the same parts go on a non-modal Root, with a plain dim.
    return (
      <Dialog.Root open={open} onOpenChange={handleOpenChange} modal={false}>
        <Dialog.Portal container={guest.popupContainer}>
          <div className={paletteClassName.overlay} />
          <Dialog.Content aria-label={PALETTE_LABEL} cmdk-dialog="" className={paletteClassName.content}>
            <Command label={PALETTE_LABEL} shouldFilter={false} className={paletteClassName.root}>
              {body}
              <BoxModalHold />
            </Command>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    <Command.Dialog
      open={open}
      onOpenChange={handleOpenChange}
      container={guest.popupContainer}
      shouldFilter={false}
      label={PALETTE_LABEL}
      className={paletteClassName.root}
      overlayClassName={paletteClassName.overlay}
      contentClassName={paletteClassName.content}
    >
      {body}
    </Command.Dialog>
  );
}
