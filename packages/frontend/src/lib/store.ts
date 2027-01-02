"use client";
import { createStore } from "zustand/vanilla";
import { immer } from "zustand/middleware/immer";
import {
  getRequiredLegsToWin,
  type Player,
  type GameSettings,
  type ScoreModifier,
  type LegHistory,
  type VisitDart,
  type PendingGameSnapshot,
  type CurrentVisitAggregate,
} from "./schemas";
import { emitGameEvent, type GameDomainEvent } from "./game-events";
import { createX01Engine } from "./core/x01-match-engine";
import { validateVisitTotal } from "./core/visit-total";
import { createPlayers } from "./core/player-init";
import {
  applyThrowToPlayer,
  buildThrowResult,
  completeLeg,
  rotateActivePlayer,
} from "./store-match-lifecycle";

function recordVisit(
  state: GameStoreState,
  player: Player,
  darts: VisitDart[],
  aggregate: CurrentVisitAggregate | null = null,
): void {
  const dartCount = aggregate?.dartCount ?? darts.length;
  if (dartCount === 0) return;
  const currentLeg = state.historyLegs[state.currentLeg - 1];
  if (!currentLeg) return;
  const hasBust = aggregate?.isBust ?? darts.some((dart) => dart.isBust);
  const totalScore = hasBust
    ? 0
    : (aggregate?.validatedScore ??
      darts.reduce((sum, dart) => sum + dart.validatedScore, 0));
  const visitDurationMs = state.visitStartTime
    ? Date.now() - state.visitStartTime
    : undefined;
  currentLeg.visits.push({
    playerId: player.id,
    playerName: player.name,
    legNumber: state.currentLeg,
    darts: [...darts],
    ...(aggregate
      ? {
          entryMode: "aggregate" as const,
          dartCount: aggregate.dartCount,
          aggregateScore: aggregate.enteredScore,
          isBust: aggregate.isBust,
        }
      : {}),
    totalScore,
    startedScore: player.score + totalScore,
    endedScore: player.score,
    timestamp: new Date().toISOString(),
    visitDurationMs,
  });
}

type GamePhase = "setup" | "preGame" | "playing" | "gameOver";

export type GameStoreState = {
  gamePhase: GamePhase;
  players: Player[];
  matchId: string | null;
  activePlayerId: number;
  gameSettings: GameSettings;
  currentLeg: number;
  currentVisitScores: number[];
  currentVisitDarts: VisitDart[];
  currentVisitAggregate: CurrentVisitAggregate | null;
  historyLegs: LegHistory[];
  legWinner: number | null;
  matchWinner: number | null;
  matchStartTime: number | null;
  visitStartTime: number | null;
  matchPausedAt: number | null;
};

export type GameStoreSelectors = {
  // Derived visit stats
  canUndo(): boolean;
  getDartsInVisit(): number;
  getCurrentVisitScore(): number;
  getIsBust(): boolean;
};

export type DartThrowResult = {
  newScore: number;
  validatedScore: number;
  isLegWin: boolean;
  isMatchWin: boolean;
  matchWinner: number | null;
  isBust: boolean;
  currentVisitTotal: number;
  events: GameDomainEvent[];
};

export type FinishVisitResult = {
  completed: boolean;
  events: GameDomainEvent[];
};

export type StartNextLegResult = {
  started: boolean;
  events: GameDomainEvent[];
};

export type UndoResult = {
  success: boolean;
  lastScore: number;
  newVisitTotal: number;
  wasAggregate?: boolean;
  scope: "dart" | "visit" | null;
};

export type VisitTotalResult =
  | {
      accepted: true;
      isBust: boolean;
      isLegWin: boolean;
      isMatchWin: boolean;
      newScore: number;
    }
  | {
      accepted: false;
      reason:
        | "active-player-not-found"
        | "game-not-active"
        | "visit-already-started"
        | "invalid-total"
        | "invalid-dart-count"
        | "unreachable-total"
        | "invalid-checkout-confirmation";
    };

