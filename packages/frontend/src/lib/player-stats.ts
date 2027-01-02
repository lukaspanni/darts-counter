import type { GameHistory, VisitHistory } from "./schemas";
import {
  getDartsThrownByPlayerInLeg,
  getLegWinnerName,
  getThreeDartAverageForVisits,
} from "./player-stats-domain";

const DARTS_PER_VISIT = 3;

export interface PlayerStats {
  name: string;
  matchesPlayed: number;
  matchesWon: number;
  matchWinPercentage: number;
  averageScore: number; // Average per dart
  averagePerVisit: number; // 3-dart average
  firstNineAverage: number | null;
  highestVisit: number;
  total180s: number;
  oneEightiesPerMatch: number;
  total100PlusVisits: number;
  checkoutAttempts: number | null;
  checkoutSuccesses: number | null;
  checkoutPercentage: number | null;
  averageDartsToFinish: number;
  missedDoublesPerLeg: number | null;
  legsWon: number;
  legsPlayed: number;
  legWinPercentage: number;
  averageVisitTimeMs: number | null;
}

export interface PlayerAverageHistory {
  name: string;
  date: string;
  average: number;
  matchNumber: number;
}

type PlayerAccumulator = {
  name: string;
  matchesPlayed: number;
  matchesWon: number;
  totalScored: number;
  totalDarts: number;
  firstNineScored: number;
  firstNineDarts: number;
  firstNineIncomplete: boolean;
  highestVisit: number;
  total180s: number;
  total100PlusVisits: number;
  checkoutAttempts: number;
  checkoutSuccesses: number;
  missedDoubles: number;
  checkoutStatsIncomplete: boolean;
  legsWon: number;
  legsPlayed: number;
  dartsToFinishTotal: number;
  finishedLegs: number;
  totalVisitTimeMs: number;
  visitsWithTime: number;
};

function createPlayerAccumulator(name: string): PlayerAccumulator {
  return {
    name,
    matchesPlayed: 0,
    matchesWon: 0,
    totalScored: 0,
    totalDarts: 0,
    firstNineScored: 0,
    firstNineDarts: 0,
    firstNineIncomplete: false,
    highestVisit: 0,
    total180s: 0,
    total100PlusVisits: 0,
    checkoutAttempts: 0,
    checkoutSuccesses: 0,
    missedDoubles: 0,
    checkoutStatsIncomplete: false,
    legsWon: 0,
    legsPlayed: 0,
    dartsToFinishTotal: 0,
    finishedLegs: 0,
    totalVisitTimeMs: 0,
    visitsWithTime: 0,
  };
}

function getOrCreateAccumulator(
  playerMap: Map<string, PlayerAccumulator>,
  name: string,
): PlayerAccumulator {
  const existing = playerMap.get(name);
  if (existing) {
    return existing;
  }
  const created = createPlayerAccumulator(name);
  playerMap.set(name, created);
  return created;
}

function calculatePercentage(
  numerator: number,
  denominator: number,
  precision = 1,
): number {
  if (denominator === 0) {
    return 0;
  }
  return Number(((numerator / denominator) * 100).toFixed(precision));
}

function safeDivideAndRound(
  numerator: number,
  denominator: number,
  precision = 2,
  multiplier = 1,
): number {
  if (denominator <= 0) {
    return 0;
  }
  return Number(((numerator / denominator) * multiplier).toFixed(precision));
}

function resolveAveragePerVisit(
  totalScored: number,
  totalDarts: number,
): number {
  if (totalDarts === 0) {
    return 0;
  }
  return (totalScored / totalDarts) * DARTS_PER_VISIT;
}

function applyMatchResult(
  stats: PlayerAccumulator,
  didWinMatch: boolean,
): void {
  stats.matchesPlayed += 1;
  if (didWinMatch) {
    stats.matchesWon += 1;
  }
}

