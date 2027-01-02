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

export const createGameStore = (initState: GameStoreState = initialState) => {
  const resolvedState = {
    ...initialState,
    ...initState,
  };
  return createStore<GameStore>()(
    immer((set, get) => ({
      ...resolvedState,

      setPlayers(players) {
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
        set({ gameSettings: settings });
      },

      setActivePlayer(id) {
        set({ activePlayerId: id });
      },

      setGamePhase(phase) {
        set({ gamePhase: phase });
      },

      restorePendingGame(snapshot) {
        set((state) => {
          // Guard: Validate player count in restored game
          if (snapshot.players.length < 1 || snapshot.players.length > 2) {
            console.warn(
              `Invalid player count in restored game: ${snapshot.players.length}. Clamping to 1-2 players.`,
            );
            snapshot.players = snapshot.players.slice(0, 2);
            if (snapshot.players.length === 0) {
              // Cannot restore a game with no players
              console.error("Cannot restore game with no players");
              return;
            }
          }
          state.matchId = snapshot.matchId;
          state.players = snapshot.players;
          state.activePlayerId = snapshot.activePlayerId;
          state.gameSettings = snapshot.gameSettings;
          state.currentLeg = snapshot.currentLeg;
          state.currentVisitScores = snapshot.currentVisitScores;
          state.currentVisitDarts = snapshot.currentVisitDarts;
          state.currentVisitAggregate = snapshot.currentVisitAggregate ?? null;
          state.historyLegs = snapshot.historyLegs;
          state.legWinner = null;
          state.matchWinner = null;
          state.gamePhase = "playing";
          state.matchStartTime = Date.now();
          state.visitStartTime = Date.now();
        });
      },

      startGame() {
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
        const state = get();
        const player = state.players.find((p) => p.id === state.activePlayerId);
        const aggregate = state.currentVisitAggregate;
        if (aggregate && player) {
          set((draft) => {
            const activePlayer = draft.players.find(
              (candidate) => candidate.id === draft.activePlayerId,
            );
            if (!activePlayer) return;
            activePlayer.score += aggregate.validatedScore;
            activePlayer.totalScore -= aggregate.validatedScore;
            activePlayer.dartsThrown -= aggregate.dartCount;
            draft.currentVisitAggregate = null;
          });
          emitGameEvent({
            type: "visitTotalUndone",
            playerId: player.id,
            enteredScore: aggregate.enteredScore,
            dartsInVisit: aggregate.dartCount,
          });
          return {
            success: true,
            lastScore: aggregate.validatedScore,
            newVisitTotal: 0,
            wasAggregate: true,
          };
        }
        if (
          !player ||
          state.currentVisitScores.length === 0 ||
          state.legWinner !== null ||
          state.matchWinner !== null
        ) {
          return { success: false, lastScore: 0, newVisitTotal: 0 };
        }

        const lastScore = state.currentVisitScores.at(-1)!;
        const lastDart = state.currentVisitDarts.at(-1);
        const isUndoingBust = lastDart?.isBust === true;
        const currentLegIndex = state.currentLeg - 1;
        const prevTotal = state.currentVisitScores
          .slice(0, -1)
          .reduce((sum, s) => sum + s, 0);

        set((state) => {
          const p = state.players.find((x) => x.id === state.activePlayerId);
          if (!p) return;

          if (isUndoingBust) {
            p.score -= prevTotal;
            p.totalScore += prevTotal;
          } else {
            p.score += lastScore;
            p.totalScore -= lastScore;
          }
          p.dartsThrown -= 1;

          p.scoreHistory[currentLegIndex]?.pop();
          state.currentVisitScores.pop();
          state.currentVisitDarts.pop();
        });

        emitGameEvent({
          type: "dartUndone",
          playerId: player.id,
          lastScore,
          newVisitTotal: prevTotal,
        });

        return { success: true, lastScore, newVisitTotal: prevTotal };
      },

      // Selectors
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
