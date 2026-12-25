// src-web/embed/contract.ts: plain data; imports only React's types.
import type { CSSProperties } from 'react';

export const CONTRACT_VERSION = 1;
export interface ProjectFile { path: string; content: string }   // relative to the project root: 'archcanvas/main.yaml'
export type Mode = 'view' | 'edit';                               // M3 accepts 'view'
export type Namespace = 'compute' | 'data' | 'messaging' | 'network' | 'client'
  | 'integration' | 'security' | 'observability' | 'ai';
/** Every field optional; any CSS colour. Missing ones come from the built-in palette for `Theme.mode`. */
export interface Palette {
  background?: string; foreground?: string; card?: string; cardForeground?: string;
  popover?: string; popoverForeground?: string; muted?: string; mutedForeground?: string;
  border?: string; input?: string; ring?: string; primary?: string; primaryForeground?: string;
  secondary?: string; secondaryForeground?: string; accent?: string; accentForeground?: string;
  destructive?: string; destructiveForeground?: string;
  success?: string; warning?: string; info?: string;            // status hues, not surfaces
  namespaces?: Partial<Record<Namespace, string>>;              // one hue each
}
export interface Theme { mode: 'light' | 'dark'; palette?: Palette }
export interface Settings {
  leftPanelCollapsed?: boolean; rightPanelCollapsed?: boolean; showStatusBar?: boolean;
  sidebarWidth?: 'narrow' | 'standard' | 'wide'; statusBarDensity?: 'compact' | 'comfortable' | 'expanded';
  toolbarButtonSize?: number; nodeTextScale?: number;
}
export interface ArchCanvasProps {
  contractVersion: 1;
  files: readonly ProjectFile[];          // ② the host's copy
  mode: Mode;                             // ① live
  baseline?: readonly ProjectFile[];      // the diff overlay's "before"
  theme?: Theme;                          // default: light, built-in palette
  settings?: Settings;                    // read once, at mount
  onEvent?: (event: ArchCanvasEvent) => void;   // ④ the one channel
  className?: string; style?: CSSProperties;   // the box; ArchCanvas fills it
}
export type Severity = 'error' | 'critical' | 'warning' | 'info';
export interface Finding { id: string; severity: Severity; message: string; file?: string;
  address?: string; suggestion?: string; project?: string }      // `archcanvas validate --json`
export type ErrorCode = 'contract-version' | 'one-per-page' | 'mode-unsupported'
  | 'no-project' | 'load-failed' | 'files-refused' | 'bad-colour' | 'crashed';
export type ArchCanvasEvent =
  | { type: 'ready'; contractVersion: 1; version: string }
  | { type: 'error'; code: ErrorCode; message: string; fatal: boolean }
  | { type: 'issues'; findings: Finding[]; summary: Record<Severity, number> & { total: number } }
  | { type: 'selection'; nodes: string[]; edges: string[] }     // 'orders:api'; 'main:web→main:gw'
  | { type: 'navigate'; canvas: string; path: string[] }        // 'orders'; ['main', 'orders']
  | { type: 'openExternal'; url: string }
  | { type: 'settings'; settings: Settings };
  // Reserved for the edit half: { type: 'change'; files: { path: string; content: string | null }[]; dirty: boolean }
export interface ArchCanvasHandle {     // the component's ref
  setFiles(files: readonly ProjectFile[]): void;
  reveal(address: string): boolean;     // false before `ready`, or when the address doesn't resolve
  fitView(): void;
  // Reserved for the edit half: setMode(mode: Mode): void
}
// Reserved for the edit half, as a prop: onRequest?(req: { type: 'base'; name: string; git: string; rev: string }) => Promise<readonly ProjectFile[]>
