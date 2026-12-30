type TurnDirection = 'clockwise' | 'counter_clockwise';
type WinCondition = 'first_empty' | 'last_standing' | 'weighted_score';
interface SpecialCardRule {
    action: 'draw' | 'skip' | 'change_suit';
    amount?: number;
    /**
     * Only read for the joker. `true`: the joker is wild, playable on anything, even on a pickup you owe (the engine's
     * original behaviour). `false` or left out: the joker follows its colour. A red joker (hearts and diamonds) can be
     * played on a red card or on any joker; a black joker (spades and clubs) on a black card or on any joker. To let a
     * joker also go on a 7 or a joker that is waiting as a pickup, whatever the colour, list 'JOKER' in that card's
     * `stackableWith`, `counters` or `passers` (what the joker then does to the pickup).
     */
    wild?: boolean;
    stackable?: boolean;
    stackableWith?: string[];
    /** Ranks that nullify a pending pickup. */
    counters?: string[];
    /** Ranks that redirect a pending pickup to the next player without adding to it. */
    passers?: string[];
}
interface ChkobeRules {
    maxPlayers: number;
    minPlayers: number;
    deck: 'standard52+jokers';
    initialHandSize: number;
    drawOnNoMatch: number;
    allowPickupStacking: boolean;
    checkRequired: boolean;
    checkPenalty: number;
    winCondition: WinCondition;
    turnDirection: TurnDirection;
    cardWeights: Record<string, number>;
    specialCards: Record<string, SpecialCardRule>;
    suitRules: {
        JOKER_RED: string[];
        JOKER_BLACK: string[];
    };
    matchRules: {
        canMatchByRank: boolean;
        canMatchBySuit: boolean;
    };
    /** Ranks playable on any card regardless of suit or rank (unless a pickup is pending). */
    wildRanks?: string[];
    /**
     * OPTIONAL, left out by default (it then means 1). Read only with `first_empty` and with every player on their own (no teams). How many
     * places are decided before the game ends: 1 ends it when the first player empties their hand (the original behaviour); 2 or 3 play on until
     * that many players have emptied theirs, and the places are the order they finished in. Reaching every place but the last is the same as the
     * game ending when one player is left, the last place going to that player.
     */
    placesPaid?: number;
}
/** Players needed to start / allowed at a table: 2 groups of 1 to 2 players, as the server's match config says. */
declare const CHKOBE_MIN_PLAYERS = 2;
declare const CHKOBE_MAX_PLAYERS = 4;
declare const CHKOBE_RULES: ChkobeRules;

type Suit = 'hearts' | 'diamonds' | 'spades' | 'clubs';
type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';
interface Card {
    id: string;
    rank: Rank | 'JOKER';
    /** Jokers use 'red' / 'black'. */
    suit: Suit | 'red' | 'black';
    isJoker: boolean;
}
/** A draw penalty someone has to absorb (or pass on / counter, depending on the rules). */
interface PendingPickup {
    total: number;
    targetPlayerIndex: number;
}
/** What everybody at the table can see about a player. Hands are NOT here: they are hidden information. */
interface PublicPlayer {
    id: string;
    handCount: number;
    declaredCheck: boolean;
    /** Final rank (1st, 2nd, ...) once the player has finished. */
    position?: number;
}
/**
 * The public state of a game: the same shape the server broadcasts as `publicState`
 * (minus the owner's own `hand`, which is not part of the table). Plain JSON only.
 */
interface ChkobeTable {
    /** The whole discard pile, oldest first. Only the top card matters to the rules. */
    discardPile: Card[];
    deckCount: number;
    /** Index into `players` of whoever moves next. */
    currentTurn: number;
    /** Set when a J changes the suit; cleared by the next card. */
    activeSuit: Suit | null;
    pendingPickup: PendingPickup | null;
    /** Player ids in finish order. */
    finishedPlayers: string[];
    gameOver: boolean;
    /** Winning player ids. */
    winners: string[];
    players: PublicPlayer[];
}
/** A card the player at the table is playing. The caller has already checked it is in that player's hand. */
interface Play {
    playerId: string;
    card: Card;
    /** The suit a J asks for. */
    declaredSuit?: Suit;
}
type ChkobeEvent = {
    type: 'played';
    playerId: string;
    card: Card;
} | {
    type: 'pickup_started';
    total: number;
    targetPlayerIndex: number;
} | {
    type: 'pickup_stacked';
    total: number;
    targetPlayerIndex: number;
} | {
    type: 'pickup_passed';
    targetPlayerIndex: number;
} | {
    type: 'pickup_countered';
} | {
    type: 'suit_changed';
    suit: Suit | null;
} | {
    type: 'finished';
    playerId: string;
    position: number;
} | {
    type: 'game_over';
    winners: string[];
} | {
    type: 'drew';
    playerId: string;
    count: number;
    absorbedPickup: boolean;
} | {
    type: 'check_declared';
    playerId: string;
};
type PlayRejectReason = 'game_over' | 'player_not_found' | 'not_your_turn' | 'no_cards' | 'invalid_card'
/** The weighted_score win condition needs every player's hand, which only the server has. */
 | 'hands_required';
