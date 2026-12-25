// The demo's test data: the projects a host hands the box, in three versions, and the host's two themes.
import type { Palette, ProjectFile, Theme } from '@archcanvas/react';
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

const ORDERS_YAML = `apiVersion: v1
id: orders
type: compute/service
displayName: Orders
nodes:
  - { id: api, type: compute/service, displayName: Orders API }
  - { id: events, type: messaging/message-queue, displayName: Order Events, args: { engine: Kafka } }
  - { id: fulfilment, type: compute/worker, displayName: Fulfilment Worker, args: { language: Go } }
edges:
  - { from: { node: api }, to: { node: events } }
  - { from: { node: events }, to: { node: fulfilment } }
`;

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

/** V1 with `search` added, `reports` removed and `db` renamed, all on the root; `orders` is unchanged. */
export const V2: readonly ProjectFile[] = [
  {
    path: MAIN,
    content: main(
      [node.web, node.gateway, node.catalog, node.dbRenamed, node.search, node.orders],
      [edge.webGateway, edge.gatewayCatalog, edge.gatewayOrders, edge.catalogDb],
    ),
  },
  { path: ORDERS, content: ORDERS_YAML },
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