export type GameStoreActions = {
  // Setup
  setPlayers(this: void, players: Partial<Player>[]): void;
  setGameSettings(this: void, settings: GameSettings): void;

  // Pre-game start
  setActivePlayer(this: void, playerId: number): void;

  // Game phase control
  setGamePhase(this: void, phase: GamePhase): void;
  restorePendingGame(this: void, snapshot: PendingGameSnapshot): void;

  // Game play
  startGame(this: void): void;
  finishVisit(this: void): FinishVisitResult;
  startNextLeg(this: void): StartNextLegResult;
  resetGame(this: void): void;

  // Logic
  handleDartThrow(
    this: void,
    score: number,
    modifier: ScoreModifier,
  ): DartThrowResult;
  handleVisitTotal(
    this: void,
    total: number,
    dartCount: number,
    finishedOnDouble?: boolean,
  ): VisitTotalResult;
  handleUndoThrow(this: void): UndoResult;
};

export type GameStore = GameStoreState & GameStoreActions & GameStoreSelectors;

function getVisitStats(visitDarts: VisitDart[]) {
  const dartsInVisit = visitDarts.length;
  const hasBust = visitDarts.some((dart) => dart.isBust);
  const currentVisitScore = hasBust
    ? 0
    : visitDarts.reduce((sum, dart) => sum + dart.validatedScore, 0);
  const lastThrowBust = visitDarts.at(-1)?.isBust ?? false;

  return {
    dartsInVisit,
    hasBust,
    currentVisitScore,
    lastThrowBust,
  };
}

function getCurrentVisitStats(state: GameStoreState) {
  if (state.currentVisitAggregate) {
    return {
      dartsInVisit: state.currentVisitAggregate.dartCount,
      hasBust: state.currentVisitAggregate.isBust,
      currentVisitScore: state.currentVisitAggregate.validatedScore,
      lastThrowBust: state.currentVisitAggregate.isBust,
    };
  }
  return getVisitStats(state.currentVisitDarts);
}

const initialSettings: GameSettings = {
  startingScore: 501,
  outMode: "single",
  gameMode: "bestOf",
  totalLegs: 3,
  checkoutAssist: false,
};

const initialState: GameStoreState = {
  gamePhase: "setup",
  players: [],
  matchId: null,
  activePlayerId: 1,
  gameSettings: initialSettings,
  currentLeg: 1,
  currentVisitScores: [],
  currentVisitDarts: [],
  currentVisitAggregate: null,
  historyLegs: [],
  legWinner: null,
  matchWinner: null,
  matchStartTime: null,
  visitStartTime: null,
  matchPausedAt: null,
};

type GameUndoSnapshot = GameStoreState & {
  trackedDartsInVisit: number;
};

type GameUndoEntry = {
  snapshot: GameUndoSnapshot;
  playerId: number;
  lastScore: number;
  scope: "dart" | "visit";
  wasAggregate?: boolean;
  aggregate?: CurrentVisitAggregate;
};

const MAX_UNDO_ACTIONS = 100;

function snapshotGameState(
  state: GameStoreState,
  trackedDartsInVisit: number,
): GameUndoSnapshot {
  return {
    gamePhase: state.gamePhase,
    players: state.players.map((player) => ({
      ...player,
      scoreHistory: player.scoreHistory.map((scores) => [...scores]),
    })),
    matchId: state.matchId,
    activePlayerId: state.activePlayerId,
    gameSettings: { ...state.gameSettings },
    currentLeg: state.currentLeg,
    currentVisitScores: [...state.currentVisitScores],
    currentVisitDarts: state.currentVisitDarts.map((dart) => ({ ...dart })),
    currentVisitAggregate: state.currentVisitAggregate
      ? { ...state.currentVisitAggregate }
      : null,
    historyLegs: state.historyLegs.map((leg) => ({
      ...leg,
      visits: leg.visits.map((visit) => ({
        ...visit,
        darts: visit.darts.map((dart) => ({ ...dart })),
      })),
    })),
    legWinner: state.legWinner,
    matchWinner: state.matchWinner,
    matchStartTime: state.matchStartTime,
    visitStartTime: state.visitStartTime,
    matchPausedAt: state.matchPausedAt,
    trackedDartsInVisit,
  };
}

