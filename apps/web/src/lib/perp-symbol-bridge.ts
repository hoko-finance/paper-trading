import { useEffect } from 'react';
import { create } from 'zustand';

interface PerpSymbolBridge {
  symbol: string | null;
  select: ((symbol: string) => void) | null;
}

export const usePerpSymbolBridge = create<PerpSymbolBridge>(() => ({
  symbol: null,
  select: null,
}));

export function usePublishPerpSymbol(
  symbol: string,
  select: (symbol: string) => void,
): void {
  useEffect(() => {
    usePerpSymbolBridge.setState({ symbol, select });
  }, [symbol, select]);
  useEffect(
    () => () => usePerpSymbolBridge.setState({ symbol: null, select: null }),
    [],
  );
}
