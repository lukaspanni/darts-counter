import { describe, expect, it } from "vitest";
import { createGameStore } from "./store";
import type { PendingGameSnapshot } from "./schemas";
import {
  clearPendingGameForMatchFromStorage,
  clearPendingGameFromStorage,
  createPendingGameSnapshot,
  loadPendingGame,
  loadPendingGameRecoveries,
  PENDING_GAME_STORAGE_KEY,
  savePendingGameSafely,
  savePendingGameToStorage,
  type PendingGameVersion,
} from "./pending-game-storage";
import { PENDING_GAME_LOCK_UNAVAILABLE_MESSAGE } from "./pending-game-lock";
import type { PendingGameLock } from "./pending-game-lock";
import { subscribeToPendingGame } from "./pending-game-subscription";

class MemoryStorage {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

function createSerialLock(): PendingGameLock {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(operation: () => T | Promise<T>) => {
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = tail;
    tail = previous.then(() => turn);
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  };
}

function createWriter(
  storage: MemoryStorage,
  lock = createSerialLock(),
  initialVersion: PendingGameVersion = { revision: 0, epoch: null },
) {
  let version = initialVersion;
  let queue: Promise<void> = Promise.resolve();
  const save = (snapshot: PendingGameSnapshot) => {
    const result = queue.then(async () => {
      const saved = await savePendingGameToStorage(
        storage,
        snapshot,
        version,
        lock,
      );
      if (saved.ok) {
        version = {
          revision: saved.result.revision,
          epoch: saved.result.epoch,
        };
      }
      return saved;
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  return { save, flush: () => queue };
}

function createSnapshot(): PendingGameSnapshot {
  const store = createGameStore();
  store.getState().setPlayers([{ name: "Alice" }, { name: "Bob" }]);
  store.getState().startGame();
  store.getState().handleDartThrow(60, "triple");

  const snapshot = createPendingGameSnapshot(store.getState());
  if (!snapshot) throw new Error("Expected active match snapshot");
  return snapshot;
}

function expectValidGame(storage: MemoryStorage) {
  const loaded = loadPendingGame(storage);
  expect(loaded.status).toBe("valid");
  if (loaded.status !== "valid") throw new Error("Expected saved game");
  return loaded;
}

describe("unfinished game recovery", () => {
  it("persists a newly started match before the first dart", async () => {
    const storage = new MemoryStorage();
    const store = createGameStore();
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().setPlayers([{ name: "Alice" }]);
    store.getState().startGame();
    await writer.flush();

    const saved = expectValidGame(storage);
    expect(saved.version.revision).toBe(1);
    expect(saved.pendingGame.snapshot).toMatchObject({
      matchId: store.getState().matchId,
      gameSettings: { startingScore: 501 },
      currentVisitScores: [],
      currentVisitDarts: [],
      currentVisitAggregate: null,
      players: [{ name: "Alice", score: 501, dartsThrown: 0 }],
    });

    unsubscribe();
  });

  it("saves on the first dart and restores the in-progress visit", async () => {
    const storage = new MemoryStorage();
    const store = createGameStore();
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().setPlayers([{ name: "Alice" }, { name: "Bob" }]);
    store.getState().startGame();
    store.getState().handleDartThrow(60, "triple");
    await writer.flush();

    const loaded = expectValidGame(storage);
    expect(loaded.pendingGame.snapshot.currentVisitDarts).toHaveLength(1);
    expect(loaded.pendingGame.snapshot.currentVisitScores).toEqual([60]);
    expect(loaded.pendingGame.snapshot.players[0]?.score).toBe(441);
    expect(loaded.pendingGame.snapshot.historyLegs[0]?.visits).toHaveLength(0);

    const restoredStore = createGameStore();
    restoredStore.getState().restorePendingGame(loaded.pendingGame.snapshot);
    expect(restoredStore.getState()).toMatchObject({
      gamePhase: "playing",
      activePlayerId: 1,
      currentVisitScores: [60],
      currentVisitDarts: [
        { score: 60, modifier: "triple", validatedScore: 60 },
      ],
      players: [
        { name: "Alice", score: 441 },
        { name: "Bob", score: 501 },
      ],
    });

    unsubscribe();
  });

  it("keeps the active match resumable after Undoing its first dart", async () => {
    const storage = new MemoryStorage();
    const store = createGameStore();
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().setPlayers([{ name: "Alice" }]);
    store.getState().startGame();
    store.getState().handleDartThrow(20, "single");
    await writer.flush();
    const afterDart = expectValidGame(storage);
    expect(afterDart.pendingGame.snapshot.players[0]?.score).toBe(481);

    expect(store.getState().handleUndoThrow()).toMatchObject({
      success: true,
      scope: "dart",
    });
    await writer.flush();

    const afterUndo = expectValidGame(storage);
    expect(afterUndo.version.revision).toBe(afterDart.version.revision + 1);
    expect(afterUndo.pendingGame.snapshot).toMatchObject({
      matchId: store.getState().matchId,
      currentVisitScores: [],
      currentVisitDarts: [],
      currentVisitAggregate: null,
      players: [{ score: 501, dartsThrown: 0, totalScore: 0 }],
    });

    unsubscribe();
  });

  it("does not turn an unchanged resume into a newer conflicting save", async () => {
    const storage = new MemoryStorage();
    const lock = createSerialLock();
    const source = createGameStore();
    const sourceWriter = createWriter(storage, lock);
    const unsubscribeSource = subscribeToPendingGame(source, sourceWriter.save);

    source.getState().setPlayers([{ name: "Alice" }]);
    source.getState().startGame();
    source.getState().handleDartThrow(20, "single");
    await sourceWriter.flush();

    const original = expectValidGame(storage);
    const savedBeforeResume = {
      ...original.pendingGame,
      snapshot: {
        ...original.pendingGame.snapshot,
        date: new Date(1_000).toISOString(),
        matchStartTime: 1_000,
        visitStartTime: 2_000,
      },
    };
    storage.setItem(
      PENDING_GAME_STORAGE_KEY,
      JSON.stringify(savedBeforeResume),
    );
    const resumable = expectValidGame(storage);
    const rawBeforeResume = storage.getItem(PENDING_GAME_STORAGE_KEY);

    let resumeVersion = resumable.version;
    let resumeQueue: Promise<void> = Promise.resolve();
    let resumeOutcome: Awaited<
      ReturnType<typeof savePendingGameSafely>
    > | null = null;
    const saveResumeSnapshot = (snapshot: PendingGameSnapshot) => {
      const result = resumeQueue.then(async () => {
        resumeOutcome = await savePendingGameSafely(
          storage,
          snapshot,
          resumeVersion,
          "resumed-tab",
          lock,
        );
        if (resumeOutcome.status === "saved") {
          resumeVersion = {
            revision: resumeOutcome.pendingGame.revision,
            epoch: resumeOutcome.pendingGame.epoch,
          };
        }
        return resumeOutcome;
      });
      resumeQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };

    const resumedStore = createGameStore();
    const unsubscribeResume = subscribeToPendingGame(
      resumedStore,
      saveResumeSnapshot,
    );
    resumedStore.getState().restorePendingGame(resumable.pendingGame.snapshot);
    const inMemorySnapshot = createPendingGameSnapshot(resumedStore.getState());
    expect(inMemorySnapshot?.matchStartTime).not.toBe(
      resumable.pendingGame.snapshot.matchStartTime,
    );
    await resumeQueue;

    expect(resumeOutcome).toMatchObject({
      status: "saved",
      pendingGame: { revision: resumable.version.revision },
    });
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(rawBeforeResume);
    expect(loadPendingGameRecoveries(storage)).toEqual([]);

    resumedStore.getState().handleDartThrow(20, "single");
    await resumeQueue;
    const afterRealProgress = expectValidGame(storage);
    expect(afterRealProgress.version.revision).toBe(
      resumable.version.revision + 1,
    );
    expect(afterRealProgress.pendingGame.snapshot.players[0]?.score).toBe(461);
    expect(loadPendingGameRecoveries(storage)).toEqual([]);

    unsubscribeResume();
    unsubscribeSource();
  });

  it("persists and restores an aggregate visit entry", async () => {
    const storage = new MemoryStorage();
    const store = createGameStore();
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().setPlayers([{ name: "Alice" }, { name: "Bob" }]);
    store.getState().startGame();
    expect(store.getState().handleVisitTotal(100, 3)).toMatchObject({
      accepted: true,
      isBust: false,
    });
    await writer.flush();

    const loaded = expectValidGame(storage);
    expect(loaded.pendingGame.snapshot.currentVisitAggregate).toEqual({
      enteredScore: 100,
      dartCount: 3,
      validatedScore: 100,
      isBust: false,
    });

    const restoredStore = createGameStore();
    restoredStore.getState().restorePendingGame(loaded.pendingGame.snapshot);
    expect(restoredStore.getState()).toMatchObject({
      gamePhase: "playing",
      activePlayerId: 1,
      currentVisitAggregate: {
        enteredScore: 100,
        dartCount: 3,
        validatedScore: 100,
        isBust: false,
      },
      players: [
        { name: "Alice", score: 401, dartsThrown: 3, totalScore: 100 },
        { name: "Bob", score: 501, dartsThrown: 0, totalScore: 0 },
      ],
    });

    unsubscribe();
  });

  it("persists a zero-dart match after aggregate Undo and can resume it again", async () => {
    const storage = new MemoryStorage();
    const lock = createSerialLock();
    const sourceStore = createGameStore();
    const sourceWriter = createWriter(storage, lock);
    const unsubscribeSource = subscribeToPendingGame(
      sourceStore,
      sourceWriter.save,
    );
    sourceStore.getState().setPlayers([{ name: "Alice" }]);
    sourceStore.getState().startGame();
    sourceStore.getState().handleVisitTotal(100, 3);
    await sourceWriter.flush();

    const savedAggregate = expectValidGame(storage);
    expect(savedAggregate.pendingGame.snapshot.players[0]?.score).toBe(401);
    expect(
      savedAggregate.pendingGame.snapshot.currentVisitAggregate,
    ).not.toBeNull();

    const resumedStore = createGameStore();
    const resumedWriter = createWriter(storage, lock, savedAggregate.version);
    const unsubscribeResume = subscribeToPendingGame(
      resumedStore,
      resumedWriter.save,
    );
    resumedStore
      .getState()
      .restorePendingGame(savedAggregate.pendingGame.snapshot);
    await resumedWriter.flush();

    expect(resumedStore.getState().handleUndoThrow()).toMatchObject({
      success: true,
      wasAggregate: true,
      scope: "visit",
    });
    await resumedWriter.flush();

    const afterUndo = expectValidGame(storage);
    expect(afterUndo.version.revision).toBe(
      savedAggregate.version.revision + 1,
    );
    expect(afterUndo.pendingGame.snapshot).toMatchObject({
      matchId: savedAggregate.pendingGame.snapshot.matchId,
      currentVisitAggregate: null,
      currentVisitDarts: [],
      currentVisitScores: [],
      players: [{ score: 501, dartsThrown: 0, totalScore: 0 }],
    });

    const restartedStore = createGameStore();
    restartedStore
      .getState()
      .restorePendingGame(afterUndo.pendingGame.snapshot);
    expect(restartedStore.getState()).toMatchObject({
      gamePhase: "playing",
      matchId: savedAggregate.pendingGame.snapshot.matchId,
      gameSettings: savedAggregate.pendingGame.snapshot.gameSettings,
      currentVisitAggregate: null,
      currentVisitDarts: [],
      players: [{ name: "Alice", score: 501, dartsThrown: 0 }],
    });
    expect(restartedStore.getState().canUndo()).toBe(false);

    unsubscribeResume();
    unsubscribeSource();
  });

  it("round-trips score history across multiple visits in one leg", async () => {
    const storage = new MemoryStorage();
    const store = createGameStore();
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().setPlayers([{ name: "Alice" }]);
    store.getState().startGame();
    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single");
    store.getState().handleDartThrow(20, "single");
    store.getState().finishVisit();
    store.getState().handleDartThrow(20, "single");
    await writer.flush();

    const serialized = storage.getItem(PENDING_GAME_STORAGE_KEY);
    expect(serialized).not.toBeNull();
    const loaded = expectValidGame(storage);
    expect(loaded.pendingGame.snapshot.players[0]?.scoreHistory[0]).toEqual([
      20, 20, 20, 20,
    ]);
    expect(loaded.pendingGame.snapshot.historyLegs[0]?.visits).toHaveLength(1);

    const restoredStore = createGameStore();
    restoredStore.getState().restorePendingGame(loaded.pendingGame.snapshot);
    expect(restoredStore.getState().players[0]?.scoreHistory[0]).toEqual([
      20, 20, 20, 20,
    ]);
    expect(restoredStore.getState().players[0]?.score).toBe(421);

    unsubscribe();
  });

  it("keeps unreadable bytes until an exact explicit discard", async () => {
    const storage = new MemoryStorage();
    const original = '{"status":"pending","snapshot":{"partial":true}}';
    storage.setItem(PENDING_GAME_STORAGE_KEY, original);

    const unreadable = loadPendingGame(storage);
    expect(unreadable.status).toBe("unreadable");
    if (unreadable.status !== "unreadable")
      throw new Error("Expected invalid data");

    const failedSave = await savePendingGameToStorage(
      storage,
      createSnapshot(),
      { revision: 0, epoch: null },
      createSerialLock(),
    );
    expect(failedSave.ok).toBe(false);
    const changedRecordClear = await clearPendingGameForMatchFromStorage(
      storage,
      createSnapshot().matchId,
      { revision: 0, epoch: null },
      createSerialLock(),
    );
    expect(changedRecordClear.ok).toBe(false);
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);

    const cleared = await clearPendingGameFromStorage(
      storage,
      { kind: "unreadable", raw: unreadable.raw },
      createSerialLock(),
    );
    expect(cleared.ok).toBe(true);
    expect(loadPendingGame(storage).status).toBe("empty");
  });

  it("loads legacy pending records at revision zero and upgrades on next save", async () => {
    const storage = new MemoryStorage();
    const snapshot = createSnapshot();
    storage.setItem(
      PENDING_GAME_STORAGE_KEY,
      JSON.stringify({ status: "pending", snapshot }),
    );

    const loaded = expectValidGame(storage);
    expect(loaded.version).toEqual({ revision: 0, epoch: null });
    const upgraded = await savePendingGameToStorage(
      storage,
      snapshot,
      loaded.version,
      createSerialLock(),
    );
    expect(upgraded.ok).toBe(true);
    if (!upgraded.ok) throw new Error("Expected legacy record upgrade");
    expect(upgraded.result.revision).toBe(1);
  });

  it("does not clear another match on progress-free or game-over transitions", async () => {
    const storage = new MemoryStorage();
    const initial = { revision: 0, epoch: null };
    const existing = createSnapshot();
    const firstSave = await savePendingGameToStorage(
      storage,
      existing,
      initial,
      createSerialLock(),
    );
    expect(firstSave.ok).toBe(true);
    const original = storage.getItem(PENDING_GAME_STORAGE_KEY);

    const store = createGameStore();
    store.getState().setGameSettings({
      startingScore: 2,
      outMode: "single",
      gameMode: "firstTo",
      targetLegs: 1,
      checkoutAssist: false,
    });
    store.getState().setPlayers([{ name: "Charlie" }]);
    const writer = createWriter(storage);
    const unsubscribe = subscribeToPendingGame(store, writer.save);

    store.getState().startGame();
    await writer.flush();
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);
    store.getState().handleDartThrow(2, "single");
    await writer.flush();
    expect(store.getState().gamePhase).toBe("gameOver");
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);

    unsubscribe();
  });

  it("rejects stale same-match writes and preserves a separate recovery copy", async () => {
    const storage = new MemoryStorage();
    const lock = createSerialLock();
    const baseStore = createGameStore();
    baseStore.getState().setPlayers([{ name: "Alice" }, { name: "Bob" }]);
    baseStore.getState().startGame();
    baseStore.getState().handleDartThrow(60, "triple");
    baseStore.getState().handleDartThrow(40, "single");
    const base = createPendingGameSnapshot(baseStore.getState());
    if (!base) throw new Error("Expected active match snapshot");

    const tabA = createGameStore();
    tabA.getState().restorePendingGame(base);
    tabA.getState().handleDartThrow(20, "single");
    const staleSnapshot = createPendingGameSnapshot(tabA.getState());
    if (!staleSnapshot) throw new Error("Expected stale tab snapshot");

    const tabB = createGameStore();
    tabB.getState().restorePendingGame(base);
    tabB.getState().handleDartThrow(60, "triple");
    const newerSnapshot = createPendingGameSnapshot(tabB.getState());
    if (!newerSnapshot) throw new Error("Expected newer tab snapshot");

    expect(base.players[0]?.score).toBe(401);
    expect(newerSnapshot.players[0]?.score).toBe(341);
    expect(staleSnapshot.players[0]?.score).toBe(381);
    const baseSave = await savePendingGameToStorage(
      storage,
      base,
      { revision: 0, epoch: null },
      lock,
    );
    expect(baseSave.ok).toBe(true);
    if (!baseSave.ok) throw new Error("Expected shared starting save");
    const staleVersion = {
      revision: baseSave.result.revision,
      epoch: baseSave.result.epoch,
    };

    const [firstWrite, staleWrite] = await Promise.all([
      savePendingGameSafely(
        storage,
        newerSnapshot,
        staleVersion,
        "newer-tab-session",
        lock,
      ),
      savePendingGameSafely(
        storage,
        staleSnapshot,
        staleVersion,
        "stale-tab-session",
        lock,
      ),
    ]);
    expect(firstWrite.status).toBe("saved");
    expect(staleWrite.status).toBe("recovered");
    if (staleWrite.status !== "recovered")
      throw new Error("Expected stale write recovery");
    expect(staleWrite.error.message).toContain("changed in another tab");
    const stored = expectValidGame(storage);
    expect(stored.pendingGame.snapshot.players[0]?.score).toBe(341);
    const recoveries = loadPendingGameRecoveries(storage);
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]?.id).toBe("stale-tab-session");
    expect(recoveries[0]?.snapshot.players[0]?.score).toBe(
      staleSnapshot.players[0]?.score,
    );
  });

