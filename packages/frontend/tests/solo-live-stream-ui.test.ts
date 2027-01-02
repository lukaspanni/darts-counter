import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  players: [{ id: 1, name: "Solo" }] as { id: number; name: string }[],
  start: vi.fn(async () => {}),
  startClick: null as (() => Promise<void>) | null,
}));

vi.mock("client-only", () => ({}));
vi.mock(
  "@/components/live-stream-control",
  async () => import("../src/components/live-stream-control"),
);
vi.mock("../src/components/live-stream-debug-panel", () => ({
  LiveStreamDebugPanel: () => null,
}));
vi.mock("@/lib/hooks/use-live-stream", () => ({
  useLiveStream: () => ({
    state: { isActive: false, status: "disconnected", error: null },
    startLiveStream: mocks.start,
    stopLiveStream: vi.fn(),
    retryConnection: vi.fn(),
    getLiveStreamUrl: () => null,
    manager: null,
    sendEvent: vi.fn(),
  }),
}));
vi.mock("@/lib/live-stream-utils", () => ({
  getStatusColor: () => "",
  getStatusText: () => "Disconnected",
}));
vi.mock("@/lib/debug-utils", () => ({ formatTimeAgo: () => "" }));
vi.mock("@posthog/react", () => ({ useFeatureFlagEnabled: () => false }));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
vi.mock("@/components/confirm-dialog", () => ({ ConfirmDialog: () => null }));
vi.mock("@/components/dartboard", () => ({ Dartboard: () => null }));
vi.mock("@/components/score-display", () => ({
  ScoreDisplay: () => createElement("div", null, "Score display"),
}));
vi.mock("@/components/score-keypad", () => ({
  ScoreKeypad: () => createElement("div", null, "Score keypad"),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick?: () => Promise<void>;
  }) => {
    if (children === "Start Stream") mocks.startClick = onClick ?? null;
    return createElement("button", null, children);
  },
}));
vi.mock("@/components/ui/card", () => {
  const Wrapper = ({ children }: { children: ReactNode }) =>
    createElement("div", null, children);
  return {
    Card: Wrapper,
    CardContent: Wrapper,
    CardHeader: Wrapper,
    CardTitle: Wrapper,
    CardDescription: Wrapper,
  };
});
vi.mock("@/components/ui/dialog", () => ({
  Dialog: () => null,
  DialogContent: () => null,
  DialogDescription: () => null,
  DialogFooter: () => null,
  DialogHeader: () => null,
  DialogTitle: () => null,
}));
vi.mock("@/lib/core/checkout", () => ({ findCheckout: () => null }));
vi.mock("@/lib/game-events", () => ({ subscribeToGameEvents: () => () => {} }));
vi.mock("@/lib/hooks/use-ui-settings", () => ({
  useUiSettings: () => ({
    isLargeScreen: false,
    settings: { enhancedView: false, visualGimmicks: false },
  }),
}));
vi.mock("@/lib/hooks/use-pending-game", () => ({
  usePendingGame: () => ({ clearPendingGame: vi.fn() }),
}));
vi.mock("@/lib/utils", () => ({
  cn: (...args: string[]) => args.filter(Boolean).join(" "),
}));
vi.mock("canvas-confetti", () => ({ default: vi.fn() }));
vi.mock("@/lib/store-provider", () => ({
  useGameStore: (select: (state: unknown) => unknown) =>
    select({
      players: mocks.players,
      activePlayerId: 1,
      gameSettings: { checkoutAssist: false, outMode: "single" },
      currentLeg: 1,
      legWinner: null,
      matchWinner: null,
      canUndo: () => false,
      getDartsInVisit: () => 0,
      getCurrentVisitScore: () => 0,
      getIsBust: () => false,
    }),
}));

import { GamePlay } from "../src/components/game-play";

beforeEach(() => {
  mocks.players = [{ id: 1, name: "Solo" }];
  mocks.start.mockClear();
  mocks.startClick = null;
});

describe("live streaming during gameplay", () => {
  it("keeps scoring visible and makes stream controls available to solo players", async () => {
    const html = renderToStaticMarkup(createElement(GamePlay));
    expect(html).toContain("Score display");
    expect(html).toContain("Score keypad");
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toContain("Live Stream");
    expect(html).toContain("Start Stream");
    expect(html).toContain("Finish Visit");
    expect(mocks.startClick).not.toBeNull();
    await mocks.startClick!();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it("does not add the solo control to multiplayer gameplay", () => {
    mocks.players.push({ id: 2, name: "Second" });
    const html = renderToStaticMarkup(createElement(GamePlay));
    expect(html).toContain("Score keypad");
    expect(html).toContain("Finish Visit");
    expect(html).not.toContain("Start Stream");
    expect(html).not.toContain("<details");
  });
});
