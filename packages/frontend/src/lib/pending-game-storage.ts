import {
  pendingGameRecordSchema,
  pendingGameRecoverySchema,
  pendingGameSchema,
  pendingGameSnapshotSchema,
  type PendingGame,
  type PendingGameRecord,
  type PendingGameRecovery,
  type PendingGameSnapshot,
} from "./schemas";
import type { Result } from "../types/result";
import { errorResult, okResult } from "../types/result";
import type { GameStore } from "./store";
import {
  PENDING_GAME_RECOVERY_PREFIX,
  withPendingGameLock,
  type PendingGameLock,
} from "./pending-game-lock";

export const PENDING_GAME_STORAGE_KEY = "pending-game-v1";

type StoragePort = Pick<Storage, "getItem" | "setItem">;

export type PendingGameVersion = {
  revision: number;
  epoch: string | null;
};

export function createPendingGameRecordForImport(
  snapshot: PendingGameSnapshot | null,
  currentVersion: PendingGameVersion,
): PendingGameRecord {
  const version = {
    revision: currentVersion.revision + 1,
    epoch: crypto.randomUUID(),
  };
  return snapshot === null
    ? { status: "empty", ...version }
    : { status: "pending", snapshot, ...version };
}

export type PendingGameClearExpectation =
  | {
      kind: "pending";
      matchId: string;
      version: PendingGameVersion;
    }
  | {
      kind: "unreadable";
      raw: string;
    };

export type PendingGameLoad =
  | { status: "empty"; version: PendingGameVersion }
  | { status: "valid"; pendingGame: PendingGame; version: PendingGameVersion }
  | { status: "unreadable"; error: Error; raw: string }
  | { status: "unavailable"; error: Error };

export type PendingGameSaveOutcome =
  | { status: "saved"; pendingGame: PendingGame }
  | {
      status: "recovered";
      recovery: PendingGameRecovery;
      error: Error;
    }
  | { status: "failed"; error: Error };

export function createPendingGameSnapshot(
  state: GameStore,
): PendingGameSnapshot | null {
  if (!state.matchId) return null;

  return {
    matchId: state.matchId,
    date: new Date(state.matchStartTime ?? Date.now()).toISOString(),
    players: state.players,
    activePlayerId: state.activePlayerId,
    gameSettings: state.gameSettings,
    currentLeg: state.currentLeg,
    legWinner: state.legWinner,
    currentVisitScores: state.currentVisitScores,
    currentVisitDarts: state.currentVisitDarts,
    currentVisitAggregate: state.currentVisitAggregate,
    historyLegs: state.historyLegs,
    matchStartTime: state.matchStartTime,
    visitStartTime: state.visitStartTime,
    matchPausedAt: state.matchPausedAt,
  };
}

function samePendingGameState(
  left: PendingGameSnapshot,
  right: PendingGameSnapshot,
): boolean {
  // Resume restarts the clocks; timing-only changes must not create a revision.
  const fingerprint = (snapshot: PendingGameSnapshot) =>
    JSON.stringify([
      snapshot.matchId,
      snapshot.players,
      snapshot.activePlayerId,
      snapshot.gameSettings,
      snapshot.currentLeg,
      snapshot.legWinner ?? null,
      snapshot.currentVisitScores,
      snapshot.currentVisitDarts,
      snapshot.currentVisitAggregate ?? null,
      snapshot.historyLegs,
    ]);
  return fingerprint(left) === fingerprint(right);
}

export function loadPendingGame(storage: StoragePort): PendingGameLoad {
  let rawPendingGame: string | null;
  try {
    rawPendingGame = storage.getItem(PENDING_GAME_STORAGE_KEY);
  } catch (error) {
    return {
      status: "unavailable",
      error:
        error instanceof Error
          ? error
          : new Error("Browser storage is unavailable.", { cause: error }),
    };
  }
  if (rawPendingGame === null) {
    return { status: "empty", version: { revision: 0, epoch: null } };
  }

  try {
    const parsed = pendingGameRecordSchema.safeParse(
      JSON.parse(rawPendingGame),
    );
    if (!parsed.success) {
      return {
        status: "unreadable",
        error: new Error(
          "Saved game data is unreadable and was left untouched.",
        ),
        raw: rawPendingGame,
      };
    }

    const version = {
      revision: parsed.data.revision,
      epoch: parsed.data.epoch,
    };
    return parsed.data.status === "empty"
      ? { status: "empty", version }
      : { status: "valid", pendingGame: parsed.data, version };
  } catch {
    return {
      status: "unreadable",
      error: new Error("Saved game data is unreadable and was left untouched."),
      raw: rawPendingGame,
    };
  }
}