function rebuildPendingVisitUndoEntries(
  state: GameStoreState,
): GameUndoEntry[] | null {
  if (state.currentVisitAggregate) {
    if (
      state.currentVisitDarts.length !== 0 ||
      state.currentVisitScores.length !== 0
    ) {
      return null;
    }

    const player = state.players.find(
      (candidate) => candidate.id === state.activePlayerId,
    );
    if (!player || player.dartsThrown < state.currentVisitAggregate.dartCount) {
      return null;
    }

    const aggregate = state.currentVisitAggregate;
    const startingScore = aggregate.isBust
      ? player.score
      : player.score + aggregate.validatedScore;
    const validation = validateVisitTotal(
      startingScore,
      aggregate.enteredScore,
      aggregate.dartCount,
      state.gameSettings.outMode,
    );
    if (
      !validation.valid ||
      validation.outcome.isBust !== aggregate.isBust ||
      validation.outcome.isLegWin ||
      validation.outcome.validatedScore !== aggregate.validatedScore ||
      player.totalScore < aggregate.validatedScore
    ) {
      return null;
    }

    const reversedState = snapshotGameState(state, 0);
    const reversedPlayer = reversedState.players.find(
      (candidate) => candidate.id === state.activePlayerId,
    );
    if (!reversedPlayer) return null;
    if (!aggregate.isBust) {
      reversedPlayer.score += aggregate.validatedScore;
      reversedPlayer.totalScore -= aggregate.validatedScore;
    }
    reversedPlayer.dartsThrown -= aggregate.dartCount;
    reversedState.currentVisitAggregate = null;
    if (
      reversedPlayer.score < 0 ||
      reversedPlayer.totalScore < 0 ||
      reversedPlayer.dartsThrown < 0
    ) {
      return null;
    }

    return [
      {
        snapshot: snapshotGameState(reversedState, 0),
        playerId: state.activePlayerId,
        lastScore: aggregate.validatedScore,
        scope: "visit",
        wasAggregate: true,
        aggregate: { ...aggregate },
      },
    ];
  }

  const dartsInVisit = state.currentVisitDarts.length;
  if (dartsInVisit === 0) return [];

  if (
    dartsInVisit > 3 ||
    state.currentVisitScores.length !== dartsInVisit ||
    state.currentVisitDarts.some(
      (dart, index) => dart.isBust && index !== dartsInVisit - 1,
    ) ||
    state.currentVisitDarts.some(
      (dart, index) =>
        dart.validatedScore !== state.currentVisitScores[index] ||
        (dart.isBust && dart.validatedScore !== 0),
    )
  ) {
    return null;
  }

  const player = state.players.find(
    (candidate) => candidate.id === state.activePlayerId,
  );
  const legScores = player?.scoreHistory[state.currentLeg - 1];
  if (
    !player ||
    !legScores ||
    legScores.length < dartsInVisit ||
    player.dartsThrown < dartsInVisit ||
    legScores
      .slice(-dartsInVisit)
      .some((score, index) => score !== state.currentVisitScores[index])
  ) {
    return null;
  }

  const reversedState = snapshotGameState(state, dartsInVisit);
  const entries = new Array<GameUndoEntry>(dartsInVisit);
  for (let index = dartsInVisit - 1; index >= 0; index -= 1) {
    const dart = reversedState.currentVisitDarts.at(-1);
    const reversedPlayer = reversedState.players.find(
      (candidate) => candidate.id === state.activePlayerId,
    );
    const reversedLegScores =
      reversedPlayer?.scoreHistory[state.currentLeg - 1];
    if (!dart || !reversedPlayer || !reversedLegScores) return null;

    // A bust cancels the earlier darts in its visit as well. Reversing it
    // restores those recorded darts' score effects before they are undone
    // individually below.
    if (dart.isBust) {
      const canceledVisitScore = reversedState.currentVisitDarts
        .slice(0, -1)
        .reduce((sum, visitDart) => sum + visitDart.validatedScore, 0);
      reversedPlayer.score -= canceledVisitScore;
      reversedPlayer.totalScore += canceledVisitScore;
    } else {
      reversedPlayer.score += dart.validatedScore;
      reversedPlayer.totalScore -= dart.validatedScore;
    }
    reversedPlayer.dartsThrown -= 1;
    reversedLegScores.pop();
    reversedState.currentVisitScores.pop();
    reversedState.currentVisitDarts.pop();

    if (
      reversedPlayer.score < 0 ||
      reversedPlayer.totalScore < 0 ||
      reversedPlayer.dartsThrown < 0
    ) {
      return null;
    }

    reversedState.trackedDartsInVisit = index;
    entries[index] = {
      snapshot: snapshotGameState(reversedState, index),
      playerId: state.activePlayerId,
      lastScore: dart.validatedScore,
      scope: "dart",
    };
  }

  return entries;
}