  it("rejects stale clears and prevents stale writes from resurrecting a reset game", async () => {
    const storage = new MemoryStorage();
    const lock = createSerialLock();
    const staleSnapshot = createSnapshot();
    const initialVersion = { revision: 0, epoch: null };
    const initialSave = await savePendingGameToStorage(
      storage,
      staleSnapshot,
      initialVersion,
      lock,
    );
    expect(initialSave.ok).toBe(true);
    if (!initialSave.ok) throw new Error("Expected initial save");
    const versionAfterFirstSave = {
      revision: initialSave.result.revision,
      epoch: initialSave.result.epoch,
    };

    const newerSnapshot = {
      ...staleSnapshot,
      players: staleSnapshot.players.map((player, index) =>
        index === 0 ? { ...player, score: player.score - 20 } : player,
      ),
    };
    const newerSave = await savePendingGameToStorage(
      storage,
      newerSnapshot,
      versionAfterFirstSave,
      lock,
    );
    expect(newerSave.ok).toBe(true);
    if (!newerSave.ok) throw new Error("Expected newer save");

    const staleClear = await clearPendingGameForMatchFromStorage(
      storage,
      staleSnapshot.matchId,
      versionAfterFirstSave,
      lock,
    );
    expect(staleClear.ok).toBe(false);
    expect(expectValidGame(storage).pendingGame.snapshot).toEqual(
      newerSnapshot,
    );

    const versionAfterNewerSave = {
      revision: newerSave.result.revision,
      epoch: newerSave.result.epoch,
    };
    const reset = await clearPendingGameForMatchFromStorage(
      storage,
      staleSnapshot.matchId,
      versionAfterNewerSave,
      lock,
    );
    expect(reset.ok).toBe(true);
    if (!reset.ok) throw new Error("Expected guarded reset");

    const staleResurrection = await savePendingGameToStorage(
      storage,
      staleSnapshot,
      versionAfterFirstSave,
      lock,
    );
    expect(staleResurrection.ok).toBe(false);
    const afterReset = loadPendingGame(storage);
    expect(afterReset.status).toBe("empty");
    if (afterReset.status !== "empty")
      throw new Error("Expected reset tombstone");
    expect(afterReset.version).toEqual(reset.result);
  });