type PlayResult = {
    ok: true;
    table: ChkobeTable;
    events: ChkobeEvent[];
} | {
    ok: false;
    reason: PlayRejectReason;
};
type DrawRejectReason = 'game_over' | 'player_not_found' | 'not_your_turn' | 'bad_count';
type DrawResult = {
    ok: true;
    table: ChkobeTable;
    events: ChkobeEvent[];
} | {
    ok: false;
    reason: DrawRejectReason;
};
/** What a draw would do right now, so the server knows how many cards to take from the deck. */
type DrawPlan = {
    ok: true;
    kind: 'pickup' | 'voluntary';
    count: number;
} | {
    ok: false;
    reason: 'game_over' | 'player_not_found' | 'not_your_turn';
};
type CheckResult = {
    ok: true;
    table: ChkobeTable;
    events: ChkobeEvent[];
} | {
    ok: false;
    reason: 'player_not_found' | 'needs_one_card';
};
/** Extra facts that only the server knows. */
interface PlayOptions {
    /** Team membership (each inner array is one team). Defaults to every player being their own team. */
    groups?: string[][];
    /**
     * Every player's hand AFTER this card has left the playing hand. Only the weighted_score win
     * condition reads it; without it that condition cannot be settled and the play is refused
     * with 'hands_required'.
     */
    hands?: Record<string, readonly Card[]>;
}
interface DrawOptions {
    /** True when the server had to reshuffle the discard pile into the deck to finish this draw. */
    reshuffled?: boolean;
    /** The deck size after the draw. Defaults to the old size minus the cards drawn. */
    deckCount?: number;
}

/** A copy of the table with only the public fields (a server `publicState` may carry a `hand` on players: dropped). */
declare function cloneTable(table: ChkobeTable): ChkobeTable;
declare function topCard(table: ChkobeTable): Card | undefined;
/** Whether `card` may be played right now by `playerId` (false if it is not their turn or the game is over). */
declare function canPlay(table: ChkobeTable, card: Card, playerId: string, rules?: ChkobeRules): boolean;
/** The cards in `hand` that `playerId` may play right now (what a UI highlights). */
declare function legalPlays(table: ChkobeTable, hand: readonly Card[], playerId: string, rules?: ChkobeRules): Card[];
/** True when playing a card would leave the player with one card, so "check" has to be called (when the rules require it). */
declare function mustDeclareCheck(table: ChkobeTable, playerId: string, rules?: ChkobeRules): boolean;
/**
 * Play a card. Never mutates `table`. The caller has checked that the card is in the player's hand
 * (the table does not know hands); everything else comes from the public state.
 */
declare function applyPlay(table: ChkobeTable, play: Play, rules?: ChkobeRules, options?: PlayOptions): PlayResult;
/** What a draw by `playerId` would be right now, and how many cards the server has to take from the deck. */
declare function drawPlan(table: ChkobeTable, playerId: string, rules?: ChkobeRules): DrawPlan;
/**
 * The table after `playerId` drew `drawn` cards (the server decides which cards; the table only counts them).
 * Absorbing a pending pickup clears it. A draw always ends the turn. Drawing clears the player's "check" flag.
 */
declare function applyDraw(table: ChkobeTable, playerId: string, drawn: number, rules?: ChkobeRules, options?: DrawOptions): DrawResult;
/** The "check" penalty: the player draws `drawn` cards (the rules say how many) without the turn changing. */
declare function applyPenalty(table: ChkobeTable, playerId: string, drawn: number, options?: DrawOptions): DrawResult;
/** "Check!": only allowed with exactly one card left. */
declare function declareCheck(table: ChkobeTable, playerId: string): CheckResult;
/**
 * A player leaves the game (AFK forfeit). They drop out of the seat order and out of their team. If it was their
 * turn, play passes to the next seat and any pickup they owed lapses. Returns the new table and the new groups.
 */
declare function removePlayer(table: ChkobeTable, groups: string[][], playerId: string, rules?: ChkobeRules): {
    table: ChkobeTable;
    groups: string[][];
};

