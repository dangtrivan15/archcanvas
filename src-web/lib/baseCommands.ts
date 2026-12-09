import { useBaseStore } from '@/store/baseStore';

/** The base this project extends directly: the last of the chain. Undefined until its filesystem is known. */
export function immediateBase() {
  const { chain, status } = useBaseStore.getState();
  return status === 'ready' ? chain[chain.length - 1] : undefined;
}
