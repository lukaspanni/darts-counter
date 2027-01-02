import { afterEach, describe, expect, test, vi } from "vitest";
import { createGameStore } from "../src/lib/store";
import type { PendingGameSnapshot } from "../src/lib/schemas";
import { startGame } from "./test-helpers";

afterEach(() => vi.restoreAllMocks());

function createPendingSnapshot(
  store: ReturnType<typeof startGame>,
): PendingGameSnapshot {
  const state = store.getState();
  if (!state.matchId) throw new Error("Expected a started match");

  return structuredClone({
    matchId: state.matchId,
    date: new Date().toISOString(),
    players: state.players,
    activePlayerId: state.activePlayerId,
    gameSettings: state.gameSettings,
    currentLeg: state.currentLeg,
    currentVisitScores: state.currentVisitScores,
    currentVisitDarts: state.currentVisitDarts,
    historyLegs: state.historyLegs,
  });
}

function restorePendingStore(snapshot: PendingGameSnapshot) {
  const store = createGameStore();
  store.getState().restorePendingGame(snapshot);
  return store;
}

describe("score correction", () => {
  test("undoes a confirmed visit after the active player has switched", () => {
    const store = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });

    store.getState().handleDartThrow(60, "triple");
    store.getState().finishVisit();
    expect(store.getState().activePlayerId).toBe(2);
    expect(store.getState().historyLegs[0]?.visits).toHaveLength(1);

    const undoResult = store.getState().handleUndoThrow();
    const state = store.getState();

    expect(undoResult).toMatchObject({
      success: true,
      lastScore: 60,
      scope: "visit",
    });
    expect(state.activePlayerId).toBe(1);
    expect(state.players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
      legsWon: 0,
      scoreHistory: [[]],
    });
    expect(state.currentVisitDarts).toEqual([]);
    expect(state.historyLegs[0]?.visits).toEqual([]);
    expect(state.canUndo()).toBe(false);
  });

  test("undoes a bust visit and restores score, averages, and visit history", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(29, "single"); // leaves 1 in double-out
    expect(store.getState().getIsBust()).toBe(true);
    store.getState().finishVisit();

    const undoResult = store.getState().handleUndoThrow();
    const state = store.getState();

    expect(undoResult).toMatchObject({ success: true, scope: "visit" });
    expect(state.players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 0,
      scoreHistory: [[]],
    });
    expect(state.historyLegs[0]?.visits).toEqual([]);
    expect(state.getDartsInVisit()).toBe(0);
  });

  test("undoes a checkout dart and restores the in-progress double-out visit", () => {
    const store = startGame({ settings: { startingScore: 40 } });

    store.getState().handleDartThrow(8, "single");
    const checkout = store.getState().handleDartThrow(32, "double");
    expect(checkout.isLegWin).toBe(true);
    expect(store.getState().legWinner).toBe(1);

    const undoResult = store.getState().handleUndoThrow();
    const state = store.getState();

    expect(undoResult).toMatchObject({
      success: true,
      lastScore: 32,
      scope: "dart",
    });
    expect(state.gamePhase).toBe("playing");
    expect(state.legWinner).toBeNull();
    expect(state.matchWinner).toBeNull();
    expect(state.players[0]).toMatchObject({
      score: 32,
      totalScore: 8,
      dartsThrown: 1,
      legsWon: 0,
    });
    expect(state.currentVisitDarts).toHaveLength(1);
    expect(state.historyLegs[0]?.winnerPlayerId).toBeNull();
    expect(state.historyLegs[0]?.visits).toEqual([]);
  });

  test("undoes the match-winning double-out and removes the recorded leg result", () => {
    const store = startGame({
      settings: {
        startingScore: 2,
        gameMode: "firstTo",
        targetLegs: 1,
      },
      players: ["Alice", "Bob"],
    });

    const checkout = store.getState().handleDartThrow(2, "double");
    expect(checkout.isMatchWin).toBe(true);
    expect(store.getState().gamePhase).toBe("gameOver");

    const undoResult = store.getState().handleUndoThrow();
    const state = store.getState();

    expect(undoResult.success).toBe(true);
    expect(state.gamePhase).toBe("playing");
    expect(state.legWinner).toBeNull();
    expect(state.matchWinner).toBeNull();
    expect(state.players[0]).toMatchObject({
      score: 2,
      totalScore: 0,
      dartsThrown: 0,
      legsWon: 0,
    });
    expect(state.historyLegs[0]).toMatchObject({
      winnerPlayerId: null,
      visits: [],
    });
  });

  test("can undo a leg checkout after starting the next leg", () => {
    const store = startGame({
      settings: {
        startingScore: 2,
        gameMode: "bestOf",
        totalLegs: 3,
      },
    });

    store.getState().handleDartThrow(2, "double");
    store.getState().startNextLeg();
    expect(store.getState().currentLeg).toBe(2);

    store.getState().handleUndoThrow();
    const state = store.getState();

    expect(state.currentLeg).toBe(1);
    expect(state.legWinner).toBeNull();
    expect(state.players[0]).toMatchObject({
      score: 2,
      totalScore: 0,
      dartsThrown: 0,
      legsWon: 0,
      scoreHistory: [[]],
    });
    expect(state.historyLegs).toHaveLength(1);
    expect(state.historyLegs[0]?.visits).toEqual([]);
  });

  test("undoes intervening darts before undoing the previous confirmed visit", () => {
    const store = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });

    store.getState().handleDartThrow(60, "triple");
    store.getState().finishVisit();
    store.getState().handleDartThrow(40, "single");

    store.getState().handleUndoThrow();
    expect(store.getState().activePlayerId).toBe(2);
    expect(store.getState().players[1]?.score).toBe(501);
    expect(store.getState().historyLegs[0]?.visits).toHaveLength(1);

    const undoVisit = store.getState().handleUndoThrow();
    expect(undoVisit.scope).toBe("visit");
    expect(store.getState().activePlayerId).toBe(1);
    expect(store.getState().players[0]?.score).toBe(501);
    expect(store.getState().players[0]?.dartsThrown).toBe(0);
    expect(store.getState().historyLegs[0]?.visits).toEqual([]);
  });

  test("restores dart undo checkpoints for a resumed partial visit, including a bust", () => {
    const source = startGame({ settings: { startingScore: 50 } });
    source.getState().handleDartThrow(20, "single");
    source.getState().handleDartThrow(29, "single"); // leaves 1, bust
    const store = restorePendingStore(createPendingSnapshot(source));

    expect(store.getState().canUndo()).toBe(true);
    expect(store.getState().getIsBust()).toBe(true);

    const undoBust = store.getState().handleUndoThrow();
    expect(undoBust).toMatchObject({
      success: true,
      lastScore: 0,
      scope: "dart",
    });
    expect(store.getState().players[0]).toMatchObject({
      score: 30,
      totalScore: 20,
      dartsThrown: 1,
      scoreHistory: [[20]],
    });
    expect(store.getState().currentVisitDarts).toHaveLength(1);
    expect(store.getState().getCurrentVisitScore()).toBe(20);

    store.getState().handleUndoThrow();
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 0,
      scoreHistory: [[]],
    });
    expect(store.getState().currentVisitDarts).toEqual([]);
    expect(store.getState().canUndo()).toBe(false);
  });

  test("does not synthesize undo data from an inconsistent pending snapshot", () => {
    const source = startGame({ settings: { startingScore: 501 } });
    source.getState().handleDartThrow(60, "triple");
    const snapshot = createPendingSnapshot(source);
    snapshot.currentVisitScores[0] = 20;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = restorePendingStore(snapshot);

    expect(warn).toHaveBeenCalledWith(
      "Cannot restore undo history for an inconsistent pending visit snapshot.",
    );
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().currentVisitScores).toEqual([20]);
    expect(store.getState().currentVisitDarts[0]?.validatedScore).toBe(60);
    expect(store.getState().players[0]).toMatchObject({
      score: 441,
      totalScore: 60,
      dartsThrown: 1,
    });
    expect(store.getState().handleUndoThrow().success).toBe(false);
  });

  test("undoes a restored visit after confirming it and switching players", () => {
    const source = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });
    source.getState().handleDartThrow(60, "triple");
    source.getState().handleDartThrow(20, "single");

    const store = restorePendingStore(createPendingSnapshot(source));
    expect(store.getState().canUndo()).toBe(true);
    store.getState().finishVisit();
    expect(store.getState().activePlayerId).toBe(2);
    expect(store.getState().historyLegs[0]?.visits).toHaveLength(1);

    const undoResult = store.getState().handleUndoThrow();
    expect(undoResult.scope).toBe("visit");
    expect(store.getState().activePlayerId).toBe(1);
    expect(store.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
      scoreHistory: [[]],
    });
    expect(store.getState().historyLegs[0]?.visits).toEqual([]);
    expect(store.getState().currentVisitDarts).toEqual([]);
  });

  test("orders resumed darts, new darts, and later-player darts as undo checkpoints", () => {
    const source = startGame({
      settings: { startingScore: 501 },
      players: ["Alice", "Bob"],
    });
    source.getState().handleDartThrow(60, "triple");
    const store = restorePendingStore(createPendingSnapshot(source));

    store.getState().handleDartThrow(20, "single");
    expect(store.getState().handleUndoThrow().scope).toBe("dart");
    expect(store.getState().players[0]?.score).toBe(441);
    expect(store.getState().currentVisitDarts).toHaveLength(1);

    store.getState().handleDartThrow(40, "single");
    store.getState().finishVisit();
    store.getState().handleDartThrow(20, "single");

    store.getState().handleUndoThrow();
    expect(store.getState().activePlayerId).toBe(2);
    expect(store.getState().players[1]?.score).toBe(501);
    expect(store.getState().historyLegs[0]?.visits).toHaveLength(1);

    expect(store.getState().handleUndoThrow().scope).toBe("visit");
    expect(store.getState().activePlayerId).toBe(1);
    expect(store.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
      scoreHistory: [[]],
    });
    expect(store.getState().historyLegs[0]?.visits).toEqual([]);
  });

  test("does not undo when no scoring action is available", () => {
    const store = startGame({ settings: { startingScore: 501 } });

    expect(store.getState().handleUndoThrow()).toEqual({
      success: false,
      lastScore: 0,
      newVisitTotal: 0,
      scope: null,
    });
  });
});
