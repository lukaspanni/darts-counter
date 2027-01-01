import { afterEach, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import {
  snapshotFromServerEvent,
  visitHits,
} from "../src/lib/live-stream-snapshot";
import { serverEventSchema } from "@darts-counter/shared";

class Socket {
  attachment: unknown;
  messages: unknown[] = [];
  serializeAttachment(value: unknown) {
    this.attachment = value;
  }
  deserializeAttachment() {
    return this.attachment;
  }
  send(value: string) {
    this.messages.push(JSON.parse(value));
  }
  close() {}
}

const metadata = {
  gameId: "12345678-1234-4123-8123-123456789abc",
  settings: {
    gameMode: "firstTo",
    targetLegs: 2,
    startingScore: 501,
    outMode: "double",
    checkoutAssist: false,
  },
  players: [
    {
      id: 1,
      name: "Player",
      score: 441,
      legsWon: 0,
      dartsThrown: 1,
      totalScore: 60,
    },
  ],
  currentVisitHits: [{ segment: 20, modifier: "triple" }],
  currentLeg: 1,
  activePlayerId: 1,
  gamePhase: "playing",
  legWinner: null,
  matchWinner: null,
};

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["http://localhost:3000", true],
  ["https://darts.lukaspanni.de", true],
  [
    "https://darts-counter-git-fix-live-streaming-lukaspannis-projects.vercel.app",
    true,
  ],
  ["https://darts-counter-git-other-lukaspannis-projects.vercel.app", false],
  [
    "https://darts-counter-git-fix-live-streaming-lukaspannis-projects.vercel.app.evil.test",
    false,
  ],
  [
    "http://darts-counter-git-fix-live-streaming-lukaspannis-projects.vercel.app",
    false,
  ],
  ["https://evil.test", false],
  ["null", false],
] as const)(
  "applies exact CORS policy to preflight and game creation from %s",
  async (origin, allowed) => {
    const workerModule = new URL(
      "../../workers/darts-live-stream/src/index.ts",
      import.meta.url,
    ).pathname;
    const { default: worker } = await import(workerModule);
    const env = {
      RATE_LIMITER: {
        idFromName: () => "ip",
        get: () => ({ checkLimit: async () => ({ allowed: true }) }),
      },
      GAME: {
        idFromName: (id: string) => id,
        get: () => ({ init: async () => {} }),
      },
      GAME_REGISTRY: {
        idFromName: () => "registry",
        get: () => ({ registerGame: async () => {} }),
      },
    };
    for (const method of ["OPTIONS", "POST"]) {
      const response = await worker.fetch(
        new Request("https://worker.test/game", {
          method,
          headers: { Origin: origin },
        }),
        env,
        {},
      );
      expect(response.status).toBe(method === "OPTIONS" ? 204 : 201);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        allowed ? origin : null,
      );
      expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
        allowed ? "GET, POST, OPTIONS" : null,
      );
      if (allowed) expect(response.headers.get("Vary")).toBe("Origin");
    }
  },
);