function normalizePendingBustScore(
  players: Player[],
  snapshot: PendingGameSnapshot,
): Player[] {
  const darts = snapshot.currentVisitDarts;
  if (
    darts.length < 2 ||
    !darts.at(-1)?.isBust ||
    darts.slice(0, -1).some((dart) => dart.isBust) ||
    snapshot.currentVisitScores.length !== darts.length ||
    darts.some(
      (dart, index) =>
        dart.validatedScore !== snapshot.currentVisitScores[index],
    )
  ) {
    return players;
  }

  const player = players.find(
    (candidate) => candidate.id === snapshot.activePlayerId,
  );
  const legScores = player?.scoreHistory[snapshot.currentLeg - 1];
  if (
    !player ||
    !legScores ||
    legScores.length < darts.length ||
    legScores
      .slice(-darts.length)
      .some((score, index) => score !== snapshot.currentVisitScores[index])
  ) {
    return players;
  }

  const canceledVisitScore = darts
    .slice(0, -1)
    .reduce((sum, dart) => sum + dart.validatedScore, 0);
  const previousVisit = snapshot.historyLegs[snapshot.currentLeg - 1]?.visits
    .filter((visit) => visit.playerId === player.id)
    .at(-1);
  const visitStartScore =
    previousVisit?.endedScore ?? snapshot.gameSettings.startingScore;
  const legacyBustScore = visitStartScore - canceledVisitScore;

  // Older pending snapshots kept the pre-bust remainder and scoring total.
  // Correct those values so resumed games match the current bust semantics.
  if (
    canceledVisitScore > 0 &&
    player.score === legacyBustScore &&
    player.totalScore >= canceledVisitScore
  ) {
    player.score += canceledVisitScore;
    player.totalScore -= canceledVisitScore;
  }

  return players;
}

