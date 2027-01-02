import { z } from "zod";

import {
  gameHistorySchema,
  pendingGameRecordSchema,
  pendingGameSchema,
  practiceHistorySchema,
  uiSettingsSchema,
  type GameHistory,
  type PracticeSession,
  type UiSettings,
} from "./schemas";
import {
  createPendingGameRecordForImport,
  loadPendingGame,
  PENDING_GAME_STORAGE_KEY,
} from "./pending-game-storage";
import { withPendingGameLock, type PendingGameLock } from "./pending-game-lock";
import {
  GAME_HISTORY_STORAGE_KEY,
  PRACTICE_HISTORY_STORAGE_KEY,
  UI_SETTINGS_STORAGE_KEY,
} from "./storage-keys";

export const BACKUP_FORMAT = "darts-counter-local-backup";
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

const defaultUiSettings: UiSettings = {
  enhancedView: true,
  visualGimmicks: false,
};

const backupDataSchema = z
  .object({
    gameHistory: gameHistorySchema,
    practiceHistory: practiceHistorySchema,
    uiSettings: uiSettingsSchema,
    pendingGame: pendingGameSchema.nullable(),
  })
  .strict();

const backupSchema = z
  .object({
    format: z.literal(BACKUP_FORMAT),
    version: z.literal(BACKUP_VERSION),
    exportedAt: z.string(),
    data: backupDataSchema,
  })
  .strict();

export type LocalDataBackup = z.infer<typeof backupSchema>;
export type BackupImportMode = "merge" | "replace";
export type BackupGamePhase = "setup" | "preGame" | "playing" | "gameOver";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function canReplaceBackupDuringGame(phase: BackupGamePhase): boolean {
  return phase === "setup";
}

