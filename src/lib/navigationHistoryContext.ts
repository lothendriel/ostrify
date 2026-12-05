import { createContext, useContext } from 'react';

export type NavigationHistoryValue = { previousTo?: string; historyLength: number };

export const NavigationHistoryContext = createContext<NavigationHistoryValue>({ historyLength: 1 });

export function usePreviousLocation() {
  return useContext(NavigationHistoryContext);
}