function applyVisitToStats(
  stats: PlayerAccumulator,
  visit: VisitHistory,
  dartsThrownInLeg: number,
): number {
  let nextDartsThrownInLeg = dartsThrownInLeg;

  const visitDartCount = visit.dartCount ?? visit.darts.length;
  if (visit.entryMode === "aggregate") {
    stats.checkoutStatsIncomplete = true;
    // The aggregate score is exact only when the whole visit falls inside the
    // first nine; a visit crossing dart nine cannot be split without hit data.
    if (nextDartsThrownInLeg + visitDartCount <= 9) {
      stats.firstNineScored += visit.totalScore;
      stats.firstNineDarts += visitDartCount;
    } else if (nextDartsThrownInLeg < 9) {
      stats.firstNineIncomplete = true;
    }
    nextDartsThrownInLeg += visitDartCount;
  } else {
    visit.darts.forEach((dart) => {
      if (nextDartsThrownInLeg < 9) {
        stats.firstNineScored += dart.validatedScore;
        stats.firstNineDarts += 1;
      }
      nextDartsThrownInLeg += 1;

      if (dart.isCheckoutAttempt) {
        stats.checkoutAttempts += 1;
      }
      if (dart.isCheckoutSuccess) {
        stats.checkoutSuccesses += 1;
      }
      if (dart.isMissedDouble) {
        stats.missedDoubles += 1;
      }
    });
  }

  stats.totalScored += visit.totalScore;
  stats.totalDarts += visitDartCount;
  stats.highestVisit = Math.max(stats.highestVisit, visit.totalScore);
  stats.total180s += visit.totalScore === 180 ? 1 : 0;
  stats.total100PlusVisits += visit.totalScore >= 100 ? 1 : 0;
  stats.totalVisitTimeMs += visit.visitDurationMs ?? 0;
  stats.visitsWithTime += visit.visitDurationMs != null ? 1 : 0;

  return nextDartsThrownInLeg;
}

function applyLegPlayed(stats: PlayerAccumulator): void {
  stats.legsPlayed += 1;
}

function applyLegWin(stats: PlayerAccumulator, dartsToFinish: number): void {
  stats.legsWon += 1;
  if (dartsToFinish > 0) {
    stats.dartsToFinishTotal += dartsToFinish;
    stats.finishedLegs += 1;
  }
}

function accumulateLegVisitStats(
  playerMap: Map<string, PlayerAccumulator>,
  visits: VisitHistory[],
) {
  const legDartsByPlayer = new Map<string, number>();

  visits.forEach((visit) => {
    const current = getOrCreateAccumulator(playerMap, visit.playerName);
    const dartsThrownInLeg = legDartsByPlayer.get(visit.playerName) ?? 0;
    const nextDartsThrownInLeg = applyVisitToStats(
      current,
      visit,
      dartsThrownInLeg,
    );
    legDartsByPlayer.set(visit.playerName, nextDartsThrownInLeg);
  });
}

function accumulateLegParticipation(
  playerMap: Map<string, PlayerAccumulator>,
  game: GameHistory,
) {
  game.players.forEach((player) => {
    const current = getOrCreateAccumulator(playerMap, player.name);
    applyLegPlayed(current);
  });
}

function accumulateLegWinner(
  playerMap: Map<string, PlayerAccumulator>,
  game: GameHistory,
  leg: GameHistory["legs"][number],
) {
  const legWinnerName = getLegWinnerName(game, leg);
  if (!legWinnerName) {
    return;
  }

  const dartsToFinish = getDartsThrownByPlayerInLeg(leg, legWinnerName);

  const current = getOrCreateAccumulator(playerMap, legWinnerName);
  applyLegWin(current, dartsToFinish);
}

