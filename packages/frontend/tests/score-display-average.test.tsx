import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("client-only", () => ({}));
vi.mock("@/components/ui/card", () => {
  const Wrapper = ({ children }: { children: ReactNode }) =>
    createElement("div", null, children);
  return {
    Card: Wrapper,
    CardContent: Wrapper,
    CardHeader: Wrapper,
    CardTitle: Wrapper,
  };
});
vi.mock("@/components/ui/badge", () => ({ Badge: () => null }));
vi.mock("@/lib/hooks/use-elapsed-time", () => ({
  useElapsedTime: () => 0,
  formatElapsed: () => "0:00",
}));
vi.mock("@/lib/live-stream-utils", async () => {
  const { calculateThreeDartAverage } =
    await import("../src/lib/live-stream-utils");
  return { calculateThreeDartAverage };
});

import { ScoreDisplay } from "../src/components/score-display";
import type { Player } from "../src/lib/schemas";
import { startGame } from "./test-helpers";

function renderAverage(player: Partial<Player> = {}) {
  const activePlayer: Player = {
    id: 1,
    name: "Alice",
    score: 501,
    legsWon: 0,
    dartsThrown: 0,
    totalScore: 0,
    scoreHistory: [[]],
    ...player,
  };

  return renderToStaticMarkup(
    createElement(ScoreDisplay, {
      players: [activePlayer],
      activePlayerId: activePlayer.id,
      currentLeg: 1,
      dartsInVisit: 0,
      currentVisitScore: 0,
      checkoutSuggestion: null,
      bust: false,
      matchStartTime: null,
      visitStartTime: null,
      matchPausedAt: null,
    }),
  );
}

describe("ScoreDisplay average", () => {
  it("labels and shows the cumulative three-dart average during a partial visit", () => {
    const html = renderAverage({ dartsThrown: 1, totalScore: 60 });

    expect(html).toContain("3-dart Average");
    expect(html).toContain("180.00");
  });

  it("uses the aggregate visit's actual dart count in the live average", () => {
    const store = startGame({ settings: { startingScore: 501 } });
    const result = store.getState().handleVisitTotal(100, 2);
    expect(result.accepted).toBe(true);

    const player = store.getState().players[0]!;
    expect(player).toMatchObject({ totalScore: 100, dartsThrown: 2 });
    expect(renderAverage(player)).toContain("150.00");
  });

  it("includes all darts thrown, including a bust dart, in the average denominator", () => {
    const store = startGame({ settings: { startingScore: 200 } });
    const state = store.getState();
    state.handleDartThrow(60, "single");
    state.handleDartThrow(60, "single");
    state.handleDartThrow(60, "single");
    state.finishVisit();
    state.handleDartThrow(20, "single");

    const player = store.getState().players[0]!;
    expect(store.getState().getIsBust()).toBe(true);
    expect(player.totalScore).toBe(180);
    expect(player.dartsThrown).toBe(4);

    const html = renderAverage(player);

    expect(html).toContain("135.00");
  });

  it("shows a zero average before any darts are thrown", () => {
    const html = renderAverage();

    expect(html).toContain("0.00");
  });
});