export const createGameStore = (initState: GameStoreState = initialState) => {
  const resolvedState = {
    ...initialState,
    ...initState,
  };
  const undoHistory: GameUndoEntry[] = [];
  let trackedDartsInVisit = 0;

  return createStore<GameStore>()(
    immer((set, get) => ({
      ...resolvedState,

      setPlayers(players) {
        undoHistory.length = 0;
        trackedDartsInVisit = 0;
        set((state) => {
          // Guard: Only support 1-2 players
          if (players.length < 1 || players.length > 2) {
            console.warn(
              `Invalid player count in setPlayers: ${players.length}. Must be 1-2 players.`,
            );
          }
          state.players = createPlayers(
            players,
            state.gameSettings.startingScore,
          );
          state.activePlayerId = 1;
        });
      },

      setGameSettings(settings) {
        undoHistory.length = 0;
        trackedDartsInVisit = 0;
        set({ gameSettings: settings });
      },

      setActivePlayer(id) {
        set({ activePlayerId: id });
      },

      setGamePhase(phase) {
        set({ gamePhase: phase });
      },

      restorePendingGame(snapshot) {
        let restoredPlayers = snapshot.players.map((player) => ({
          ...player,
          scoreHistory: player.scoreHistory.map((scores) => [...scores]),
        }));
        if (restoredPlayers.length < 1 || restoredPlayers.length > 2) {
          console.warn(
            `Invalid player count in restored game: ${restoredPlayers.length}. Clamping to 1-2 players.`,
          );
          restoredPlayers = restoredPlayers.slice(0, 2);
          if (restoredPlayers.length === 0) {
            console.error("Cannot restore game with no players");
            return;
          }
        }

        restoredPlayers = normalizePendingBustScore(restoredPlayers, snapshot);
        undoHistory.length = 0;
        trackedDartsInVisit = 0;

        const now = Date.now();
        const restoredSettings = { ...snapshot.gameSettings };
        const restoredCurrentVisitScores = [...snapshot.currentVisitScores];
        const restoredCurrentVisitDarts = snapshot.currentVisitDarts.map(
          (dart) => ({ ...dart }),
        );
        const restoredCurrentVisitAggregate = snapshot.currentVisitAggregate
          ? { ...snapshot.currentVisitAggregate }
          : null;
        const restoredHistoryLegs = snapshot.historyLegs.map((leg) => ({
          ...leg,
          visits: leg.visits.map((visit) => ({
            ...visit,
            darts: visit.darts.map((dart) => ({ ...dart })),
          })),
        }));
        const restoredState: GameStoreState = {
          ...get(),
          matchId: snapshot.matchId,
          players: restoredPlayers,
          activePlayerId: snapshot.activePlayerId,
          gameSettings: restoredSettings,
          currentLeg: snapshot.currentLeg,
          currentVisitScores: restoredCurrentVisitScores,
          currentVisitDarts: restoredCurrentVisitDarts,
          currentVisitAggregate: restoredCurrentVisitAggregate,
          historyLegs: restoredHistoryLegs,
          legWinner: null,
          matchWinner: null,
          gamePhase: "playing",
          matchStartTime: now,
          visitStartTime: now,
          matchPausedAt: null,
        };
        const restoredUndoEntries =
          rebuildPendingVisitUndoEntries(restoredState);
        if (restoredUndoEntries) {
          undoHistory.push(...restoredUndoEntries);
          trackedDartsInVisit = restoredUndoEntries.length;
        } else if (
          snapshot.currentVisitDarts.length > 0 ||
          snapshot.currentVisitAggregate
        ) {
          console.warn(
            "Cannot restore undo history for an inconsistent pending visit snapshot.",
          );
        }

        set((state) => {
          state.matchId = snapshot.matchId;
          state.players = restoredPlayers;
          state.activePlayerId = snapshot.activePlayerId;
          state.gameSettings = restoredSettings;
          state.currentLeg = snapshot.currentLeg;
          state.legWinner = restoredState.legWinner;
          state.currentVisitScores = restoredCurrentVisitScores;
          state.currentVisitDarts = restoredCurrentVisitDarts;
          state.currentVisitAggregate = restoredCurrentVisitAggregate;
          state.historyLegs = restoredHistoryLegs;
          state.matchWinner = null;
          state.gamePhase = "playing";
          state.matchStartTime = restoredState.matchStartTime;
          state.visitStartTime = restoredState.visitStartTime;
          state.matchPausedAt = restoredState.matchPausedAt;
        });
      },

      startGame() {
        undoHistory.length = 0;
        trackedDartsInVisit = 0;
        const now = Date.now();
        set((state) => {
          state.gamePhase = "playing";
          state.matchId = crypto.randomUUID();
          state.currentLeg = 1;
          state.currentVisitScores = [];
          state.currentVisitDarts = [];
          state.currentVisitAggregate = null;
          state.historyLegs = [
            {
              legNumber: 1,
              winnerPlayerId: null,
              visits: [],
            },
          ];
          state.matchStartTime = now;
          state.visitStartTime = now;
        });
      },

      finishVisit() {
        const state = get();
        const activePlayer = state.players.find(
          (p) => p.id === state.activePlayerId,
        );
        const { dartsInVisit, hasBust, currentVisitScore } =
          getCurrentVisitStats(state);

        if (!activePlayer || dartsInVisit === 0) {
          return { completed: false, events: [] };
        }

        if (trackedDartsInVisit > 0) {
          const visitEntries = undoHistory.splice(
            -trackedDartsInVisit,
            trackedDartsInVisit,
          );
          const firstEntry = visitEntries[0];
          const lastEntry = visitEntries.at(-1);
          if (firstEntry && lastEntry) {
            undoHistory.push({
              ...firstEntry,
              playerId: lastEntry.playerId,
              lastScore: lastEntry.lastScore,
              scope: "visit",
            });
          }
          trackedDartsInVisit = 0;
        }

        const events: GameDomainEvent[] = [
          {
            type: "visitCompleted",
            playerId: activePlayer.id,
            playerName: activePlayer.name,
            legNumber: state.currentLeg,
            visitScore: currentVisitScore,
            dartsInVisit,
            isBust: hasBust,
          },
        ];

        set((state) => {
          const activePlayer = state.players.find(
            (p) => p.id === state.activePlayerId,
          );
          if (activePlayer) {
            recordVisit(
              state,
              activePlayer,
              state.currentVisitDarts,
              state.currentVisitAggregate,
            );
          }

          state.activePlayerId = rotateActivePlayer(
            state.players,
            state.activePlayerId,
          );
          state.currentVisitScores = [];
          state.currentVisitDarts = [];
          state.currentVisitAggregate = null;
          state.visitStartTime = Date.now();
        });

        for (const event of events) {
          emitGameEvent(event);
        }

        return {
          completed: true,
          events,
        };
      },

      startNextLeg() {
        const state = get();
        if (state.legWinner === null) {
          return { started: false, events: [] };
        }

        const nextLegNumber = state.currentLeg + 1;

        set((state) => {
          state.players.forEach((p) => {
            p.score = state.gameSettings.startingScore;
            p.scoreHistory.push([]);
          });
          state.currentLeg += 1;
          state.currentVisitScores = [];
          state.currentVisitDarts = [];
          state.currentVisitAggregate = null;
          state.historyLegs.push({
            legNumber: state.currentLeg,
            winnerPlayerId: null,
            visits: [],
          });
          state.legWinner = null;
          const now = Date.now();
          if (state.matchPausedAt && state.matchStartTime) {
            state.matchStartTime += now - state.matchPausedAt;
          }
          state.matchPausedAt = null;
          state.visitStartTime = now;
        });

        const events: GameDomainEvent[] = [
          { type: "legStarted", legNumber: nextLegNumber },
        ];

        for (const event of events) {
          emitGameEvent(event);
        }

        return {
          started: true,
          events,
        };
      },

      resetGame() {
        undoHistory.length = 0;
        trackedDartsInVisit = 0;
        const state = get();
        const events: GameDomainEvent[] = [
          {
            type: "matchReset",
            legNumber: state.currentLeg,
            playerCount: state.players.length,
          },
        ];

        set(initialState);

        for (const event of events) {
          emitGameEvent(event);
        }
      },

      handleDartThrow(score, modifier) {
        const state = get();
        if (state.currentVisitAggregate) {
          throw new Error("Cannot add individual darts to an aggregate visit");
        }
        if (state.currentVisitDarts.at(-1)?.isBust) {
          throw new Error("Cannot add individual darts after a bust");
        }
        const player = state.players.find((p) => p.id === state.activePlayerId);
        if (!player) throw new Error("Active player not found");

        const undoEntry: GameUndoEntry = {
          snapshot: snapshotGameState(state, trackedDartsInVisit),
          playerId: player.id,
          lastScore: 0,
          scope: "dart",
        };

        const engine = createX01Engine(state.gameSettings);
        const {
          newScore,
          validatedScore,
          isBust,
          isRoundWin: isLegWin,
          isCheckoutAttempt,
          isDoubleAttempt,
          isMissedDouble,
        } = engine.processThrow(player.score, score, modifier);

        const throwResult = buildThrowResult({
          player,
          legNumber: state.currentLeg,
          playerCount: state.players.length,
          gameSettings: state.gameSettings,
          currentVisitScores: state.currentVisitScores,
          score,
          modifier,
          newScore,
          validatedScore,
          isBust,
          isLegWin,
          isCheckoutAttempt,
          isDoubleAttempt,
          isMissedDouble,
        });

        undoEntry.lastScore = throwResult.validatedScore;
        undoHistory.push(undoEntry);
        if (undoHistory.length > MAX_UNDO_ACTIONS) undoHistory.shift();
        trackedDartsInVisit += 1;
        if (throwResult.isLegWin) trackedDartsInVisit = 0;

        set((state) => {
          const p = state.players.find((x) => x.id === state.activePlayerId);
          if (!p) return;

          const legIdx = state.currentLeg - 1;

          const playerUpdate = applyThrowToPlayer(
            p,
            p.scoreHistory[legIdx] ?? [],
            throwResult,
          );

          p.score = playerUpdate.score;
          p.totalScore = playerUpdate.totalScore;
          p.dartsThrown = playerUpdate.dartsThrown;
          p.scoreHistory[legIdx] = playerUpdate.legScores;
          state.currentVisitDarts.push(throwResult.dart);
          state.currentVisitScores.push(throwResult.validatedScore);

          if (throwResult.isLegWin) {
            const currentLeg = state.historyLegs[state.currentLeg - 1];
            recordVisit(state, p, state.currentVisitDarts);
            if (currentLeg) currentLeg.winnerPlayerId = p.id;

            const completedLeg = completeLeg(
              p.id,
              throwResult.isMatchWin,
              Date.now(),
            );

            state.currentVisitScores = [];
            state.currentVisitDarts = [];
            state.currentVisitAggregate = null;
            p.legsWon += 1;
            state.legWinner = completedLeg.legWinner;
            state.matchWinner = completedLeg.matchWinner;
            state.visitStartTime = completedLeg.visitStartTime;
            state.matchPausedAt = completedLeg.matchPausedAt;

            if (completedLeg.nextGamePhase) {
              state.gamePhase = completedLeg.nextGamePhase;
            }
          }
        });

        for (const event of throwResult.events) {
          emitGameEvent(event);
        }

        return {
          newScore: throwResult.newScore,
          validatedScore: throwResult.validatedScore,
          isBust: throwResult.isBust,
          isLegWin: throwResult.isLegWin,
          isMatchWin: throwResult.isMatchWin,
          matchWinner: throwResult.matchWinner,
          currentVisitTotal: throwResult.currentVisitTotal,
          events: throwResult.events,
        };
      },

      handleVisitTotal(total, dartCount, finishedOnDouble = false) {
        const state = get();
        const player = state.players.find((p) => p.id === state.activePlayerId);
        if (!player)
          return { accepted: false, reason: "active-player-not-found" };
        if (
          state.gamePhase !== "playing" ||
          state.legWinner !== null ||
          state.matchWinner !== null
        ) {
          return { accepted: false, reason: "game-not-active" };
        }
        if (
          state.currentVisitAggregate ||
          state.currentVisitDarts.length > 0 ||
          state.currentVisitScores.length > 0
        ) {
          return { accepted: false, reason: "visit-already-started" };
        }

        const validation = validateVisitTotal(
          player.score,
          total,
          dartCount,
          state.gameSettings.outMode,
          finishedOnDouble,
        );
        if (!validation.valid) {
          return { accepted: false, reason: validation.reason };
        }

        const outcome = validation.outcome;
        const isMatchWin =
          outcome.isLegWin &&
          player.legsWon + 1 >= getRequiredLegsToWin(state.gameSettings);
        const aggregate: CurrentVisitAggregate = {
          enteredScore: total,
          dartCount,
          validatedScore: outcome.validatedScore,
          isBust: outcome.isBust,
        };
        const undoEntry: GameUndoEntry = {
          snapshot: snapshotGameState(state, trackedDartsInVisit),
          playerId: player.id,
          lastScore: outcome.validatedScore,
          scope: "visit",
          wasAggregate: true,
          aggregate,
        };
        const events: GameDomainEvent[] = [
          {
            type: "visitTotalEntered",
            playerId: player.id,
            playerName: player.name,
            legNumber: state.currentLeg,
            enteredScore: total,
            validatedScore: outcome.validatedScore,
            dartsInVisit: dartCount,
            newScore: outcome.newScore,
            isBust: outcome.isBust,
            isLegWin: outcome.isLegWin,
          },
        ];

        if (
          !outcome.isLegWin &&
          !outcome.isBust &&
          outcome.validatedScore === 180
        ) {
          events.push({
            type: "visitMaxScored",
            playerId: player.id,
            playerName: player.name,
            legNumber: state.currentLeg,
            score: 180,
          });
        }

        undoHistory.push(undoEntry);
        if (undoHistory.length > MAX_UNDO_ACTIONS) undoHistory.shift();

        set((draft) => {
          const activePlayer = draft.players.find(
            (candidate) => candidate.id === draft.activePlayerId,
          );
          if (!activePlayer) return;

          draft.currentVisitAggregate = aggregate;
          activePlayer.score = outcome.newScore;
          activePlayer.totalScore += outcome.validatedScore;
          activePlayer.dartsThrown += dartCount;

          if (!outcome.isLegWin) return;

          recordVisit(draft, activePlayer, [], aggregate);
          const currentLeg = draft.historyLegs[draft.currentLeg - 1];
          if (currentLeg) currentLeg.winnerPlayerId = activePlayer.id;
          const completedLeg = completeLeg(
            activePlayer.id,
            isMatchWin,
            Date.now(),
          );
          activePlayer.legsWon += 1;
          draft.legWinner = completedLeg.legWinner;
          draft.matchWinner = completedLeg.matchWinner;
          draft.matchPausedAt = completedLeg.matchPausedAt;
          draft.visitStartTime = completedLeg.visitStartTime;
          draft.currentVisitScores = [];
          draft.currentVisitDarts = [];
          draft.currentVisitAggregate = null;
          if (completedLeg.nextGamePhase) {
            draft.gamePhase = completedLeg.nextGamePhase;
          }
        });

        if (outcome.isLegWin) {
          events.push({
            type: "visitCompleted",
            playerId: player.id,
            playerName: player.name,
            legNumber: state.currentLeg,
            visitScore: outcome.validatedScore,
            dartsInVisit: dartCount,
            isBust: false,
          });
          if (!outcome.isBust && outcome.validatedScore === 180) {
            events.push({
              type: "visitMaxScored",
              playerId: player.id,
              playerName: player.name,
              legNumber: state.currentLeg,
              score: 180,
            });
          }
          events.push({
            type: "legWon",
            winnerId: player.id,
            winnerName: player.name,
            legNumber: state.currentLeg,
            isMatchWin,
            playerCount: state.players.length,
          });
          if (isMatchWin) {
            const updatedPlayer = get().players.find(
              (candidate) => candidate.id === player.id,
            );
            const winnerAverage =
              updatedPlayer && updatedPlayer.dartsThrown > 0
                ? Number(
                    (
                      (updatedPlayer.totalScore / updatedPlayer.dartsThrown) *
                      3
                    ).toFixed(2),
                  )
                : 0;
            events.push({
              type: "matchWon",
              winnerId: player.id,
              winnerName: player.name,
              legNumber: state.currentLeg,
              playerCount: state.players.length,
              winnerAverage,
              legsPlayed: state.currentLeg,
              startingScore: state.gameSettings.startingScore,
              outMode: state.gameSettings.outMode,
            });
          }
        }

        for (const event of events) emitGameEvent(event);

        return {
          accepted: true,
          isBust: outcome.isBust,
          isLegWin: outcome.isLegWin,
          isMatchWin,
          newScore: outcome.newScore,
        };
      },

      handleUndoThrow() {
        const entry = undoHistory.pop();
        if (!entry) {
          return {
            success: false,
            lastScore: 0,
            newVisitTotal: 0,
            scope: null,
          };
        }

        trackedDartsInVisit = entry.snapshot.trackedDartsInVisit;

        set((state) => {
          state.gamePhase = entry.snapshot.gamePhase;
          state.players = entry.snapshot.players;
          state.matchId = entry.snapshot.matchId;
          state.activePlayerId = entry.snapshot.activePlayerId;
          state.gameSettings = entry.snapshot.gameSettings;
          state.currentLeg = entry.snapshot.currentLeg;
          state.currentVisitScores = entry.snapshot.currentVisitScores;
          state.currentVisitDarts = entry.snapshot.currentVisitDarts;
          state.currentVisitAggregate = entry.snapshot.currentVisitAggregate;
          state.historyLegs = entry.snapshot.historyLegs;
          state.legWinner = entry.snapshot.legWinner;
          state.matchWinner = entry.snapshot.matchWinner;
          state.matchStartTime = entry.snapshot.matchStartTime;
          state.visitStartTime = entry.snapshot.visitStartTime;
          state.matchPausedAt = entry.snapshot.matchPausedAt;
        });

        const restoredState = get();
        const newVisitTotal =
          getCurrentVisitStats(restoredState).currentVisitScore;
        if (entry.wasAggregate) {
          const aggregate = entry.aggregate;
          emitGameEvent({
            type: "visitTotalUndone",
            playerId: entry.playerId,
            enteredScore: aggregate?.enteredScore ?? entry.lastScore,
            dartsInVisit: aggregate?.dartCount ?? 0,
          });
        } else {
          emitGameEvent({
            type: "dartUndone",
            playerId: entry.playerId,
            lastScore: entry.lastScore,
            newVisitTotal,
          });
        }

        return {
          success: true,
          lastScore: entry.lastScore,
          newVisitTotal,
          scope: entry.scope,
          ...(entry.wasAggregate ? { wasAggregate: true } : {}),
        };
      },

      // Selectors
      canUndo() {
        return undoHistory.length > 0;
      },

      getDartsInVisit() {
        const state = get();
        return getCurrentVisitStats(state).dartsInVisit;
      },

      getCurrentVisitScore() {
        const state = get();
        return getCurrentVisitStats(state).currentVisitScore;
      },

      getIsBust() {
        const state = get();
        return getCurrentVisitStats(state).lastThrowBust;
      },
    })),
  );
};