function buildPlayerStats(player: PlayerAccumulator): PlayerStats {
  const averagePerVisit = resolveAveragePerVisit(
    player.totalScored,
    player.totalDarts,
  );
  const averagePerDart = averagePerVisit / DARTS_PER_VISIT;

  return {
    name: player.name,
    matchesPlayed: player.matchesPlayed,
    matchesWon: player.matchesWon,
    matchWinPercentage: calculatePercentage(
      player.matchesWon,
      player.matchesPlayed,
    ),
    averageScore: Number(averagePerDart.toFixed(2)),
    averagePerVisit: Number(averagePerVisit.toFixed(2)),
    firstNineAverage: player.firstNineIncomplete
      ? null
      : safeDivideAndRound(
          player.firstNineScored,
          player.firstNineDarts,
          2,
          DARTS_PER_VISIT,
        ),
    highestVisit: player.highestVisit,
    total180s: player.total180s,
    oneEightiesPerMatch: safeDivideAndRound(
      player.total180s,
      player.matchesPlayed,
    ),
    total100PlusVisits: player.total100PlusVisits,
    checkoutAttempts: player.checkoutStatsIncomplete
      ? null
      : player.checkoutAttempts,
    checkoutSuccesses: player.checkoutStatsIncomplete
      ? null
      : player.checkoutSuccesses,
    checkoutPercentage: player.checkoutStatsIncomplete
      ? null
      : calculatePercentage(player.checkoutSuccesses, player.checkoutAttempts),
    averageDartsToFinish: safeDivideAndRound(
      player.dartsToFinishTotal,
      player.finishedLegs,
    ),
    missedDoublesPerLeg: player.checkoutStatsIncomplete
      ? null
      : safeDivideAndRound(player.missedDoubles, player.legsPlayed),
    legsWon: player.legsWon,
    legsPlayed: player.legsPlayed,
    legWinPercentage: calculatePercentage(player.legsWon, player.legsPlayed),
    averageVisitTimeMs:
      player.visitsWithTime > 0
        ? Math.round(player.totalVisitTimeMs / player.visitsWithTime)
        : null,
  };
}

function getThreeDartAverageForGame(
  game: GameHistory,
  playerName: string,
): number | null {
  return getThreeDartAverageForVisits(
    game.legs.flatMap((leg) =>
      leg.visits.filter((visit) => visit.playerName === playerName),
    ),
  );
}

/**
 * Calculate all-time statistics for each player from game history
 */
export function calculatePlayerStats(
  gameHistory: GameHistory[],
): PlayerStats[] {
  const playerMap = new Map<string, PlayerAccumulator>();

  gameHistory.forEach((game) => {
    game.players.forEach((player) => {
      const current = getOrCreateAccumulator(playerMap, player.name);
      applyMatchResult(current, game.winner === player.name);
    });

    game.legs.forEach((leg) => {
      accumulateLegVisitStats(playerMap, leg.visits);
      accumulateLegParticipation(playerMap, game);
      accumulateLegWinner(playerMap, game, leg);
    });
  });

  const stats = Array.from(playerMap.values()).map(buildPlayerStats);
  return stats.sort((a, b) => b.matchesPlayed - a.matchesPlayed);
}

/**
 * Calculate average history over time for graphing
 */
export function calculatePlayerAverageHistory(
  gameHistory: GameHistory[],
  playerName?: string,
): PlayerAverageHistory[] {
  const sortedGames = [...gameHistory].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );

  const playerAverages = new Map<string, number[]>();
  const result: PlayerAverageHistory[] = [];

  sortedGames.forEach((game, gameIndex) => {
    game.players.forEach((player) => {
      if (playerName && player.name !== playerName) {
        return;
      }

      const matchAverage = getThreeDartAverageForGame(game, player.name);
      if (matchAverage === null) {
        return;
      }

      const averages = playerAverages.get(player.name) ?? [];
      averages.push(matchAverage);
      playerAverages.set(player.name, averages);

      const sum = averages.reduce((acc, val) => acc + val, 0);
      const runningAverage = sum / averages.length;

      result.push({
        name: player.name,
        date: game.date,
        average: Number(runningAverage.toFixed(2)),
        matchNumber: gameIndex + 1,
      });
    });
  });

  return result;
}
