import { useEffect, useState } from 'react';
import { isPublicDemo } from '../api/publicDemo';

export function useAvailableOverlayAssets(paths: string[]): Readonly<Record<string, boolean>> {
  const [available, setAvailable] = useState<Record<string, boolean>>({});
  const signature = [...new Set(paths)].sort().join('|');
  useEffect(() => {
    if (!signature) return;
    const controller = new AbortController();
    for (const path of signature.split('|')) {
      if (isPublicDemo) {
        setAvailable(current => current[path] === false ? current : { ...current, [path]: false });
        continue;
      }
      fetch(`/api/overlay-assets/${encodeURIComponent(path.split('/').at(-1) ?? '')}`,
        { signal: controller.signal, cache: 'no-store' })
        .then(async response => response.ok && (await response.json()).available === true)
        .catch(() => false)
        .then(exists => {
          if (!controller.signal.aborted) {
            setAvailable(current => current[path] === exists ? current : { ...current, [path]: exists });
          }
        });
    }
    return () => controller.abort();
  }, [signature]);
  return available;
}