export async function savePendingGameToStorage(
  storage: StoragePort,
  snapshot: PendingGameSnapshot,
  expectedVersion: PendingGameVersion,
  lock: PendingGameLock = withPendingGameLock,
): Promise<Result<PendingGame>> {
  const parsedSnapshot = pendingGameSnapshotSchema.safeParse(snapshot);
  if (!parsedSnapshot.success) {
    return errorResult(
      new Error("Game data could not be validated for saving."),
    );
  }
  try {
    return await lock(() => {
      let rawExistingGame: string | null;
      try {
        rawExistingGame = storage.getItem(PENDING_GAME_STORAGE_KEY);
      } catch (error) {
        return errorResult(error);
      }

      let currentVersion: PendingGameVersion = {
        revision: 0,
        epoch: null,
      };
      let existing: PendingGame | null = null;
      let existingHasVersion = false;
      if (rawExistingGame !== null) {
        let current;
        let rawRecord: unknown;
        try {
          rawRecord = JSON.parse(rawExistingGame);
          current = pendingGameRecordSchema.safeParse(rawRecord);
        } catch {
          return errorResult(
            new Error(
              "An unreadable saved game was kept. Explicitly discard it before starting another game.",
            ),
          );
        }
        if (!current.success) {
          return errorResult(
            new Error(
              "An unreadable saved game was kept. Explicitly discard it before starting another game.",
            ),
          );
        }
        currentVersion = {
          revision: current.data.revision,
          epoch: current.data.epoch,
        };
        if (current.data.status === "pending") {
          existing = current.data;
          existingHasVersion =
            typeof rawRecord === "object" &&
            rawRecord !== null &&
            "revision" in rawRecord &&
            "epoch" in rawRecord;
        }
      }

      if (
        existing &&
        existingHasVersion &&
        existing.snapshot.matchId === parsedSnapshot.data.matchId &&
        samePendingGameState(existing.snapshot, parsedSnapshot.data)
      ) {
        return okResult(existing);
      }

      if (!samePendingGameVersion(currentVersion, expectedVersion)) {
        return errorResult(
          new Error(
            "The saved game changed in another tab. Your version was not written over it.",
          ),
        );
      }
      if (existing && existing.snapshot.matchId !== snapshot.matchId) {
        return errorResult(
          new Error(
            "A different unfinished game is already saved. Explicitly discard it before starting another game.",
          ),
        );
      }

      const pending = pendingGameSchema.safeParse({
        status: "pending",
        snapshot: parsedSnapshot.data,
        revision: currentVersion.revision + 1,
        epoch: currentVersion.epoch,
      });
      if (!pending.success) {
        return errorResult(
          new Error("Game data could not be validated for saving."),
        );
      }
      const serialized = JSON.stringify(pending.data);
      try {
        storage.setItem(PENDING_GAME_STORAGE_KEY, serialized);
        if (storage.getItem(PENDING_GAME_STORAGE_KEY) !== serialized) {
          return errorResult(
            new Error("Saved game write could not be verified."),
          );
        }
      } catch (error) {
        return errorResult(error);
      }
      return okResult(pending.data);
    });
  } catch (error) {
    return errorResult(error);
  }
}

export async function savePendingGameSafely(
  storage: StoragePort,
  snapshot: PendingGameSnapshot,
  expectedVersion: PendingGameVersion,
  recoveryId: string,
  lock: PendingGameLock = withPendingGameLock,
): Promise<PendingGameSaveOutcome> {
  const saved = await savePendingGameToStorage(
    storage,
    snapshot,
    expectedVersion,
    lock,
  );
  if (saved.ok) {
    return { status: "saved", pendingGame: saved.result };
  }

  const recovery = savePendingGameRecovery(
    storage,
    recoveryId,
    expectedVersion,
    snapshot,
  );
  return recovery.ok
    ? { status: "recovered", recovery: recovery.result, error: saved.error }
    : {
        status: "failed",
        error: new Error(`${saved.error.message} ${recovery.error.message}`, {
          cause: saved.error,
        }),
      };
}

