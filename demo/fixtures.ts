// The demo's test data: the projects a host hands the box, in three versions, and the host's two themes.
import type { ChangeNote, Palette, ProjectFile, Theme } from '@archcanvas/react';
import { ROSE_PINE_DAWN } from '../test/theme/hostPalettes';

const MAIN = 'archcanvas/main.yaml';
const ORDERS = 'archcanvas/orders.yaml';

/** A root canvas from its node and edge lines, one flow-style entry each. */
const main = (nodes: string[], edges: string[]): string =>
  ['apiVersion: archcanvas/v1', 'project:', '  name: Demo Shop', 'nodes:', ...nodes, 'edges:', ...edges, ''].join('\n');

const node = {
  web: '  - { id: web, type: client/web-app, displayName: Storefront, args: { framework: React } }',
  gateway: '  - { id: gateway, type: network/api-gateway, displayName: API Gateway }',
  // Long enough that the name runs under the corner icons and fades.
  catalog:
    '  - { id: catalog, type: compute/service, displayName: Catalog Service With A Name Long Enough To Fade Under Its Icons }',
  db: '  - { id: db, type: data/database, displayName: Catalog DB, args: { engine: PostgreSQL } }',
  dbRenamed: '  - { id: db, type: data/database, displayName: Catalog Database, args: { engine: PostgreSQL } }',
  reports: '  - { id: reports, type: compute/cron-job, displayName: Nightly Reports }',
  search: '  - { id: search, type: data/search-index, displayName: Product Search, args: { engine: OpenSearch } }',
  orders: '  - { id: orders, ref: orders.yaml }',
};

const edge = {
  webGateway: '  - { from: { node: web }, to: { node: gateway }, protocol: HTTPS }',
  gatewayCatalog: '  - { from: { node: gateway }, to: { node: catalog }, protocol: HTTP }',
  gatewayOrders: '  - { from: { node: gateway }, to: { node: orders }, protocol: HTTP }',
  catalogDb: '  - { from: { node: catalog }, to: { node: db }, protocol: SQL }',
};

const ordersYaml = (eventsName: string) => `apiVersion: v1
id: orders
type: compute/service
displayName: Orders
nodes:
  - { id: api, type: compute/service, displayName: Orders API }
  - { id: events, type: messaging/message-queue, displayName: ${eventsName}, args: { engine: Kafka } }
  - { id: fulfilment, type: compute/worker, displayName: Fulfilment Worker, args: { language: Go } }
edges:
  - { from: { node: api }, to: { node: events } }
  - { from: { node: events }, to: { node: fulfilment } }
`;
const ORDERS_YAML = ordersYaml('Order Events');

/** The root with a subsystem, `orders`, under it. */
export const V1: readonly ProjectFile[] = [
  {
    path: MAIN,
    content: main(
      [node.web, node.gateway, node.catalog, node.db, node.reports, node.orders],
      [edge.webGateway, edge.gatewayCatalog, edge.gatewayOrders, edge.catalogDb],
    ),
  },
  { path: ORDERS, content: ORDERS_YAML },
];

/** V1 with `search` added, `reports` removed and `db` renamed on the root, and `events` renamed inside `orders`. */
export const V2: readonly ProjectFile[] = [
  {
    path: MAIN,
    content: main(
      [node.web, node.gateway, node.catalog, node.dbRenamed, node.search, node.orders],
      [edge.webGateway, edge.gatewayCatalog, edge.gatewayOrders, edge.catalogDb],
    ),
  },
  { path: ORDERS, content: ordersYaml('Order Event Stream') },
];

/** V2 without the `orders` canvas and its ref node: a box showing `orders` climbs to the root. */
export const V3: readonly ProjectFile[] = [
  {
    path: MAIN,
    content: main(
      [node.web, node.gateway, node.catalog, node.dbRenamed, node.search],
      [edge.webGateway, edge.gatewayCatalog, edge.catalogDb],
    ),
  },
];

/**
 * The walk's notes for `v2` against `v1`: `orders:events` first, then `main:search`, each with a why line, and one note
 * that matches no change (the box skips it and warns once).
 */
