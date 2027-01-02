import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, expect, it, vi } from "vitest";

function findElement(
  node: ReactNode,
  predicate: (
    element: ReactElement<{
      onClick?: () => void;
      children?: ReactNode;
      "aria-pressed"?: boolean;
    }>,
  ) => boolean,
):
  | ReactElement<{
      onClick?: () => void;
      children?: ReactNode;
      "aria-pressed"?: boolean;
    }>
  | undefined {
  if (
    !isValidElement<{
      onClick?: () => void;
      children?: ReactNode;
      "aria-pressed"?: boolean;
    }>(node)
  )
    return undefined;
  if (predicate(node)) return node;
  return Children.toArray(node.props.children)
    .map((child) => findElement(child, predicate))
    .find(Boolean);
}

async function setup(playerCount: number) {
  vi.resetModules();
  const realReact = await vi.importActual<typeof import("react")>("react");
  let selected: number | undefined;
  let effects: (() => void)[] = [];
  const startRequestedRef = { current: false };
  vi.doMock("react", () => ({
    ...realReact,
    useState: (initial: number) => [
      selected ?? initial,
      (value: number) => {
        selected = value;
      },
    ],
    useRef: () => startRequestedRef,
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: () => void) => {
      effects.push(effect);
    },
  }));
  vi.doMock("client-only", () => ({}));
  vi.doMock("@/components/ui/button", () => ({ Button: () => null }));
  vi.doMock("@/components/live-stream-control", () => ({
    LiveStreamControl: () => null,
  }));
  vi.doMock("@/lib/schemas", () => ({
    getConfiguredLegCount: () => 3,
    getGameModeLabel: () => "Best of",
  }));
  vi.doMock("@/lib/utils", () => ({ cn: () => "" }));
  const startGame = vi.fn();
  const setActivePlayer = vi.fn();
  const capture = vi.fn();
  vi.doMock("posthog-js", () => ({ default: { capture } }));
  const state = {
    players: Array.from({ length: playerCount }, (_, index) => ({
      id: index + 1,
      name: `Player ${index + 1}`,
    })),
    setActivePlayer,
    setGamePhase: vi.fn(),
    startGame,
    gameSettings: { startingScore: 501, outMode: "single", gameMode: "bestOf" },
  };
  vi.doMock("@/lib/store-provider", () => ({
    useGameStore: (select: (value: typeof state) => unknown) => select(state),
  }));
  const modulePath = new URL(
    "../src/components/pre-game-start.tsx",
    import.meta.url,
  ).pathname;
  const { PreGameStart } = await import(modulePath);
  const render = () => {
    effects = [];
    return PreGameStart() as ReactElement;
  };
  return {
    render,
    runEffects: () => effects.forEach((effect) => effect()),
    startGame,
    setActivePlayer,
    capture,
  };
}

afterEach(() => {
  vi.doUnmock("react");
  vi.resetModules();
});

it("retains automatic solo start and selects the only player", async () => {
  const { render, runEffects, startGame, setActivePlayer, capture } =
    await setup(1);
  render();
  runEffects();
  expect(setActivePlayer).toHaveBeenCalledWith(1);
  expect(startGame).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledOnce();
});

it("starts a solo match only once when Strict Mode replays its mount effect", async () => {
  const { render, runEffects, startGame, setActivePlayer, capture } =
    await setup(1);
  render();
  runEffects();
  runEffects();
  expect(setActivePlayer).toHaveBeenCalledOnce();
  expect(startGame).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledOnce();
});

it("retains multiplayer selection and waits for Start Match", async () => {
  const { render, runEffects, startGame, setActivePlayer } = await setup(2);
  let tree = render();
  runEffects();
  expect(startGame).not.toHaveBeenCalled();
  const second = findElement(
    tree,
    (element) =>
      element.type === "button" && element.props["aria-pressed"] === false,
  );
  expect(second).toBeDefined();
  second!.props.onClick!();
  tree = render();
  const start = findElement(tree, (element) =>
    Children.toArray(element.props.children).includes("Start Match"),
  );
  expect(start).toBeDefined();
  start!.props.onClick!();
  expect(setActivePlayer).toHaveBeenCalledWith(2);
  expect(startGame).toHaveBeenCalledOnce();
});

it("ignores repeated manual start requests before the phase rerenders", async () => {
  const { render, startGame, capture } = await setup(2);
  const tree = render();
  const start = findElement(tree, (element) =>
    Children.toArray(element.props.children).includes("Start Match"),
  );
  expect(start).toBeDefined();
  start!.props.onClick!();
  start!.props.onClick!();
  expect(startGame).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledOnce();
});
