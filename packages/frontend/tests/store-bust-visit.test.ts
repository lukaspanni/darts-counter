import { describe, expect, test } from "vitest";
import { startGame } from "./test-helpers";
import { pendingGameSnapshotSchema } from "../src/lib/schemas";

const getFirstVisit = (store: ReturnType<typeof startGame>) => {
  const visit = store.getState().historyLegs[0]?.visits[0];
  if (!visit) throw new Error("Expected a recorded visit in history");
  return visit;
};

describe("Bust visit recording", () => {
  test("bust on first dart records visit total as 0", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    store.getState().handleDartThrow(60, "single");
    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts).toHaveLength(1);
    expect(visit.darts[0]!.isBust).toBe(true);
    expect(visit.totalScore).toBe(0);
  });

  test("bust on second dart zeroes the entire visit", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(40, "single"); // 30 remaining, bust
    expect(() => store.getState().handleDartThrow(1, "single")).toThrow(
      "Cannot add individual darts after a bust",
    );

    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 2,
      scoreHistory: [[20, 0]],
    });

    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts).toHaveLength(2);
    expect(visit.darts[0]!.isBust).toBe(false);
    expect(visit.darts[1]!.isBust).toBe(true);
    expect(visit.totalScore).toBe(0);
    expect(visit.startedScore).toBe(50);
    expect(visit.endedScore).toBe(50);
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 2,
    });
  });

  test("bust on third dart zeroes the entire visit", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single"); // 10 remaining, bust
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 3,
    });
    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts).toHaveLength(3);
    expect(visit.totalScore).toBe(0);
  });

  test("normal visit records actual total score", () => {
    const store = startGame({ settings: { startingScore: 501 } });

    store.getState().handleDartThrow(60, "single");
    store.getState().handleDartThrow(60, "single");
    store.getState().handleDartThrow(60, "single");
    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts).toHaveLength(3);
    expect(visit.totalScore).toBe(180);
  });

  test("bust from leaving 1 in double-out records visit total as 0", () => {
    const store = startGame({ settings: { startingScore: 21 } });

    store.getState().handleDartThrow(20, "single"); // leaves 1, bust in double-out
    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts[0]!.isBust).toBe(true);
    expect(visit.totalScore).toBe(0);
  });

  test("bust from reaching 0 without double in double-out records visit total as 0", () => {
    const store = startGame({ settings: { startingScore: 20 } });

    store.getState().handleDartThrow(20, "single"); // reaches 0 but not a double, bust
    store.getState().finishVisit();

    const visit = getFirstVisit(store);
    expect(visit.darts[0]!.isBust).toBe(true);
    expect(visit.totalScore).toBe(0);
  });

  test("undoing a busting dart restores prior darts and running totals", () => {
    const store = startGame({ settings: { startingScore: 50 } });

    store.getState().handleDartThrow(20, "single");
    const bust = store.getState().handleDartThrow(40, "single");
    expect(bust.currentVisitTotal).toBe(0);
    expect(store.getState().players[0]?.score).toBe(50);
    expect(store.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 0,
      dartsThrown: 2,
    });

    expect(store.getState().handleUndoThrow().success).toBe(true);
    expect(store.getState().players[0]).toMatchObject({
      score: 30,
      totalScore: 20,
      dartsThrown: 1,
      scoreHistory: [[20]],
    });
    expect(store.getState().getDartsInVisit()).toBe(1);
  });

  test("restores aggregate history and handles an individual bust after recovery", () => {
    const source = startGame({ settings: { startingScore: 70 } });
    source.getState().handleVisitTotal(20, 1);
    source.getState().finishVisit();
    source.getState().handleDartThrow(20, "single");

    const sourceState = source.getState();
    const snapshot = pendingGameSnapshotSchema.parse(
      JSON.parse(
        JSON.stringify({
          matchId: sourceState.matchId,
          date: new Date().toISOString(),
          players: sourceState.players,
          activePlayerId: sourceState.activePlayerId,
          gameSettings: sourceState.gameSettings,
          currentLeg: sourceState.currentLeg,
          currentVisitScores: sourceState.currentVisitScores,
          currentVisitDarts: sourceState.currentVisitDarts,
          currentVisitAggregate: sourceState.currentVisitAggregate,
          historyLegs: sourceState.historyLegs,
        }),
      ),
    );

    const restored = startGame({ settings: { startingScore: 70 } });
    restored.getState().restorePendingGame(snapshot);
    const bust = restored.getState().handleDartThrow(40, "single");
    expect(bust.isBust).toBe(true);
    expect(restored.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 20,
      dartsThrown: 3,
      scoreHistory: [[20, 0]],
    });

    const afterBustState = restored.getState();
    const persistedBustSnapshot = pendingGameSnapshotSchema.parse(
      JSON.parse(
        JSON.stringify({
          matchId: afterBustState.matchId,
          date: new Date().toISOString(),
          players: afterBustState.players,
          activePlayerId: afterBustState.activePlayerId,
          gameSettings: afterBustState.gameSettings,
          currentLeg: afterBustState.currentLeg,
          currentVisitScores: afterBustState.currentVisitScores,
          currentVisitDarts: afterBustState.currentVisitDarts,
          currentVisitAggregate: afterBustState.currentVisitAggregate,
          historyLegs: afterBustState.historyLegs,
        }),
      ),
    );
    const recoveredAfterBust = startGame({ settings: { startingScore: 70 } });
    recoveredAfterBust.getState().restorePendingGame(persistedBustSnapshot);
    expect(recoveredAfterBust.getState().handleUndoThrow().success).toBe(true);
    expect(recoveredAfterBust.getState().players[0]).toMatchObject({
      score: 30,
      totalScore: 40,
      dartsThrown: 2,
      scoreHistory: [[20]],
    });

    recoveredAfterBust.getState().handleDartThrow(40, "single");
    recoveredAfterBust.getState().finishVisit();
    expect(recoveredAfterBust.getState().players[0]).toMatchObject({
      score: 50,
      totalScore: 20,
      dartsThrown: 3,
    });
    expect(recoveredAfterBust.getState().historyLegs[0]!.visits).toMatchObject([
      { entryMode: "aggregate", totalScore: 20, dartCount: 1, darts: [] },
      { totalScore: 0, startedScore: 50, endedScore: 50 },
    ]);
  });
});
