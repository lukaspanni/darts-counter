import { afterEach, describe, expect, it, vi } from "vitest";
import { createViewerSession } from "../src/lib/live-stream-viewer-session";

const gameA = "12345678-1234-4123-8123-123456789abc";
const gameB = "12345678-1234-4123-8123-123456789abd";

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeSocket[] = [];
  static failNext = false;
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; wasClean: boolean }) => void) | null = null;
  close = vi.fn();
  send = vi.fn();
  constructor(public url: string) {
    if (FakeSocket.failNext) {
      FakeSocket.failNext = false;
      throw new Error("constructor failed");
    }
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  errorMessage() {
    this.onmessage?.({
      data: JSON.stringify({ type: "error", message: "server error" }),
    });
  }
  drop() {
    this.onclose?.({ code: 1006, wasClean: false });
  }
}

function start(gameId = gameA) {
  const onState = vi.fn();
  const onEvent = vi.fn();
  const session = createViewerSession(
    "https://example.test",
    gameId,
    onState,
    onEvent,
  );
  return { session, onState, onEvent };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeSocket.instances = [];
  FakeSocket.failNext = false;
});

describe("viewer session ownership", () => {
  it("closes both effect instances in a StrictMode setup/cleanup/setup/final cleanup sequence", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const first = start();
    const firstSocket = FakeSocket.instances[0]!;
    first.session.close();
    expect(firstSocket.close).toHaveBeenCalledOnce();
    const second = start();
    const secondSocket = FakeSocket.instances[1]!;
    secondSocket.open();
    second.session.close();
    second.session.close();
    vi.runAllTimers();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(first.session.retry()).toBe(false);
    expect(secondSocket.onclose).toBeNull();
    expect(secondSocket.close).toHaveBeenCalledOnce();
  });

  it("cancels a pending reconnect on cleanup", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const { session } = start();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.drop();
    expect(session.manager.getConnectionState()).toBe("reconnecting");
    session.close();
    vi.runAllTimers();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("manual retry replaces a pending automatic reconnect", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const { session } = start();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.drop();
    expect(session.retry()).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(30000);
    expect(FakeSocket.instances).toHaveLength(2);
    session.close();
  });

  it("keeps simultaneous viewers independent, including when one changes game", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const one = start();
    const two = start();
    const [socketOne, socketTwo] = FakeSocket.instances as [
      FakeSocket,
      FakeSocket,
    ];
    socketOne.open();
    socketTwo.open();
    const staleMessage = socketOne.onmessage!;
    one.session.close();
    const replacement = start(gameB);
    expect(new URL(FakeSocket.instances[2]!.url).pathname).toContain(gameB);
    expect(socketOne.close).toHaveBeenCalledOnce();
    expect(socketTwo.close).not.toHaveBeenCalled();
    staleMessage({ data: JSON.stringify({ type: "error", message: "stale" }) });
    expect(one.onEvent).not.toHaveBeenCalled();
    socketTwo.errorMessage();
    expect(two.onEvent).toHaveBeenCalledWith({
      type: "error",
      message: "server error",
    });
    replacement.session.close();
    expect(socketTwo.close).not.toHaveBeenCalled();
    two.session.close();
    expect(socketTwo.close).toHaveBeenCalledOnce();
  });

  it("retries an open socket after a server error and reports synchronous retry failures", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const { session, onState, onEvent } = start();
    const firstSocket = FakeSocket.instances[0]!;
    firstSocket.open();
    firstSocket.errorMessage();
    expect(session.retry()).toBe(true);
    expect(firstSocket.close).toHaveBeenCalledOnce();
    const next = FakeSocket.instances[1]!;
    next.open();
    next.errorMessage();
    FakeSocket.failNext = true;
    expect(session.retry()).toBe(true);
    expect(onState.mock.calls.at(-1)).toEqual(["disconnected"]);
    expect(onEvent.mock.calls.at(-1)).toEqual([
      { type: "error", message: "Failed to create WebSocket connection" },
    ]);
    expect(session.retry()).toBe(true);
    expect(FakeSocket.instances).toHaveLength(3);
    session.close();
  });
});
