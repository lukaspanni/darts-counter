import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveStreamManager } from "../src/lib/live-stream-manager";

const gameId = "12345678-1234-4123-8123-123456789abc";

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; wasClean: boolean }) => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeSocket.instances = [];
});

describe("live stream connections", () => {
  it("keeps callbacks alive after a duplicate connect, including reconnect on close", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const manager = new LiveStreamManager();
    const events = vi.fn();
    manager.subscribe(events);
    const connection = { gameId, hostSecret: "secret" };
    manager.connect("https://example.test", connection, true);
    const socket = FakeSocket.instances[0]!;
    expect(new URL(socket.url).searchParams.get("hostSecret")).toBe("secret");
    socket.open();
    manager.connect("https://example.test", connection, true);
    socket.onmessage?.({
      data: JSON.stringify({ type: "error", message: "test" }),
    });
    expect(events).toHaveBeenCalledWith({ type: "error", message: "test" });
    socket.onclose?.({ code: 1006, wasClean: false });
    expect(manager.getConnectionState()).toBe("reconnecting");
    vi.advanceTimersByTime(2000);
    expect(FakeSocket.instances).toHaveLength(2);
    manager.disconnect();
  });

  it("does not replace an active connection just by creating a new game", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({ gameId, hostSecret: "new" }),
        }),
    );
    const manager = new LiveStreamManager();
    const old = { gameId, hostSecret: "old" };
    manager.connect("https://example.test", old, true);
    FakeSocket.instances[0]!.open();
    const next = await manager.createGame("https://example.test");
    expect(manager.getConnection()).toEqual(old);
    manager.connect("https://example.test", next!, true);
    expect(FakeSocket.instances).toHaveLength(2);
    manager.disconnect();
  });
});
