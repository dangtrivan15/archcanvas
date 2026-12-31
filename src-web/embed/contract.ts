// src-web/embed/contract.ts: plain data; imports only React's types.
import type { CSSProperties } from 'react';

export const CONTRACT_VERSION = 1;
/** relative to the project root: 'archcanvas/main.yaml' */
export interface ProjectFile { path: string; content: string }
/** M3 accepts 'view' */
export type Mode = 'view' | 'edit';
export type Namespace = 'compute' | 'data' | 'messaging' | 'network' | 'client'
  | 'integration' | 'security' | 'observability' | 'ai';
/** Every field optional; any CSS colour. Missing ones come from the built-in palette for `Theme.mode`. */
export interface Palette {
  background?: string; foreground?: string; card?: string; cardForeground?: string;
  popover?: string; popoverForeground?: string; muted?: string; mutedForeground?: string;
  border?: string; input?: string; ring?: string; primary?: string; primaryForeground?: string;
  secondary?: string; secondaryForeground?: string; accent?: string; accentForeground?: string;
  destructive?: string; destructiveForeground?: string;
  /** status hues, not surfaces */
  success?: string; warning?: string; info?: string;
  /** one hue each */
  namespaces?: Partial<Record<Namespace, string>>;
}
export interface Theme { mode: 'light' | 'dark'; palette?: Palette }
export interface Settings {
  leftPanelCollapsed?: boolean; rightPanelCollapsed?: boolean; showStatusBar?: boolean;
  sidebarWidth?: 'narrow' | 'standard' | 'wide'; statusBarDensity?: 'compact' | 'comfortable' | 'expanded';
  toolbarButtonSize?: number; nodeTextScale?: number;
}
/** One step of the walk through the changes: where it is, and why it was made. */
export interface ChangeNote { address: string; why: string }
export interface ArchCanvasProps {
  contractVersion: 1;
  /** ② the host's copy */
  files: readonly ProjectFile[];
  /** ① live */
  mode: Mode;
  /** the diff overlay's "before" */
  baseline?: readonly ProjectFile[];
  /** the walk's order and its why lines; used only with a `baseline` */
  changeNotes?: readonly ChangeNote[];
  /** default: light, built-in palette */
  theme?: Theme;
  /** read once, at mount */
  settings?: Settings;
  /** ④ the one channel */
  onEvent?: (event: ArchCanvasEvent) => void;
  /** the box; ArchCanvas fills it */
  className?: string; style?: CSSProperties;
}
export type Severity = 'error' | 'critical' | 'warning' | 'info';
/** `archcanvas validate --json` */
export interface Finding { id: string; severity: Severity; message: string; file?: string;
  address?: string; suggestion?: string; project?: string }
export type ErrorCode = 'contract-version' | 'one-per-page' | 'mode-unsupported'
  | 'no-project' | 'load-failed' | 'files-refused' | 'bad-colour' | 'crashed';
export type ArchCanvasEvent =
  | { type: 'ready'; contractVersion: 1; version: string }
  | { type: 'error'; code: ErrorCode; message: string; fatal: boolean }
  /** The findings of `archcanvas validate --json`, except that a code or decision path outside `archcanvas/` is not checked for existence: the box never holds those files. */
  | { type: 'issues'; findings: Finding[]; summary: Record<Severity, number> & { total: number } }
  /** 'orders:api'; 'main:web→main:gw' */
  | { type: 'selection'; nodes: string[]; edges: string[] }
  /** 'orders'; ['main', 'orders'] */
  | { type: 'navigate'; canvas: string; path: string[] }
  | { type: 'openExternal'; url: string }
  | { type: 'settings'; settings: Settings };
  // Reserved for the edit half: { type: 'change'; files: { path: string; content: string | null }[]; dirty: boolean }
/** the component's ref */
export interface ArchCanvasHandle {
  setFiles(files: readonly ProjectFile[]): void;
  /** false before `ready`, or when the address doesn't resolve */
  reveal(address: string): boolean;
  fitView(): void;
  // Reserved for the edit half: setMode(mode: Mode): void
}
// Reserved for the edit half, as a prop: onRequest?(req: { type: 'base'; name: string; git: string; rev: string }) => Promise<readonly ProjectFile[]>
