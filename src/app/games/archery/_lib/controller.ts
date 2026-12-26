import type { ShotInput } from '@beta-gamer/archery';
import type { ClientState } from './machine';

/** What the page needs from a game: online (socket) and practice (local) both provide it. */
export interface Controller {
  getState: () => ClientState;
  subscribe: (listener: () => void) => () => void;
  ready: () => void;
  shoot: (input: ShotInput) => void;
  leaveQueue: () => void;
  findMatch: () => void;
  retryJoin: () => void;
  dismissNotice: () => void;
}