function readStoredValue<T>(
  storage: StorageLike,
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
): T {
  const raw = storage.getItem(key);
  if (raw === null) return fallback;
  if (
    raw.length > MAX_BACKUP_BYTES ||
    new TextEncoder().encode(raw).byteLength > MAX_BACKUP_BYTES
  ) {
    throw new Error(`Local data in "${key}" is too large to back up.`);
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`Local data in "${key}" is malformed.`);
  }

  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Local data in "${key}" is invalid.`);
  }
  return parsed.data;
}

export function createLocalDataBackup(storage: StorageLike): LocalDataBackup {
  const pendingRecord = readStoredValue(
    storage,
    PENDING_GAME_STORAGE_KEY,
    pendingGameRecordSchema.nullable(),
    null,
  );

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      gameHistory: readStoredValue(
        storage,
        GAME_HISTORY_STORAGE_KEY,
        gameHistorySchema,
        [],
      ),
      practiceHistory: readStoredValue(
        storage,
        PRACTICE_HISTORY_STORAGE_KEY,
        practiceHistorySchema,
        [],
      ),
      uiSettings: readStoredValue(
        storage,
        UI_SETTINGS_STORAGE_KEY,
        uiSettingsSchema,
        defaultUiSettings,
      ),
      pendingGame: pendingRecord?.status === "pending" ? pendingRecord : null,
    },
  };
}

export function parseLocalDataBackup(text: string): LocalDataBackup {
  if (text.length > MAX_BACKUP_BYTES) {
    throw new Error("Backup files must be 10 MB or smaller.");
  }
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) {
    throw new Error("Backup files must be 10 MB or smaller.");
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("This file is not valid JSON.");
  }

  const parsed = backupSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      "This is not a valid Darts Counter backup (supported version: 1).",
    );
  }
  return parsed.data;
}

function readHistoryForMerge<TItem extends { id: string }>(
  storage: StorageLike,
  key: string,
  schema: z.ZodType<TItem[]>,
): TItem[] {
  try {
    return readStoredValue(storage, key, schema, []);
  } catch {
    throw new Error(
      "Local history is invalid, so it cannot be merged safely. Choose replace only if you want to overwrite it.",
    );
  }
}

function mergeById<TItem extends { id: string }>(
  existing: TItem[],
  incoming: TItem[],
): TItem[] {
  const merged = [...existing];
  const knownIds = new Set(existing.map((item) => item.id));
  for (const item of incoming) {
    if (!knownIds.has(item.id)) {
      knownIds.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Applies a validated backup. localStorage has no multi-key transaction API, so
 * previous raw values are kept and restored if any write fails.
 */
export function importLocalDataBackup(
  storage: StorageLike,
  backupInput: LocalDataBackup,
  mode: BackupImportMode,
  lock: PendingGameLock = withPendingGameLock,
): Promise<void> {
  return lock(() => {
    let serializedBackup: string;
    try {
      serializedBackup = JSON.stringify(backupInput);
    } catch {
      throw new Error("This backup cannot be serialized safely.");
    }
    if (
      new TextEncoder().encode(serializedBackup).byteLength > MAX_BACKUP_BYTES
    ) {
      throw new Error("Backup files must be 10 MB or smaller.");
    }
    const parsedBackup = backupSchema.safeParse(backupInput);
    if (!parsedBackup.success) {
      throw new Error(
        "This is not a valid Darts Counter backup (supported version: 1).",
      );
    }
    const backup = parsedBackup.data;

    let values: Map<string, string | null>;

    if (mode === "replace") {
      const currentPending = loadPendingGame(storage);
      if (currentPending.status === "unavailable") throw currentPending.error;
      const currentVersion =
        currentPending.status === "unreadable"
          ? { revision: 0, epoch: null }
          : currentPending.version;
      const pendingRecord = createPendingGameRecordForImport(
        backup.data.pendingGame?.snapshot ?? null,
        currentVersion,
      );
      values = new Map([
        [GAME_HISTORY_STORAGE_KEY, JSON.stringify(backup.data.gameHistory)],
        [
          PRACTICE_HISTORY_STORAGE_KEY,
          JSON.stringify(backup.data.practiceHistory),
        ],
        [UI_SETTINGS_STORAGE_KEY, JSON.stringify(backup.data.uiSettings)],
        [PENDING_GAME_STORAGE_KEY, JSON.stringify(pendingRecord)],
      ]);
    } else {
      const gameHistory = readHistoryForMerge<GameHistory>(
        storage,
        GAME_HISTORY_STORAGE_KEY,
        gameHistorySchema,
      );
      const practiceHistory = readHistoryForMerge<PracticeSession>(
        storage,
        PRACTICE_HISTORY_STORAGE_KEY,
        practiceHistorySchema,
      );
      values = new Map([
        [
          GAME_HISTORY_STORAGE_KEY,
          JSON.stringify(mergeById(gameHistory, backup.data.gameHistory)),
        ],
        [
          PRACTICE_HISTORY_STORAGE_KEY,
          JSON.stringify(
            mergeById(practiceHistory, backup.data.practiceHistory),
          ),
        ],
      ]);
    }

    const originals = new Map<string, string | null>();
    for (const key of values.keys()) originals.set(key, storage.getItem(key));

    const attempted: string[] = [];
    try {
      for (const [key, value] of values) {
        attempted.push(key);
        if (value === null) storage.removeItem(key);
        else {
          storage.setItem(key, value);
          if (storage.getItem(key) !== value) {
            throw new Error(
              `Imported local data in "${key}" could not be verified.`,
            );
          }
        }
      }
    } catch {
      let rollbackFailed = false;
      for (const key of attempted.reverse()) {
        try {
          const original = originals.get(key) ?? null;
          if (original === null) storage.removeItem(key);
          else storage.setItem(key, original);
        } catch {
          rollbackFailed = true;
        }
      }
      if (rollbackFailed) {
        throw new Error(
          "Import failed and the browser could not restore every previous value. Avoid closing this tab and check local data before retrying.",
        );
      }
      throw new Error(
        "Import could not be saved. Your previous local data was restored; check available browser storage and try again.",
      );
    }
  });
}
