import type { CandidateItem, CandidatePlatform } from '../types/studio';
import { createExternalStore } from './externalStore';

const EMPTY_CACHE = {
  candidates: {} as Record<number, CandidateItem[]>,
  platforms: {} as Record<number, CandidatePlatform>,
  queries: {} as Record<number, string>,
  loading: {} as Record<number, boolean>,
};

type CandidateCache = typeof EMPTY_CACHE;

export function createCandidateStore() {
  const store = createExternalStore(EMPTY_CACHE);
  return {
    subscribe: store.subscribe,
    getSnapshot: store.getSnapshot,
    clear: () => store.set(EMPTY_CACHE),
    setEntry<K extends keyof CandidateCache>(key: K, idx: number, value: CandidateCache[K][number]) {
      const cache = store.getSnapshot();
      if (Object.is(cache[key][idx], value)) return;
      store.set({ ...cache, [key]: { ...cache[key], [idx]: value } });
    },
    remap(transform: <T>(record: Record<number, T>) => Record<number, T>) {
      const { candidates, platforms, queries, loading } = store.getSnapshot();
      store.set({
        candidates: transform(candidates),
        platforms: transform(platforms),
        queries: transform(queries),
        loading: transform(loading),
      });
    },
  };
}