export async function clearPendingGameFromStorage(
  storage: StoragePort,
  expected: PendingGameClearExpectation,
  lock: PendingGameLock = withPendingGameLock,
): Promise<Result<PendingGameVersion>> {
  try {
    return await lock(() => {
      let currentRaw: string | null;
      try {
        currentRaw = storage.getItem(PENDING_GAME_STORAGE_KEY);
      } catch (error) {
        return errorResult(error);
      }

      let currentVersion: PendingGameVersion = { revision: 0, epoch: null };
      let currentPending: PendingGame | null = null;
      if (expected.kind === "unreadable") {
        if (currentRaw !== expected.raw) {
          return errorResult(
            new Error(
              "Saved game data changed in another tab and was left untouched.",
            ),
          );
        }
      } else if (currentRaw !== null) {
        let parsed;
        try {
          parsed = pendingGameRecordSchema.safeParse(JSON.parse(currentRaw));
        } catch {
          return errorResult(
            new Error(
              "Saved game data changed or is unreadable; it was left untouched.",
            ),
          );
        }
        if (!parsed.success) {
          return errorResult(
            new Error(
              "Saved game data changed or is unreadable; it was left untouched.",
            ),
          );
        }
        currentVersion = {
          revision: parsed.data.revision,
          epoch: parsed.data.epoch,
        };
        if (parsed.data.status === "pending") currentPending = parsed.data;
        if (!samePendingGameVersion(currentVersion, expected.version)) {
          return errorResult(
            new Error(
              "The saved game changed in another tab and was left untouched.",
            ),
          );
        }
        if (
          currentPending &&
          currentPending.snapshot.matchId !== expected.matchId
        ) {
          return errorResult(
            new Error("A different saved game was left untouched."),
          );
        }
      } else if (
        expected.version.revision !== 0 ||
        expected.version.epoch !== null
      ) {
        return errorResult(
          new Error(
            "The saved game changed in another tab and was left untouched.",
          ),
        );
      }

      const tombstone = {
        status: "empty" as const,
        revision: currentVersion.revision + 1,
        epoch: crypto.randomUUID(),
      };
      const serialized = JSON.stringify(tombstone);
      try {
        storage.setItem(PENDING_GAME_STORAGE_KEY, serialized);
        if (storage.getItem(PENDING_GAME_STORAGE_KEY) !== serialized) {
          return errorResult(
            new Error("Saved game removal could not be verified."),
          );
        }
      } catch (error) {
        return errorResult(error);
      }
      return okResult({
        revision: tombstone.revision,
        epoch: tombstone.epoch,
      });
    });
  } catch (error) {
    return errorResult(error);
  }
}

export async function clearPendingGameForMatchFromStorage(
  storage: StoragePort,
  matchId: string,
  expectedVersion: PendingGameVersion,
  lock: PendingGameLock = withPendingGameLock,
): Promise<Result<PendingGameVersion>> {
  return clearPendingGameFromStorage(
    storage,
    { kind: "pending", matchId, version: expectedVersion },
    lock,
  );
}

export function savePendingGameRecovery(
  storage: StoragePort,
  id: string,
  expectedVersion: PendingGameVersion,
  snapshot: PendingGameSnapshot,
): Result<PendingGameRecovery> {
  const parsed = pendingGameRecoverySchema.safeParse({
    status: "recovery",
    id,
    createdAt: new Date().toISOString(),
    expectedRevision: expectedVersion.revision,
    expectedEpoch: expectedVersion.epoch,
    snapshot,
  });
  if (!parsed.success) {
    return errorResult(
      new Error("The in-memory recovery could not be validated."),
    );
  }

  try {
    const key = `${PENDING_GAME_RECOVERY_PREFIX}${encodeURIComponent(id)}`;
    const serialized = JSON.stringify(parsed.data);
    storage.setItem(key, serialized);
    if (storage.getItem(key) !== serialized) {
      return errorResult(new Error("The recovery copy could not be verified."));
    }
    return okResult(parsed.data);
  } catch (error) {
    return errorResult(error);
  }
}

export function loadPendingGameRecoveries(
  storage: Pick<Storage, "length" | "key" | "getItem">,
): PendingGameRecovery[] {
  const recoveries: PendingGameRecovery[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(PENDING_GAME_RECOVERY_PREFIX)) continue;
      try {
        const raw = storage.getItem(key);
        if (!raw) continue;
        const parsed = pendingGameRecoverySchema.safeParse(JSON.parse(raw));
        if (parsed.success) recoveries.push(parsed.data);
      } catch {
        // Preserve unreadable recovery entries and continue to later copies.
      }
    }
  } catch {
    // Keep any recovery copies already read.
  }
  return recoveries;
}

export function samePendingGameVersion(
  left: PendingGameVersion,
  right: PendingGameVersion,
): boolean {
  return left.revision === right.revision && left.epoch === right.epoch;
}
