import type { NodeDef } from '../../../../types/nodeDefSchema';
import { environmentZoneDef } from './environment';
import { regionZoneDef } from './region';
import { networkZoneDef } from './network';
import { clusterZoneDef } from './cluster';
import { namespaceZoneDef } from './namespace';
import { hostZoneDef } from './host';
import { cloudAccountZoneDef } from './cloudAccount';
import { vendorZoneDef } from './vendor';

export const zoneDefs: NodeDef[] = [
  environmentZoneDef,
  regionZoneDef,
  networkZoneDef,
  clusterZoneDef,
  namespaceZoneDef,
  hostZoneDef,
  cloudAccountZoneDef,
  vendorZoneDef,
];