it("routes a host and viewers through the worker, broadcasts and syncs the latest snapshot", async () => {
  // Keep the worker's Cloudflare runtime types separate from the DOM tsconfig.
  const workerModule = new URL(
    "../../workers/darts-live-stream/src/index.ts",
    import.meta.url,
  ).pathname;
  const { default: worker, Game } = await import(workerModule);
  const NativeResponse = Response;
  class CFResponse {
    status!: number;
    statusText = "";
    headers!: Headers;
    body: unknown = null;
    webSocket: unknown;
    constructor(
      body: unknown,
      init: ResponseInit & { webSocket?: unknown } = {},
    ) {
      if (init.status !== 101)
        return new NativeResponse(
          body as BodyInit | null,
          init,
        ) as unknown as CFResponse;
      this.status = 101;
      this.headers = new Headers(init.headers);
      this.webSocket = init.webSocket;
    }
  }
  vi.stubGlobal("Response", CFResponse);
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = new Socket();
      1 = new Socket();
    },
  );
  const sockets: Socket[] = [];
  const storage = new Map<string, unknown>();
  const ctx = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => {
        storage.set(key, structuredClone(value));
      },
    },
    getWebSockets: () => sockets,
    acceptWebSocket: (socket: Socket) => sockets.push(socket),
  };
  const game = new Game(ctx as never, {} as never);
  await game.init("secret");
  let forwardedUrl = "";
  const env = {
    GAME: {
      idFromName: (id: string) => id,
      get: () => ({
        fetch: (request: Request) => {
          forwardedUrl = request.url;
          return game.fetch(request);
        },
      }),
    },
  };
  const invalidPost = await worker.fetch(
    new Request(`https://worker.test/game/${metadata.gameId}`, { method: "POST" }),
    env as never,
    {} as never,
  );
  expect(invalidPost.status).toBe(400);
  const connect = (query: string) =>
    worker.fetch(
      new Request(`https://worker.test/game/${metadata.gameId}/?${query}`, {
        headers: { Upgrade: "websocket", Origin: "http://localhost:3000" },
      }),
      env as never,
      {} as never,
    );
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const hostResponse = await connect(
    `sessionId=${sessionId}&hostSecret=secret`,
  );
  expect(hostResponse.status).toBe(101);
  expect((hostResponse as unknown as CFResponse).webSocket).toBeTruthy();
  expect(forwardedUrl).not.toContain("secret");
  const viewerResponse = await connect(`sessionId=${sessionId}`);
  expect(viewerResponse.status).toBe(101);
  const [host, viewer] = sockets as [Socket, Socket];
  await game.webSocketMessage(
    host as never,
    JSON.stringify({ type: "gameUpdate", metadata }),
  );
  expect(viewer.messages).toEqual([
    { type: "broadcast", event: { type: "gameUpdate", metadata } },
  ]);
  expect(
    snapshotFromServerEvent(serverEventSchema.parse(viewer.messages[0])),
  ).toEqual(metadata);
  expect(
    visitHits([
      { score: 60, modifier: "triple" },
      { score: 50, modifier: "double" },
    ]),
  ).toEqual([
    { segment: 20, modifier: "triple" },
    { segment: 25, modifier: "double" },
  ]);
  const score = {
    type: "score",
    playerId: 1,
    score: 60,
    modifier: "triple",
    segment: 20,
    newScore: 441,
    validatedScore: 60,
    isLegWin: false,
    isBust: false,
    currentVisitTotal: 60,
  };
  await game.webSocketMessage(host as never, JSON.stringify(score));
  expect(
    snapshotFromServerEvent(serverEventSchema.parse(viewer.messages[1])),
  ).toBeNull();
  const afterUndo = {
    ...metadata,
    players: [
      { ...metadata.players[0], score: 501, dartsThrown: 0, totalScore: 0 },
    ],
    currentVisitHits: [],
  };
  await game.webSocketMessage(
    host as never,
    JSON.stringify({ type: "gameUpdate", metadata: afterUndo }),
  );
  expect(
    snapshotFromServerEvent(serverEventSchema.parse(viewer.messages[2])),
  ).toEqual(afterUndo);
  await game.webSocketMessage(
    host as never,
    JSON.stringify({ type: "heartbeat", timestamp: 1 }),
  );
  expect(viewer.messages).toHaveLength(3);
  await game.webSocketMessage(
    viewer as never,
    JSON.stringify({ type: "gameUpdate", metadata }),
  );
  expect(viewer.messages.at(-1)).toEqual({
    type: "error",
    message: "Only hosts can send events",
  });
  await connect("sessionId=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  expect(sockets[2]!.messages).toEqual([{ type: "sync", metadata: afterUndo }]);
  expect(
    snapshotFromServerEvent(serverEventSchema.parse(sockets[2]!.messages[0])),
  ).toEqual(afterUndo);
  // Hibernation restores attachments and persisted metadata for reconnecting viewers.
  const restored = new Game(ctx as never, {} as never);
  const lateRequest = new Request("https://worker.test/", {
    headers: { "X-DO-Session-Id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
  });
  expect((await restored.fetch(lateRequest)).status).toBe(101);
  expect(sockets[3]!.messages).toEqual([{ type: "sync", metadata: afterUndo }]);
  expect(
    (await connect(`sessionId=${sessionId}&hostSecret=wrong`)).status,
  ).toBe(403);
});
