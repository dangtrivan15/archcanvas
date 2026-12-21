// The website shell's view-only copies: pick a folder, copy its project into private storage, open it read-only.
export { selectProjectFiles, type PickedFile, type Selection } from './selection';
export {
  browserSnapshotStore,
  createSnapshotStore,
  memorySnapshotRoot,
  opfsSnapshotRoot,
  type CopyMeta,
  type MetaStore,
  type SnapshotRoot,
  type SnapshotStore,
  type SnapshotStoreDeps,
} from './snapshotStore';
export { vendorBases } from './vendorBases';
