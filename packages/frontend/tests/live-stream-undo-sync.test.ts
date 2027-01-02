import { describe, expect, test } from "vitest";
import { liveStreamGameMetadataSchema } from "@darts-counter/shared";
import { createLiveStreamGameMetadata } from "../src/lib/live-stream-snapshot";
import { subscribeToGameEvents } from "../src/lib/game-events";
import { createGameStore } from "../src/lib/store";
import type { PendingGameSnapshot } from "../src/lib/schemas";
import { startGame } from "./test-helpers";

const gameId = "12345678-1234-4123-8123-123456789abc";

function metadataFromStore(store: ReturnType<typeof startGame>) {
  const state = store.getState();
  return createLiveStreamGameMetadata(gameId, {
    settings: state.gameSettings,
    players: state.players,
    currentLeg: state.currentLeg,
    currentVisitDarts: state.currentVisitDarts,
    activePlayerId: state.activePlayerId,
    gamePhase: state.gamePhase,
    legWinner: state.legWinner,
    matchWinner: state.matchWinner,
  });
}

describe("live sync after score correction", () => {
  test("publishes the restored player, visit, and score after undoing a confirmed visit", () => {
    const store = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });
    const events: unknown[] = [];
    const unsubscribe = subscribeToGameEvents((event) => events.push(event));

    store.getState().handleDartThrow(60, "triple");
    store.getState().finishVisit();
    expect(metadataFromStore(store).activePlayerId).toBe(2);

    store.getState().handleUndoThrow();
    unsubscribe();

    const correctedMetadata = metadataFromStore(store);
    expect(liveStreamGameMetadataSchema.parse(correctedMetadata)).toEqual(
      correctedMetadata,
    );
    expect(correctedMetadata).toMatchObject({
      currentVisitHits: [],
      activePlayerId: 1,
      gamePhase: "playing",
      legWinner: null,
      matchWinner: null,
      players: [
        {
          id: 1,
          score: 501,
          dartsThrown: 0,
          totalScore: 0,
        },
        {
          id: 2,
          score: 501,
          dartsThrown: 0,
          totalScore: 0,
        },
      ],
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "dartUndone",
        playerId: 1,
      }),
    );
  });

  test("publishes restored current-visit hits and stats after resumed undo", () => {
    const source = startGame({ settings: { startingScore: 501 } });
    source.getState().handleDartThrow(60, "triple");
    const state = source.getState();
    const pendingSnapshot: PendingGameSnapshot = structuredClone({
      matchId: state.matchId!,
      date: new Date().toISOString(),
      players: state.players,
      activePlayerId: state.activePlayerId,
      gameSettings: state.gameSettings,
      currentLeg: state.currentLeg,
      currentVisitScores: state.currentVisitScores,
      currentVisitDarts: state.currentVisitDarts,
      historyLegs: state.historyLegs,
    });
    const resumed = createGameStore();
    resumed.getState().restorePendingGame(pendingSnapshot);

    expect(metadataFromStore(resumed)).toMatchObject({
      currentVisitHits: [{ segment: 20, modifier: "triple" }],
      players: [{ id: 1, score: 441, dartsThrown: 1, totalScore: 60 }],
    });

    resumed.getState().handleUndoThrow();
    const correctedMetadata = metadataFromStore(resumed);
    expect(liveStreamGameMetadataSchema.parse(correctedMetadata)).toEqual(
      correctedMetadata,
    );
    expect(correctedMetadata).toMatchObject({
      currentVisitHits: [],
      players: [{ id: 1, score: 501, dartsThrown: 0, totalScore: 0 }],
    });
  });

  test("publishes playing state after undoing a match-winning checkout", () => {
    const store = startGame({
      settings: {
        startingScore: 2,
        gameMode: "firstTo",
        targetLegs: 1,
      },
    });
    store.getState().handleDartThrow(2, "double");
    expect(metadataFromStore(store).gamePhase).toBe("gameOver");

    store.getState().handleUndoThrow();

    const correctedMetadata = metadataFromStore(store);
    expect(correctedMetadata).toMatchObject({
      currentVisitHits: [],
      activePlayerId: 1,
      gamePhase: "playing",
      legWinner: null,
      matchWinner: null,
      players: [{ id: 1, score: 2, legsWon: 0, dartsThrown: 0, totalScore: 0 }],
    });
  });
});
