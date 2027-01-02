import { describe, expect, it } from "vitest";

import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  canReplaceBackupDuringGame,
  createLocalDataBackup,
  importLocalDataBackup,
  MAX_BACKUP_BYTES,
  parseLocalDataBackup,
  type LocalDataBackup,
} from "../src/lib/data-backup";
import {
  GAME_HISTORY_STORAGE_KEY,
  PRACTICE_HISTORY_STORAGE_KEY,
  UI_SETTINGS_STORAGE_KEY,
} from "../src/lib/storage-keys";
import type {
  GameHistory,
  PendingGame,
  PendingGameRecord,
  PendingGameSnapshot,
  PracticeSession,
} from "../src/lib/schemas";
import {
  createPendingGameSnapshot,
  loadPendingGame,
  PENDING_GAME_STORAGE_KEY,
  savePendingGameSafely,
} from "../src/lib/pending-game-storage";
import { createGameStore } from "../src/lib/store";

class MemoryStorage {
  values = new Map<string, string>();
  failOnceOnKey: string | null = null;

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    if (this.failOnceOnKey === key) {
      this.failOnceOnKey = null;
      throw new Error("quota exceeded");
    }
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

function game(id: string): GameHistory {
  return {
    id,
    date: "2026-04-06T12:00:00.000Z",
    players: [{ id: 1, name: "Alice", legsWon: 1 }],
    winner: "Alice",
    gameMode: "501 single out",
    legsPlayed: 1,
    settings: {
      startingScore: 501,
      outMode: "single",
      gameMode: "bestOf",
      totalLegs: 1,
      checkoutAssist: false,
    },
    legs: [{ legNumber: 1, winnerPlayerId: 1, visits: [] }],
  };
}

function practice(id: string): PracticeSession {
  return {
    id,
    date: "2026-04-06T12:00:00.000Z",
    playerName: "Alice",
    mode: "cricket",
    durationMs: 1200,
    dartsThrown: 3,
    result: {},
  };
}

function runWithoutBrowserLock<T>(operation: () => T | Promise<T>): Promise<T> {
  return Promise.resolve().then(operation);
}

function importBackup(
  storage: MemoryStorage,
  data: LocalDataBackup,
  mode: "merge" | "replace",
) {
  return importLocalDataBackup(storage, data, mode, runWithoutBrowserLock);
}

function pendingMatch(matchId: string): PendingGame {
  return {
    status: "pending",
    revision: 0,
    epoch: null,
    snapshot: {
      matchId,
      date: "2026-04-06T12:00:00.000Z",
      players: [
        {
          id: 1,
          name: "Alice",
          score: 501,
          legsWon: 0,
          dartsThrown: 0,
          totalScore: 0,
          scoreHistory: [[]],
        },
      ],
      activePlayerId: 1,
      gameSettings: {
        startingScore: 501,
        outMode: "double",
        gameMode: "bestOf",
        totalLegs: 3,
        checkoutAssist: false,
      },
      currentLeg: 1,
      currentVisitScores: [],
      currentVisitDarts: [],
      currentVisitAggregate: null,
      historyLegs: [{ legNumber: 1, winnerPlayerId: null, visits: [] }],
    },
  };
}

function backup(
  gameHistory: GameHistory[] = [],
  practiceHistory: PracticeSession[] = [],
  pendingGame: PendingGame | null = null,
): LocalDataBackup {
  return parseLocalDataBackup(
    JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2026-04-06T12:00:00.000Z",
      data: {
        gameHistory,
        practiceHistory,
        uiSettings: { enhancedView: false, visualGimmicks: true },
        pendingGame,
      },
    }),
  );
}

