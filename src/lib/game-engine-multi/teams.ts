/**
 * Teams module — shared group/team logic for multi-player game engines.
 *
 * Engines receive groups: string[][] and use these helpers to resolve
 * win conditions and score aggregation without coupling to game-specific state.
 */

/** Returns the team array that contains playerId, or a solo team [playerId] if ungrouped. */
export function playerTeam(groups: string[][], playerId: string): string[] {
  return groups.find(g => g.includes(playerId)) ?? [playerId];
}

/** Returns true when every member of the player's team is in the finished set. */
export function isTeamFinished(groups: string[][], playerId: string, finishedSet: Set<string>): boolean {
  return playerTeam(groups, playerId).every(id => finishedSet.has(id));
}

/**
 * Resolves winners as full teams from individual scores.
 * Higher score = better (pass negated values for lowest-score-wins).
 */
export function resolveWinnersByScore(
  groups: string[][],
  scoreOf: (playerId: string) => number,
): string[] {
  const teamScores = groups.map(team => ({
    team,
    total: team.reduce((sum, id) => sum + scoreOf(id), 0),
  }));
  teamScores.sort((a, b) => b.total - a.total);
  const top = teamScores[0].total;
  // All teams tied for top score share the win
  return teamScores.filter(t => t.total === top).flatMap(t => t.team);
}

/**
 * Builds a turn order that interleaves teams:
 *   groups [[A1,A2], [B1,B2]] → [A1, B1, A2, B2]
 * Used when you want strict team-alternating turns.
 */
export function interleavedTurnOrder(groups: string[][]): string[] {
  const maxLen = Math.max(...groups.map(g => g.length));
  const order: string[] = [];
  for (let i = 0; i < maxLen; i++) {
    for (const g of groups) {
      if (i < g.length) order.push(g[i]);
    }
  }
  return order;
}
