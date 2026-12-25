import React, { createContext, useContext } from 'react';
import type { BeatMap } from '../types';

const BeatMapContext = createContext<BeatMap | null>(null);

export const useBeatMap = (): BeatMap | null => useContext(BeatMapContext);

export const BeatMapProvider: React.FC<{
  beatMap: BeatMap | null;
  children: React.ReactNode;
}> = ({ beatMap, children }) => (
  <BeatMapContext.Provider value={beatMap}>
    {children}
  </BeatMapContext.Provider>
);