describe("local data backup", () => {
  it("allows replace only from the setup phase", () => {
    expect(canReplaceBackupDuringGame("setup")).toBe(true);
    expect(canReplaceBackupDuringGame("preGame")).toBe(false);
    expect(canReplaceBackupDuringGame("playing")).toBe(false);
    expect(canReplaceBackupDuringGame("gameOver")).toBe(false);
  });

  it("exports and validates all supported local data without analytics keys", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      GAME_HISTORY_STORAGE_KEY,
      JSON.stringify([game("550e8400-e29b-41d4-a716-446655440001")]),
    );
    storage.setItem(
      PRACTICE_HISTORY_STORAGE_KEY,
      JSON.stringify([practice("550e8400-e29b-41d4-a716-446655440011")]),
    );
    storage.setItem(
      UI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ enhancedView: false, visualGimmicks: true }),
    );
    storage.setItem(
      PENDING_GAME_STORAGE_KEY,
      JSON.stringify({
        status: "pending",
        snapshot: {
          matchId: "saved-match",
          date: "2026-04-06T12:00:00.000Z",
          players: [],
          activePlayerId: 1,
          gameSettings: {
            startingScore: 501,
            outMode: "single",
            gameMode: "bestOf",
            totalLegs: 3,
            checkoutAssist: false,
          },
          currentLeg: 1,
          currentVisitScores: [],
          currentVisitDarts: [],
          historyLegs: [],
        },
      }),
    );
    storage.setItem("posthog", "must-not-be-exported");

    const exported = createLocalDataBackup(storage);
    const imported = parseLocalDataBackup(JSON.stringify(exported));

    expect(imported.data.gameHistory).toHaveLength(1);
    expect(imported.data.practiceHistory).toHaveLength(1);
    expect(imported.data.uiSettings).toEqual({
      enhancedView: false,
      visualGimmicks: true,
    });
    expect(imported.data.pendingGame?.snapshot.matchId).toBe("saved-match");
    expect(JSON.stringify(imported)).not.toContain("posthog");
  });

  it("exports an offline pending-game tombstone as no resumable match", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      PENDING_GAME_STORAGE_KEY,
      JSON.stringify({
        status: "empty",
        revision: 12,
        epoch: "completed-match-epoch",
      }),
    );

    expect(createLocalDataBackup(storage).data.pendingGame).toBeNull();
  });

  it("rejects malformed, unsupported, structurally invalid, and oversized files", () => {
    expect(() => parseLocalDataBackup("{")).toThrow("valid JSON");
    expect(() =>
      parseLocalDataBackup(
        JSON.stringify({ format: BACKUP_FORMAT, version: 99, data: {} }),
      ),
    ).toThrow("supported version: 1");
    expect(() =>
      parseLocalDataBackup(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          exportedAt: "today",
          data: {
            gameHistory: [{ id: "invalid" }],
            practiceHistory: [],
            uiSettings: { enhancedView: true, visualGimmicks: false },
            pendingGame: null,
          },
        }),
      ),
    ).toThrow("supported version: 1");
    expect(() =>
      parseLocalDataBackup(" ".repeat(MAX_BACKUP_BYTES + 1)),
    ).toThrow("10 MB");
  });

  it("does not write an invalid backup passed directly to the importer", async () => {
    const storage = new MemoryStorage();
    storage.setItem(GAME_HISTORY_STORAGE_KEY, "existing value");
    const before = new Map(storage.values);

    await expect(
      importBackup(
        storage,
        { format: BACKUP_FORMAT, version: 99 } as unknown as LocalDataBackup,
        "replace",
      ),
    ).rejects.toThrow("supported version: 1");
    expect(storage.values).toEqual(before);
  });

  it("preserves invalid local history when merge cannot validate it", async () => {
    const storage = new MemoryStorage();
    storage.setItem(GAME_HISTORY_STORAGE_KEY, "malformed existing history");
    storage.setItem(PRACTICE_HISTORY_STORAGE_KEY, "[]");

    await expect(
      importBackup(
        storage,
        backup([game("550e8400-e29b-41d4-a716-446655440061")]),
        "merge",
      ),
    ).rejects.toThrow("cannot be merged safely");
    expect(storage.getItem(GAME_HISTORY_STORAGE_KEY)).toBe(
      "malformed existing history",
    );
    expect(storage.getItem(PRACTICE_HISTORY_STORAGE_KEY)).toBe("[]");
  });

  it("merges new history IDs and leaves local settings and pending match untouched", async () => {
    const storage = new MemoryStorage();
    const existingGame = game("550e8400-e29b-41d4-a716-446655440021");
    const existingPractice = practice("550e8400-e29b-41d4-a716-446655440021");
    const pending = pendingMatch("existing-match");
    storage.setItem(GAME_HISTORY_STORAGE_KEY, JSON.stringify([existingGame]));
    storage.setItem(
      PRACTICE_HISTORY_STORAGE_KEY,
      JSON.stringify([existingPractice]),
    );
    storage.setItem(
      UI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ enhancedView: true, visualGimmicks: false }),
    );
    storage.setItem(PENDING_GAME_STORAGE_KEY, JSON.stringify(pending));

    await importBackup(
      storage,
      backup(
        [existingGame, game("550e8400-e29b-41d4-a716-446655440022")],
        [existingPractice, practice("550e8400-e29b-41d4-a716-446655440022")],
      ),
      "merge",
    );

    expect(
      JSON.parse(storage.getItem(GAME_HISTORY_STORAGE_KEY) ?? "[]").map(
        (item: GameHistory) => item.id,
      ),
    ).toEqual([
      "550e8400-e29b-41d4-a716-446655440021",
      "550e8400-e29b-41d4-a716-446655440022",
    ]);
    expect(
      JSON.parse(storage.getItem(PRACTICE_HISTORY_STORAGE_KEY) ?? "[]"),
    ).toHaveLength(2);
    expect(storage.getItem(UI_SETTINGS_STORAGE_KEY)).toBe(
      JSON.stringify({ enhancedView: true, visualGimmicks: false }),
    );
    expect(storage.getItem(PENDING_GAME_STORAGE_KEY)).toBe(
      JSON.stringify(pending),
    );
  });

  it("replaces app data and tombstones a pending match when backup has none", async () => {
    const storage = new MemoryStorage();
    storage.setItem(
      GAME_HISTORY_STORAGE_KEY,
      JSON.stringify([game("550e8400-e29b-41d4-a716-446655440041")]),
    );
    storage.setItem(
      PRACTICE_HISTORY_STORAGE_KEY,
      JSON.stringify([practice("550e8400-e29b-41d4-a716-446655440031")]),
    );
    const oldPending = pendingMatch("old-match");
    storage.setItem(
      PENDING_GAME_STORAGE_KEY,
      JSON.stringify({ ...oldPending, revision: 7, epoch: "old-epoch" }),
    );

    await importBackup(
      storage,
      backup([game("550e8400-e29b-41d4-a716-446655440042")]),
      "replace",
    );

    expect(
      JSON.parse(storage.getItem(GAME_HISTORY_STORAGE_KEY) ?? "[]").map(
        (item: GameHistory) => item.id,
      ),
    ).toEqual(["550e8400-e29b-41d4-a716-446655440042"]);
    expect(storage.getItem(PRACTICE_HISTORY_STORAGE_KEY)).toBe("[]");
    expect(storage.getItem(UI_SETTINGS_STORAGE_KEY)).toBe(
      JSON.stringify({ enhancedView: false, visualGimmicks: true }),
    );
    const tombstone = loadPendingGame(storage);
    expect(tombstone).toMatchObject({
      status: "empty",
      version: { revision: 8 },
    });
    if (tombstone.status !== "empty") {
      throw new Error("Expected backup replacement to create a tombstone");
    }
    expect(tombstone.version.epoch).not.toBe("old-epoch");
    const staleWrite = await savePendingGameSafely(
      storage,
      oldPending.snapshot,
      { revision: 7, epoch: "old-epoch" },
      "stale-tab",
      runWithoutBrowserLock,
    );
    expect(staleWrite.status).toBe("recovered");
    expect(loadPendingGame(storage)).toMatchObject({ status: "empty" });
  });

  it("fences stale same-match saves after replacing with an undoable pending game", async () => {
    const storage = new MemoryStorage();
    const activeStore = createGameStore();
    activeStore.getState().setPlayers([{ name: "Alice" }]);
    activeStore.getState().startGame();
    activeStore.getState().handleDartThrow(60, "triple");
    const originalSnapshot = createPendingGameSnapshot(activeStore.getState());
    if (!originalSnapshot) throw new Error("Expected an active match");

    const originalRecord: PendingGameRecord = {
      status: "pending",
      snapshot: originalSnapshot,
      revision: 4,
      epoch: "active-epoch",
    };
    storage.setItem(PENDING_GAME_STORAGE_KEY, JSON.stringify(originalRecord));
    activeStore.getState().handleDartThrow(20, "single");
    const staleSnapshot = createPendingGameSnapshot(activeStore.getState());
    if (!staleSnapshot) throw new Error("Expected the active tab snapshot");

    const importedStore = createGameStore();
    importedStore.getState().setPlayers([{ name: "Bob" }]);
    importedStore.getState().startGame();
    importedStore.getState().handleDartThrow(40, "single");
    const importedSnapshot = createPendingGameSnapshot(
      importedStore.getState(),
    );
    if (!importedSnapshot) throw new Error("Expected the imported snapshot");
    importedSnapshot.matchId = originalSnapshot.matchId;

    await importBackup(
      storage,
      backup([], [], {
        status: "pending",
        snapshot: importedSnapshot,
        revision: 2,
        epoch: "backup-epoch",
      }),
      "replace",
    );

    const importedRecord = loadPendingGame(storage);
    expect(importedRecord.status).toBe("valid");
    if (importedRecord.status !== "valid") {
      throw new Error("Expected the imported match to be pending");
    }
    expect(importedRecord.version.revision).toBe(5);
    expect(importedRecord.version.epoch).not.toBe("active-epoch");
    expect(importedRecord.version.epoch).not.toBe("backup-epoch");
    expect(importedRecord.pendingGame.snapshot).toEqual(importedSnapshot);

    const staleWrite = await savePendingGameSafely(
      storage,
      staleSnapshot,
      { revision: 4, epoch: "active-epoch" },
      "stale-same-match-tab",
      runWithoutBrowserLock,
    );
    expect(staleWrite.status).toBe("recovered");
    expect(loadPendingGame(storage)).toMatchObject({
      status: "valid",
      pendingGame: { snapshot: importedSnapshot },
    });

    const restoredStore = createGameStore();
    restoredStore.getState().restorePendingGame(importedSnapshot);
    expect(restoredStore.getState().canUndo()).toBe(true);
    expect(restoredStore.getState().handleUndoThrow()).toMatchObject({
      success: true,
      lastScore: 40,
      scope: "dart",
    });
    expect(restoredStore.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
    });
  });

  it("restores and undoes an aggregate pending visit from a backup", async () => {
    const sourceStore = createGameStore();
    sourceStore.getState().setPlayers([{ name: "Alice" }]);
    sourceStore.getState().startGame();
    expect(sourceStore.getState().handleVisitTotal(100, 3)).toMatchObject({
      accepted: true,
    });
    const snapshot = createPendingGameSnapshot(sourceStore.getState());
    if (!snapshot) throw new Error("Expected an active aggregate match");

    const storage = new MemoryStorage();
    await importBackup(
      storage,
      backup([], [], {
        status: "pending",
        snapshot,
        revision: 0,
        epoch: null,
      }),
      "replace",
    );

    const imported = loadPendingGame(storage);
    expect(imported.status).toBe("valid");
    if (imported.status !== "valid") {
      throw new Error("Expected the aggregate match to be pending");
    }
    expect(imported.pendingGame.snapshot.currentVisitAggregate).toEqual(
      snapshot.currentVisitAggregate,
    );

    const restoredStore = createGameStore();
    restoredStore.getState().restorePendingGame(imported.pendingGame.snapshot);
    expect(restoredStore.getState().handleUndoThrow()).toMatchObject({
      success: true,
      scope: "visit",
      wasAggregate: true,
    });
    expect(restoredStore.getState().players[0]).toMatchObject({
      score: 501,
      totalScore: 0,
      dartsThrown: 0,
    });
  });

  it("restores previous raw values when a multi-key import write fails", async () => {
    const storage = new MemoryStorage();
    storage.setItem(GAME_HISTORY_STORAGE_KEY, "existing game bytes");
    storage.setItem(PRACTICE_HISTORY_STORAGE_KEY, "existing practice bytes");
    storage.setItem(UI_SETTINGS_STORAGE_KEY, "existing settings bytes");
    storage.setItem(PENDING_GAME_STORAGE_KEY, "existing pending bytes");
    storage.failOnceOnKey = PRACTICE_HISTORY_STORAGE_KEY;
    const before = new Map(storage.values);

    await expect(
      importBackup(
        storage,
        backup([game("550e8400-e29b-41d4-a716-446655440051")]),
        "replace",
      ),
    ).rejects.toThrow("previous local data was restored");
    expect(storage.values).toEqual(before);
  });
});
