import type { Metadata } from 'next';
import { ArcheryGame } from '../_components/ArcheryGame';
import { Page } from '../_components/GameView';
import { decodeToken } from '../_lib/token';

// The session token is in this page's URL. Keep it out of Referer headers and search indexes.
export const metadata: Metadata = {
  title: 'Archery',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

const PROBLEM_TEXT = {
  malformed: 'This link is not valid.',
  wrong_game: 'This link is for a different game.',
  missing_player: 'This link does not name a player.',
} as const;

/**
 * /games/archery/<token>[?room=<roomId>]
 *
 * <token> is the per-player session token from POST /v1/sessions (or /v1/sessions/join). Its claims decide what the
 * page does: queue for a match, host or join a private room, wait for a hosted match, or (a spectator token) watch
 * the room named by ?room=. The token is only read here for routing; the socket handshake is what verifies it.
 */
export default async function ArcherySessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  const room = typeof query.room === 'string' && query.room.trim() ? query.room.trim() : null;

  const decoded = decodeToken(token);
  if (!decoded.ok) {
    return (
      <Page>
        <h1 className="arc-title">Archery</h1>
        <section className="arc-card arc-center" role="alert">
          <h2>Can’t open this game</h2>
          <p>{PROBLEM_TEXT[decoded.problem]}</p>
        </section>
      </Page>
    );
  }
  return <ArcheryGame token={token.trim()} claims={decoded.claims} spectateRoomId={room} />;
}