  it("fails closed without Web Locks and keeps the existing save plus recovery", async () => {
    const storage = new MemoryStorage();
    const lockUnavailable: PendingGameLock = async () => {
      throw new Error(PENDING_GAME_LOCK_UNAVAILABLE_MESSAGE);
    };
    const initial = createSnapshot();
    const initialSave = await savePendingGameToStorage(
      storage,
      initial,
      { revision: 0, epoch: null },
      createSerialLock(),
    );
    expect(initialSave.ok).toBe(true);
    if (!initialSave.ok) throw new Error("Expected initial save");
    const original = storage.getItem(PENDING_GAME_STORAGE_KEY);
    const localVersion = {
      ...initial,
      players: initial.players.map((player, index) =>
        index === 0 ? { ...player, score: player.score - 20 } : player,
      ),
    };

    const failedWrite = await savePendingGameSafely(
      storage,
      localVersion,
      {
        revision: initialSave.result.revision,
        epoch: initialSave.result.epoch,
      },
      "no-lock-tab",
      lockUnavailable,
    );
    expect(failedWrite.status).toBe("recovered");

    const failedClear = await clearPendingGameForMatchFromStorage(
      storage,
      initial.matchId,
      {
        revision: initialSave.result.revision,
        epoch: initialSave.result.epoch,
      },
      lockUnavailable,
    );
    expect(failedClear.ok).toBe(false);
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);
    expect(loadPendingGameRecoveries(storage)).toHaveLength(1);
  });

  it("reports storage write and discard verification failures", async () => {
    const storage = new MemoryStorage();
    const snapshot = createSnapshot();
    const initial = await savePendingGameToStorage(
      storage,
      snapshot,
      { revision: 0, epoch: null },
      createSerialLock(),
    );
    expect(initial.ok).toBe(true);
    if (!initial.ok) throw new Error("Expected initial save");
    const original = storage.getItem(PENDING_GAME_STORAGE_KEY);
    const blockedStorage = {
      length: storage.length,
      key: storage.key.bind(storage),
      getItem: storage.getItem.bind(storage),
      removeItem: storage.removeItem.bind(storage),
      setItem: () => {
        throw new Error("Storage is full");
      },
    };
    const blockedVersion = {
      revision: initial.result.revision,
      epoch: initial.result.epoch,
    };
    const changedSnapshot = {
      ...snapshot,
      gameSettings: {
        ...snapshot.gameSettings,
        checkoutAssist: !snapshot.gameSettings.checkoutAssist,
      },
    };

    expect(
      (
        await savePendingGameToStorage(
          blockedStorage,
          changedSnapshot,
          blockedVersion,
          createSerialLock(),
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await clearPendingGameForMatchFromStorage(
          blockedStorage,
          snapshot.matchId,
          blockedVersion,
          createSerialLock(),
        )
      ).ok,
    ).toBe(false);
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);
  });

  it("does not claim success when storage silently ignores a write", async () => {
    const storage = new MemoryStorage();
    const snapshot = createSnapshot();
    const initial = await savePendingGameToStorage(
      storage,
      snapshot,
      { revision: 0, epoch: null },
      createSerialLock(),
    );
    expect(initial.ok).toBe(true);
    if (!initial.ok) throw new Error("Expected initial save");
    const original = storage.getItem(PENDING_GAME_STORAGE_KEY);
    const noOpStorage = {
      length: storage.length,
      key: storage.key.bind(storage),
      getItem: storage.getItem.bind(storage),
      removeItem: storage.removeItem.bind(storage),
      setItem: () => undefined,
    };
    const version = {
      revision: initial.result.revision,
      epoch: initial.result.epoch,
    };
    const changedSnapshot = {
      ...snapshot,
      gameSettings: {
        ...snapshot.gameSettings,
        checkoutAssist: !snapshot.gameSettings.checkoutAssist,
      },
    };

    expect(
      (
        await savePendingGameToStorage(
          noOpStorage,
          changedSnapshot,
          version,
          createSerialLock(),
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await clearPendingGameFromStorage(
          noOpStorage,
          { kind: "pending", matchId: snapshot.matchId, version },
          createSerialLock(),
        )
      ).ok,
    ).toBe(false);
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(original);
  });
});