/**
 * One thing that happened at the table, in the order it happened, using only what everybody there could see: a card played,
 * how many cards a player drew and how big the deck was afterwards, a "check" call, a player leaving. No hand and no deck is
 * ever in it, so a record can be shown to anyone once the match is over (and the cards a player drew stay their secret).
 */
type ChkobeAction = {
    type: 'play';
    playerId: string;
    card: Card;
    declaredSuit?: Suit;
} | {
    type: 'draw';
    playerId: string;
    count: number;
    reshuffled: boolean;
    deckCount: number;
} | {
    type: 'penalty';
    playerId: string;
    count: number;
    reshuffled: boolean;
    deckCount: number;
} | {
    type: 'check';
    playerId: string;
} | {
    type: 'remove';
    playerId: string;
};
/** How the match started: the public table right after the deal, the teams, and the rules (the shipped ones when left out). */
interface ChkobeMatchSetup {
    table: ChkobeTable;
    groups?: string[][];
    rules?: ChkobeRules;
}
/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `setup` is the match as it started, `moves` everything that happened at the table in order, `snapshot` the public table
 * (and teams) at the end. Replaying `moves` from `setup` gives `snapshot` back; `buildMatchRecord` guarantees it.
 */
interface ChkobeMatchRecord {
    setup: {
        table: ChkobeTable;
        groups: string[][];
        rules: ChkobeRules;
    };
    moves: ChkobeAction[];
    snapshot: {
        table: ChkobeTable;
        groups: string[][];
    };
    rulesVersion: string;
}
type ChkobeRecordRejection = PlayRejectReason | DrawRejectReason | 'needs_one_card' | 'bad_action';
type MatchRecordResult = {
    ok: true;
    record: ChkobeMatchRecord;
} | {
    ok: false;
    reason: ChkobeRecordRejection; /** Index in `moves` of the first action that is not legal. */
    at: number;
};
/**
 * The record of a played match, built by replaying its actions from the start with the table rules. An action that is not legal
 * at its point (out of turn, a card that does not fit, anything after the game is over, a "check" with more than one card, a
 * player who is not at the table, anything that is not a play, draw, penalty, check or removal) gives `{ ok: false, reason, at }`
 * instead of a record, `at` being the index of the first such action.
 *
 * The one rule set a record cannot be built for is `weighted_score`: its winner depends on every hand, which a record never has,
 * so a play that could end such a game answers `hands_required`.
 */
declare function buildMatchRecord(setup: ChkobeMatchSetup, moves: ReadonlyArray<ChkobeAction>): MatchRecordResult;

/**
 * The cards a match kept secret while it was played: what each player was dealt and every card they took from the deck. The public record
 * (buildMatchRecord) has only counts, on purpose, so it can be shown to anyone. A reveal is the other half. It is made by the server when a
 * match ends and is meant for the tenant only, never for the table while the match is on, because it is exactly the hidden information.
 *
 * With a player's own reveal and the public record, that player's hand at every moment of the match can be rebuilt (handsOf), which is what a
 * game review needs to say what they could have played. Nothing else is needed: a player only ever knew their own cards, so a fair review
 * treats everyone else's as unknown. A tenant that wants to protect the other players' cards sends `revealFor(reveal, [playerId])`.
 */
interface ChkobeReveal {
    /** Each player's cards right after the deal, by player id (as many cards as the setup's `handCount`). */
    dealt: Record<string, Card[]>;
    /**
     * Cards taken from the deck, in the order it happened. `at` is the index in the record's `moves` of the `draw` or `penalty` action that took
     * them; `cards` has exactly that action's `count` cards, in the order they were drawn.
     */
    drawn: Array<{
        at: number;
        playerId: string;
        cards: Card[];
    }>;
}
type RevealRejection = 'bad_reveal' | 'unknown_player' | 'wrong_hand_size' | 'bad_card' | 'duplicate_card' | 'card_on_table' | 'bad_draw' | 'missing_draw' | 'card_not_in_hand' | 'hand_count_mismatch';
type RevealCheck = {
    ok: true;
} | {
    ok: false;
    reason: RevealRejection; /** Index in `moves` of the action where it broke (-1 when it is about the deal). */
    at: number;
    playerId?: string;
};
/** What a reveal is checked against: the record's start, its actions and (when known) the table at its end. */
interface RevealRecord {
    setup: {
        table: ChkobeTable;
    };
    moves: ReadonlyArray<ChkobeAction>;
    snapshot?: {
        table: ChkobeTable;
    };
}
/** True for one of the 54 cards of the deck, written exactly as the server writes it. */
declare function isDeckCard(value: unknown): value is Card;
/** A copy of the reveal with only these players' cards: what a tenant sends along when a player asks for a review of their own match. */
declare function revealFor(reveal: ChkobeReveal, playerIds: ReadonlyArray<string>): ChkobeReveal;
type HandsResult = {
    ok: true; /** `hands[i]` is the player's hand just before action `i`; the last entry is the hand at the end. */
    hands: Card[][];
} | {
    ok: false;
    reason: RevealRejection;
    at: number;
    playerId: string;
};
/**
 * One player's hand before each action of the record, rebuilt from their reveal: the cards they were dealt, plus the cards of each of their
 * draws and penalties, minus each card they played. Refuses a reveal that does not fit the record (a card played that was not in the hand, a draw with
 * the wrong number of cards, a missing draw, a card twice in one hand): the cards of a reveal must be the ones the record says were played.
 * A player who was removed has an unchanged hand from then on (the record allows no action of theirs after it).
 */
