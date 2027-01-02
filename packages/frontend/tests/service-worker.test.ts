import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const serviceWorkerSource = readFileSync(
  fileURLToPath(new URL("../public/sw.js", import.meta.url)),
  "utf8",
);

function loadFetchHandler() {
  const listeners = new Map<string, (event: unknown) => void>();
  const cache = {
    match: vi.fn(async () => undefined),
    put: vi.fn(async () => undefined),
  };
  const context = {
    self: {
      location: { origin: "https://darts.test" },
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        listeners.set(type, handler),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn() },
    },
    caches: {
      open: vi.fn(async () => cache),
      keys: vi.fn(async () => []),
      delete: vi.fn(async () => true),
    },
    fetch: vi.fn(
      async () =>
        new Response("<html>app</html>", {
          headers: {
            "Content-Type": "text/html",
            "X-Darts-Offline-Shell": "public",
          },
        }),
    ),
    URL,
    Request,
    Response,
    console: { warn: vi.fn() },
    Set,
    Promise,
    Error,
  };
  runInNewContext(serviceWorkerSource, context);
  return {
    handler: listeners.get("fetch")!,
    cache,
    fetch: context.fetch,
  };
}

function dispatchFetch(
  handler: (event: unknown) => void,
  request: { url: string; mode: string },
) {
  let response: Promise<Response> | undefined;
  handler({
    request,
    respondWith: (value: Promise<Response>) => {
      response = value;
    },
  });
  return response;
}

describe("offline service worker request policy", () => {
  it("handles only the public root navigation and immutable Next assets", async () => {
    const { handler, cache, fetch } = loadFetchHandler();

    const shellResponse = dispatchFetch(handler, {
      url: "https://darts.test/",
      mode: "navigate",
    });
    expect(shellResponse).toBeDefined();
    await shellResponse;
    expect(cache.put).toHaveBeenCalledWith(
      "https://darts.test/",
      expect.any(Response),
    );

    const staticAssetResponse = dispatchFetch(handler, {
      url: "https://darts.test/_next/static/chunks/app.js",
      mode: "cors",
    });
    expect(staticAssetResponse).toBeDefined();
    await staticAssetResponse;

    const appIconResponse = dispatchFetch(handler, {
      url: "https://darts.test/icon.png",
      mode: "no-cors",
    });
    expect(appIconResponse).toBeDefined();
    await appIconResponse;

    expect(
      dispatchFetch(handler, {
        url: "https://darts.test/?live-stream=room-123",
        mode: "navigate",
      }),
    ).toBeUndefined();
    expect(
      dispatchFetch(handler, {
        url: "https://darts.test/_next/data/build/stats.json",
        mode: "cors",
      }),
    ).toBeUndefined();
    expect(
      dispatchFetch(handler, {
        url: "https://darts.test/api/live-stream/room-123",
        mode: "cors",
      }),
    ).toBeUndefined();
    expect(
      dispatchFetch(handler, {
        url: "https://darts.test/",
        mode: "cors",
      }),
    ).toBeUndefined();

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(cache.put).toHaveBeenCalledTimes(3);
  });

  it("does not store root responses unless Next marks them as the public shell", async () => {
    const { handler, cache, fetch } = loadFetchHandler();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("<html>not a shell</html>", {
        headers: { "Content-Type": "text/html" },
      }),
    );

    const response = dispatchFetch(handler, {
      url: "https://darts.test/",
      mode: "navigate",
    });
    await response;
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("keeps online navigation and assets working when Cache Storage is full", async () => {
    const { handler, cache } = loadFetchHandler();
    cache.put.mockRejectedValue(new Error("Quota exceeded"));

    const rootResponse = dispatchFetch(handler, {
      url: "https://darts.test/",
      mode: "navigate",
    });
    await expect(rootResponse).resolves.toBeInstanceOf(Response);

    const assetResponse = dispatchFetch(handler, {
      url: "https://darts.test/_next/static/chunks/app.js",
      mode: "cors",
    });
    await expect(assetResponse).resolves.toBeInstanceOf(Response);
  });
});
