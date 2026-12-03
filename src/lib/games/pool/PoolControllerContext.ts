/**
 * PoolControllerContext — provides the PoolEventBus and game state accessor to any controller component.
 * Controllers call useBus() to get the bus and fire events onto it.
 * Controllers call usePoolState() to read current game state.
 */
import { createContext, useContext } from 'react';
import { PoolEventBus } from './PoolEventBus';

export interface PoolGameState {
  ballInHand: boolean;
  myTurn:     boolean;
}

interface PoolControllerCtx {
  bus:      PoolEventBus;
  getState: () => PoolGameState;
}

export const PoolControllerContext = createContext<PoolControllerCtx | null>(null);

export function useBus(): PoolEventBus {
  const ctx = useContext(PoolControllerContext);
  if (!ctx) throw new Error('useBus must be used inside PoolSDKRoom');
  return ctx.bus;
}

export function usePoolState(): () => PoolGameState {
  const ctx = useContext(PoolControllerContext);
  if (!ctx) throw new Error('usePoolState must be used inside PoolSDKRoom');
  return ctx.getState;
}