declare function handsOf(record: RevealRecord, reveal: ChkobeReveal, playerId: string): HandsResult;
/**
 * Checks a reveal against the public record it belongs to: for every player in the reveal, the cards fit the record (see handsOf), no card sits in two revealed hands
 * at the same moment, and the hand at the end has the size the final table says. The cards of players who are not in the reveal are not checked (they are unknown).
 */
declare function verifyReveal(record: RevealRecord, reveal: ChkobeReveal): RevealCheck;

/** Shape check for a table that came from the network (the server's `publicState`). Does not check the rules. */
declare function isChkobeTable(value: unknown): value is ChkobeTable;
/**
 * A thin, chess.js-style wrapper around the pure functions for one table. It only holds the public table:
 * never store it in game state or send it over a socket (use state() for that).
 */
declare class Chkobe {
    private current;
    private teams;
    private readonly rules;
    constructor(table: ChkobeTable, opts?: {
        rules?: ChkobeRules;
        groups?: string[][];
    });
    /** A plain-JSON copy of the public table. */
    state(): ChkobeTable;
    isGameOver(): boolean;
    /** The id of whoever moves next. */
    turnPlayerId(): string | undefined;
    canPlay(card: Card, playerId: string): boolean;
    legalPlays(hand: readonly Card[], playerId: string): Card[];
    /** Play a card; updates the table on success. */
    play(play: Play, hands?: PlayOptions['hands']): PlayResult;
    drawPlan(playerId: string): DrawPlan;
    /** Record that the player drew `drawn` cards (which cards is the server's secret); updates the table on success. */
    draw(playerId: string, drawn: number, options?: DrawOptions): DrawResult;
    /** Record the "check" penalty draw; updates the table on success. */
    penalty(playerId: string, drawn: number, options?: DrawOptions): DrawResult;
    declareCheck(playerId: string): CheckResult;
    /** A player leaves (AFK forfeit); updates the table and the teams. */
    removePlayer(playerId: string): void;
}

/**
 * Team helpers, copied from the server's game-engine-multi/teams.ts (the three the win conditions use).
 * A package cannot import server code, so the pure logic lives here too.
 */
/** Returns the team array that contains playerId, or a solo team [playerId] if ungrouped. */
declare function playerTeam(groups: string[][], playerId: string): string[];
/** Returns true when every member of the player's team is in the finished set. */
declare function isTeamFinished(groups: string[][], playerId: string, finishedSet: Set<string>): boolean;
/**
 * Resolves winners as full teams from individual scores.
 * Higher score = better (pass negated values for lowest-score-wins).
 */
declare function resolveWinnersByScore(groups: string[][], scoreOf: (playerId: string) => number): string[];

declare const RULES_VERSION = "0.2.1";

export { CHKOBE_MAX_PLAYERS, CHKOBE_MIN_PLAYERS, CHKOBE_RULES, type Card, type CheckResult, Chkobe, type ChkobeAction, type ChkobeEvent, type ChkobeMatchRecord, type ChkobeMatchSetup, type ChkobeRecordRejection, type ChkobeReveal, type ChkobeRules, type ChkobeTable, type DrawOptions, type DrawPlan, type DrawRejectReason, type DrawResult, type HandsResult, type MatchRecordResult, type PendingPickup, type Play, type PlayOptions, type PlayRejectReason, type PlayResult, type PublicPlayer, RULES_VERSION, type Rank, type RevealCheck, type RevealRecord, type RevealRejection, type SpecialCardRule, type Suit, type TurnDirection, type WinCondition, applyDraw, applyPenalty, applyPlay, buildMatchRecord, canPlay, cloneTable, declareCheck, drawPlan, handsOf, isChkobeTable, isDeckCard, isTeamFinished, legalPlays, mustDeclareCheck, playerTeam, removePlayer, resolveWinnersByScore, revealFor, topCard, verifyReveal };