export const NOTES_WALK: readonly ChangeNote[] = [
  { address: 'orders:events', why: 'The queue is renamed so its name says what it carries.' },
  { address: 'main:search', why: 'Search is new: the catalog reads from it.' },
  { address: 'main:nowhere', why: 'This note names no change.' },
];

// An extending project and its git-pinned base, vendored with it the way the CLI saves a copy. The marker's hashes are
// the git blob ids of the base's `main.yaml` at each revision, so the copy verifies without a download.
const BASE_GIT = 'https://github.com/acme/core';
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const coreYaml = (dbName: string) =>
  `apiVersion: archcanvas/v1\nproject:\n  name: Core\nnodes:\n  - { id: api, type: compute/service, displayName: Core API }\n  - { id: db, type: data/database, displayName: ${dbName} }\n`;
const CORE_A = coreYaml('Core DB');
const CORE_B = coreYaml('Core Database');
const SHA_A = '81e64af2fd8dbbd4ee6b51bff7325bfd9a54adec';
const SHA_B = '155eaef02c114b21e13e421bfcd6b995002b27aa';

/** The extending project's own root, pinned at `rev`; it adds one node of its own to the base's two. */
const extendingMain = (rev: string): string =>
  [
    'apiVersion: archcanvas/v1',
    'project:',
    '  name: Extending Shop',
    'extends: core',
    'projects:',
    `  core: { git: ${BASE_GIT}, rev: ${rev} }`,
    'nodes:',
    '  - { id: cache, add: true, type: data/cache, displayName: Session Cache }',
    '',
  ].join('\n');

/** The root, the base's vendored copy at `rev` and the marker that vouches for it. `main` is the base's text, `sha` the hash the marker holds. */
function extending(rev: string, main: string, sha: string): ProjectFile[] {
  const copy = `archcanvas/vendor/github.com/acme/core/${rev}`;
  const marker = { git: BASE_GIT, rev, path: '', files: { 'archcanvas/main.yaml': sha } };
  return [
    { path: MAIN, content: extendingMain(rev) },
    { path: `${copy}/archcanvas/main.yaml`, content: main },
    { path: `${copy}/archcanvas/complete.json`, content: JSON.stringify(marker, null, 2) + '\n' },
  ];
}

/** An extending project whose base is vendored at revision A. */
export const EXT_A: readonly ProjectFile[] = extending(REV_A, CORE_A, SHA_A);

/** `EXT_A` with the base at revision B, where the base's `db` has another name, and the pin's `rev` to match. */
export const EXT_B: readonly ProjectFile[] = extending(REV_B, CORE_B, SHA_B);

/** `EXT_A` with the vendored copy's `main.yaml` damaged: present, no longer parseable, no longer what the marker holds. */
export const EXT_A_BROKEN: readonly ProjectFile[] = extending(REV_A, 'apiVersion: archcanvas/v1\nnodes: [unclosed\n', SHA_A);

/** Rosé Pine, the dark counterpart of the Dawn palette, mapped the same way. */
const ROSE_PINE: Palette = {
  background: '#191724',
  foreground: '#e0def4',
  card: '#1f1d2e',
  cardForeground: '#e0def4',
  popover: '#1f1d2e',
  popoverForeground: '#e0def4',
  muted: '#26233a',
  mutedForeground: '#908caa',
  border: '#403d52',
  input: '#6e6a86',
  ring: '#c4a7e7',
  primary: '#9ccfd8',
  primaryForeground: '#191724',
  secondary: '#26233a',
  secondaryForeground: '#e0def4',
  accent: '#21202e',
  accentForeground: '#e0def4',
  destructive: '#eb6f92',
  destructiveForeground: '#191724',
  success: '#31748f',
  warning: '#f6c177',
  info: '#c4a7e7',
  namespaces: {
    compute: '#c4a7e7',
    data: '#9ccfd8',
    messaging: '#f6c177',
    network: '#eb6f92',
    client: '#ebbcba',
    integration: '#31748f',
    security: '#e2799a',
    observability: '#b9a3d6',
    ai: '#a093d8',
  },
};

/** The host page's two themes: its theme switch flips between them. */
export const LIGHT: Theme = { mode: 'light', palette: ROSE_PINE_DAWN };
export const DARK: Theme = { mode: 'dark', palette: ROSE_PINE };
