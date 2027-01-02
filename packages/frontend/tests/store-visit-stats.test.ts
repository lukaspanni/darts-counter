import { describe, expect, test } from "vitest";
import { startGame } from "./test-helpers";
import { createGameStore } from "../src/lib/store";
import {
  pendingGameSnapshotSchema,
  visitHistorySchema,
} from "../src/lib/schemas";

describe("Visit tracking during gameplay", () => {
  test("tracks darts thrown in current visit", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    expect(store.getState().getDartsInVisit()).toBe(0);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getDartsInVisit()).toBe(1);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getDartsInVisit()).toBe(2);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getDartsInVisit()).toBe(3);
  });

  test("resets dart count after finishing visit", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single");
    store.getState().finishVisit();

    expect(store.getState().getDartsInVisit()).toBe(0);
  });

  test("accumulates visit score across darts", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    expect(store.getState().getCurrentVisitScore()).toBe(0);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getCurrentVisitScore()).toBe(20);

    store.getState().handleDartThrow(60, "triple");
    expect(store.getState().getCurrentVisitScore()).toBe(80);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getCurrentVisitScore()).toBe(100);
  });

  test("resets visit score after finishing visit", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    store.getState().handleDartThrow(20, "single");
    store.getState().finishVisit();

    expect(store.getState().getCurrentVisitScore()).toBe(0);
  });

  test("reports no bust when throw is valid", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    expect(store.getState().getIsBust()).toBe(false);

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getIsBust()).toBe(false);
  });

  test("reports bust when throw exceeds remaining score", () => {
    const store = startGame({
      settings: { startingScore: 10, outMode: "single" },
    });

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().getIsBust()).toBe(true);
  });

  test("undo reverts dart count and visit score", () => {
    const store = startGame({
      settings: { startingScore: 501, outMode: "single" },
    });

    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(60, "triple");

    expect(store.getState().getDartsInVisit()).toBe(2);
    expect(store.getState().getCurrentVisitScore()).toBe(80);

    store.getState().handleUndoThrow();

    expect(store.getState().getDartsInVisit()).toBe(1);
    expect(store.getState().getCurrentVisitScore()).toBe(20);
  });

  test("starting a new leg resets all visit tracking", () => {
    const store = startGame({
      settings: { startingScore: 2, gameMode: "bestOf", totalLegs: 3 },
    });

    store.getState().handleDartThrow(2, "double");
    store.getState().startNextLeg();

    expect(store.getState().getDartsInVisit()).toBe(0);
    expect(store.getState().getCurrentVisitScore()).toBe(0);
    expect(store.getState().getIsBust()).toBe(false);
  });

  test("records aggregate visit score and explicit dart count without fake darts", () => {
    const store = startGame({
      settings: { startingScore: 501 },
    });

    const result = store.getState().handleVisitTotal(100, 2);

    expect(result).toMatchObject({ accepted: true, isBust: false });
    expect(store.getState().players[0]).toMatchObject({
      score: 401,
      totalScore: 100,
      dartsThrown: 2,
    });
    expect(store.getState().currentVisitDarts).toEqual([]);
    expect(store.getState().getDartsInVisit()).toBe(2);
    expect(store.getState().getCurrentVisitScore()).toBe(100);

    store.getState().finishVisit();
    const visit = store.getState().historyLegs[0]!.visits[0]!;
    expect(visit).toMatchObject({
      entryMode: "aggregate",
      aggregateScore: 100,
      dartCount: 2,
      totalScore: 100,
      darts: [],
    });
    expect(visitHistorySchema.parse(visit).darts).toEqual([]);
    expect(() =>
      visitHistorySchema.parse({
        ...visit,
        darts: [
          {
            score: 60,
            modifier: "triple",
            validatedScore: 60,
            isBust: false,
            isCheckoutAttempt: false,
            isCheckoutSuccess: false,
            isDoubleAttempt: false,
            isMissedDouble: false,
          },
        ],
      }),
    ).toThrow();
  });

  test("aggregate bust scores zero, counts darts, and can be undone", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    const result = store.getState().handleVisitTotal(60, 1);
    expect(result).toMatchObject({ accepted: true, isBust: true });
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 1,
    });
    expect(store.getState().getIsBust()).toBe(true);

    const undo = store.getState().handleUndoThrow();
    expect(undo).toMatchObject({ success: true, wasAggregate: true });
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 0,
    });
    expect(store.getState().getDartsInVisit()).toBe(0);
  });

  test("undoes a completed aggregate visit across the player switch", () => {
    const store = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });

    store.getState().handleVisitTotal(100, 2);
    store.getState().finishVisit();
    expect(store.getState().activePlayerId).toBe(2);

    const undo = store.getState().handleUndoThrow();
    expect(undo).toMatchObject({
      success: true,
      scope: "visit",
      wasAggregate: true,
    });
    expect(store.getState().activePlayerId).toBe(1);
    expect(store.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
    });
    expect(store.getState().historyLegs[0]!.visits).toEqual([]);
  });

  test("aggregate double-out requires the caller to confirm a successful double", () => {
    const failedCheckout = startGame({ settings: { startingScore: 40 } });
    const bust = failedCheckout.getState().handleVisitTotal(40, 2, false);
    expect(bust).toMatchObject({
      accepted: true,
      isBust: true,
      isLegWin: false,
    });
    expect(failedCheckout.getState().players[0]!.score).toBe(40);

    const successfulCheckout = startGame({
      settings: {
        startingScore: 40,
        gameMode: "firstTo",
        targetLegs: 1,
      },
    });
    const checkout = successfulCheckout
      .getState()
      .handleVisitTotal(40, 1, true);
    expect(checkout).toMatchObject({
      accepted: true,
      isBust: false,
      isLegWin: true,
      isMatchWin: true,
    });
    expect(successfulCheckout.getState().players[0]!.score).toBe(0);
    expect(
      successfulCheckout.getState().historyLegs[0]!.visits[0],
    ).toMatchObject({
      entryMode: "aggregate",
      darts: [],
      dartCount: 1,
      totalScore: 40,
    });

    const undo = successfulCheckout.getState().handleUndoThrow();
    expect(undo).toMatchObject({
      success: true,
      scope: "visit",
      wasAggregate: true,
    });
    expect(successfulCheckout.getState()).toMatchObject({
      gamePhase: "playing",
      legWinner: null,
      matchWinner: null,
      currentVisitAggregate: null,
    });
    expect(successfulCheckout.getState().players[0]).toMatchObject({
      score: 40,
      legsWon: 0,
      totalScore: 0,
      dartsThrown: 0,
    });
    expect(successfulCheckout.getState().historyLegs[0]!.visits).toEqual([]);
  });

  test("does not allow mixing aggregate and individual entries in one visit", () => {
    const store = startGame({ settings: { startingScore: 501 } });
    store.getState().handleDartThrow(20, "single");

    expect(store.getState().handleVisitTotal(60, 1)).toMatchObject({
      accepted: false,
      reason: "visit-already-started",
    });

    store.getState().finishVisit();
    store.getState().handleVisitTotal(60, 1);
    expect(() => store.getState().handleDartThrow(20, "single")).toThrow(
      "Cannot add individual darts to an aggregate visit",
    );
  });

  test("restores an in-progress aggregate visit from a pending snapshot", () => {
    const source = startGame({ settings: { startingScore: 501 } });
    source.getState().handleVisitTotal(100, 2);
    const sourceState = source.getState();
    const restored = createGameStore();

    restored.getState().restorePendingGame({
      matchId: sourceState.matchId!,
      date: new Date().toISOString(),
      players: sourceState.players,
      activePlayerId: sourceState.activePlayerId,
      gameSettings: sourceState.gameSettings,
      currentLeg: sourceState.currentLeg,
      currentVisitScores: sourceState.currentVisitScores,
      currentVisitDarts: sourceState.currentVisitDarts,
      currentVisitAggregate: sourceState.currentVisitAggregate,
      historyLegs: sourceState.historyLegs,
    });

    expect(restored.getState().getDartsInVisit()).toBe(2);
    expect(restored.getState().getCurrentVisitScore()).toBe(100);
    expect(restored.getState().players[0]).toMatchObject({
      score: 401,
      totalScore: 100,
      dartsThrown: 2,
    });

    expect(restored.getState().canUndo()).toBe(true);
    const undo = restored.getState().handleUndoThrow();
    expect(undo).toMatchObject({ success: true, wasAggregate: true });
    expect(restored.getState().currentVisitAggregate).toBeNull();
    expect(restored.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
    });
  });

  test("restores and undoes an aggregate bust from a pending snapshot", () => {
    const source = startGame({ settings: { startingScore: 50 } });
    source.getState().handleVisitTotal(60, 1);
    const sourceState = source.getState();
    const restored = createGameStore();

    restored.getState().restorePendingGame({
      matchId: sourceState.matchId!,
      date: new Date().toISOString(),
      players: sourceState.players,
      activePlayerId: sourceState.activePlayerId,
      gameSettings: sourceState.gameSettings,
      currentLeg: sourceState.currentLeg,
      currentVisitScores: sourceState.currentVisitScores,
      currentVisitDarts: sourceState.currentVisitDarts,
      currentVisitAggregate: sourceState.currentVisitAggregate,
      historyLegs: sourceState.historyLegs,
    });

    expect(restored.getState().getIsBust()).toBe(true);
    expect(restored.getState().canUndo()).toBe(true);
    expect(restored.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 1,
    });

    const undo = restored.getState().handleUndoThrow();
    expect(undo).toMatchObject({ success: true, wasAggregate: true });
    expect(restored.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 0,
    });
    expect(restored.getState().getDartsInVisit()).toBe(0);
  });

  test("recovers a partial visit after many mixed-entry visits in the same leg", () => {
    const source = startGame({ settings: { startingScore: 501 } });

    for (let dart = 0; dart < 3; dart += 1) {
      source.getState().handleDartThrow(20, "single");
    }
    source.getState().finishVisit();
    source.getState().handleVisitTotal(100, 2);
    source.getState().finishVisit();
    for (let dart = 0; dart < 3; dart += 1) {
      source.getState().handleDartThrow(20, "single");
    }
    source.getState().finishVisit();
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(20, "single");

    const sourceState = source.getState();
    const snapshot = {
      matchId: sourceState.matchId!,
      date: new Date().toISOString(),
      players: sourceState.players,
      activePlayerId: sourceState.activePlayerId,
      gameSettings: sourceState.gameSettings,
      currentLeg: sourceState.currentLeg,
      currentVisitScores: sourceState.currentVisitScores,
      currentVisitDarts: sourceState.currentVisitDarts,
      currentVisitAggregate: sourceState.currentVisitAggregate,
      historyLegs: sourceState.historyLegs,
    };
    expect(sourceState.players[0]!.scoreHistory[0]).toEqual([
      20, 20, 20, 20, 20, 20, 20, 20,
    ]);
    const persistedSnapshot = pendingGameSnapshotSchema.parse(
      JSON.parse(JSON.stringify(snapshot)),
    );

    const restored = createGameStore();
    restored.getState().restorePendingGame(persistedSnapshot);
    expect(restored.getState().getDartsInVisit()).toBe(2);
    expect(restored.getState().players[0]).toMatchObject({
      score: 241,
      totalScore: 260,
      dartsThrown: 10,
    });

    const undo = restored.getState().handleUndoThrow();
    expect(undo.success).toBe(true);
    expect(restored.getState().getDartsInVisit()).toBe(1);
    expect(restored.getState().players[0]).toMatchObject({
      score: 261,
      totalScore: 240,
      dartsThrown: 9,
    });
    expect(restored.getState().players[0]!.scoreHistory[0]).toHaveLength(7);

    restored.getState().handleDartThrow(20, "single");
    restored.getState().finishVisit();
    const visits = restored.getState().historyLegs[0]!.visits;
    expect(visits).toHaveLength(4);
    expect(visits[1]).toMatchObject({
      entryMode: "aggregate",
      dartCount: 2,
      darts: [],
    });
    expect(visits[3]!.darts).toHaveLength(2);
    expect(restored.getState().players[0]!.scoreHistory[0]).toHaveLength(8);
  });
});
