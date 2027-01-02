import { describe, expect, test } from "vitest";
import type { PendingGame } from "../src/lib/schemas";
import { createGameStore } from "../src/lib/store";
import { pendingGameSchema } from "../src/lib/schemas";
import { startGame } from "./test-helpers";

describe("pending-game persistence and undo", () => {
  test("restores partial bust undo checkpoints from serialized game state", () => {
    const source = startGame({ settings: { startingScore: 50 } });
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(40, "single"); // 30 remaining, bust

    const state = source.getState();
    const pendingGame: PendingGame = {
      status: "pending",
      revision: 0,
      epoch: null,
      snapshot: {
        matchId: state.matchId!,
        date: new Date().toISOString(),
        players: state.players,
        activePlayerId: state.activePlayerId,
        gameSettings: state.gameSettings,
        currentLeg: state.currentLeg,
        currentVisitScores: state.currentVisitScores,
        currentVisitDarts: state.currentVisitDarts,
        historyLegs: state.historyLegs,
      },
    };
    const parsed = pendingGameSchema.parse(
      JSON.parse(JSON.stringify(pendingGame)),
    );
    const resumed = createGameStore();
    resumed.getState().restorePendingGame(parsed.snapshot);

    expect(resumed.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 2,
      scoreHistory: [[20, 0]],
    });

    resumed.getState().handleUndoThrow();
    expect(resumed.getState().players[0]).toMatchObject({
      score: 30,
      totalScore: 20,
      dartsThrown: 1,
      scoreHistory: [[20]],
    });
    expect(resumed.getState().currentVisitDarts).toHaveLength(1);

    resumed.getState().handleUndoThrow();
    expect(resumed.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 0,
      scoreHistory: [[]],
    });
    expect(resumed.getState().currentVisitDarts).toEqual([]);
  });

  test("migrates and undoes a partial bust saved with the prior scoring behavior", () => {
    const source = startGame({ settings: { startingScore: 50 } });
    source.getState().handleDartThrow(5, "single");
    source.getState().finishVisit();
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(40, "single");
    const state = source.getState();
    const snapshot: PendingGame = {
      status: "pending",
      revision: 0,
      epoch: null,
      snapshot: {
        matchId: state.matchId!,
        date: new Date().toISOString(),
        players: state.players,
        activePlayerId: state.activePlayerId,
        gameSettings: state.gameSettings,
        currentLeg: state.currentLeg,
        currentVisitScores: state.currentVisitScores,
        currentVisitDarts: state.currentVisitDarts,
        historyLegs: state.historyLegs,
      },
    };

    const legacySnapshot = structuredClone(snapshot.snapshot);
    legacySnapshot.players[0]!.score = 25;
    legacySnapshot.players[0]!.totalScore = 25;
    const resumed = createGameStore();
    resumed.getState().restorePendingGame(legacySnapshot);

    expect(resumed.getState().players[0]).toMatchObject({
      score: 45,
      totalScore: 5,
    });
    resumed.getState().handleUndoThrow();
    expect(resumed.getState().players[0]).toMatchObject({
      score: 25,
      totalScore: 25,
      dartsThrown: 2,
      scoreHistory: [[5, 20]],
    });
  });

  test("serializes, validates, restores, and undoes after multiple visits", () => {
    const storage = new Map<string, string>();

    const source = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });
    source.getState().handleDartThrow(60, "triple");
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(5, "single");
    source.getState().finishVisit();
    source.getState().handleDartThrow(40, "single");
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(10, "single");
    source.getState().finishVisit();
    source.getState().handleDartThrow(45, "single");

    const state = source.getState();
    expect(state.players[0]?.scoreHistory[0]).toHaveLength(4);

    const pendingGame: PendingGame = {
      status: "pending",
      revision: 0,
      epoch: null,
      snapshot: {
        matchId: state.matchId!,
        date: new Date().toISOString(),
        players: state.players,
        activePlayerId: state.activePlayerId,
        gameSettings: state.gameSettings,
        currentLeg: state.currentLeg,
        currentVisitScores: state.currentVisitScores,
        currentVisitDarts: state.currentVisitDarts,
        historyLegs: state.historyLegs,
      },
    };

    storage.set("pending-game-v1", JSON.stringify(pendingGame));
    const serializedSnapshot = storage.get("pending-game-v1");
    if (!serializedSnapshot) throw new Error("Pending game was not serialized");
    const loaded = pendingGameSchema.safeParse(JSON.parse(serializedSnapshot));
    expect(loaded.success).toBe(true);
    if (!loaded.success) throw loaded.error;
    expect(loaded.data.snapshot.players[0]?.scoreHistory[0]).toHaveLength(4);

    const resumed = createGameStore();
    resumed.getState().restorePendingGame(loaded.data.snapshot);
    expect(resumed.getState().canUndo()).toBe(true);

    const undoPartialDart = resumed.getState().handleUndoThrow();
    expect(undoPartialDart).toMatchObject({
      success: true,
      lastScore: 45,
      scope: "dart",
    });
    expect(resumed.getState().players[0]).toMatchObject({
      score: 416,
      totalScore: 85,
      dartsThrown: 3,
      scoreHistory: [[60, 20, 5]],
    });
    expect(resumed.getState().historyLegs[0]?.visits).toHaveLength(2);

    resumed.getState().handleDartThrow(30, "single");
    resumed.getState().finishVisit();
    expect(resumed.getState().activePlayerId).toBe(2);
    expect(resumed.getState().historyLegs[0]?.visits).toHaveLength(3);

    const undoConfirmedVisit = resumed.getState().handleUndoThrow();
    expect(undoConfirmedVisit.scope).toBe("visit");
    expect(resumed.getState().activePlayerId).toBe(1);
    expect(resumed.getState().players[0]).toMatchObject({
      score: 416,
      totalScore: 85,
      dartsThrown: 3,
      scoreHistory: [[60, 20, 5]],
    });
    expect(
      resumed
        .getState()
        .historyLegs[0]?.visits.map((visit) => visit.playerName),
    ).toEqual(["Alice", "Bob"]);
  });
});
