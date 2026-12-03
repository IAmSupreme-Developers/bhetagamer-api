/**
 * ArcheryControllerContext — provides the ArcheryEventBus and game state
 * accessor to any controller component.
 */
import { createContext, useContext } from 'react';
import { ArcheryEventBus } from './ArcheryEventBus';

export interface ArcheryGameState {
  myTurn: boolean;
}

interface ArcheryControllerCtx {
  bus:      ArcheryEventBus;
  getState: () => ArcheryGameState;
}

export const ArcheryControllerContext = createContext<ArcheryControllerCtx | null>(null);

export function useBus(): ArcheryEventBus {
  const ctx = useContext(ArcheryControllerContext);
  if (!ctx) throw new Error('useBus must be used inside ArcheryScene');
  return ctx.bus;
}

export function useArcheryState(): () => ArcheryGameState {
  const ctx = useContext(ArcheryControllerContext);
  if (!ctx) throw new Error('useArcheryState must be used inside ArcheryScene');
  return ctx.getState;
}
