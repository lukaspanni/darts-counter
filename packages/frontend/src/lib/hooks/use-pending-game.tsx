"use client";

import {
  clearPendingGameForMatchFromStorage,
  clearPendingGameFromStorage,
  loadPendingGame,
  loadPendingGameRecoveries,
  PENDING_GAME_STORAGE_KEY,
  savePendingGameRecovery,
  savePendingGameSafely,
  samePendingGameVersion,
  type PendingGameClearExpectation,
  type PendingGameVersion,
} from "@/lib/pending-game-storage";
import {
  PENDING_GAME_RECOVERY_PREFIX,
  withPendingGameLock,
} from "@/lib/pending-game-lock";
import type {
  PendingGame,
  PendingGameRecovery,
  PendingGameSnapshot,
} from "@/lib/schemas";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { LOCAL_DATA_UPDATED_EVENT } from "@/lib/storage-keys";

export type PendingGameStorageStatus =
  "loading" | "empty" | "valid" | "unreadable" | "unavailable";

type PendingGameContextValue = {
  pendingGame: PendingGame | null;
  recoveryGames: PendingGameRecovery[];
  storageStatus: PendingGameStorageStatus;
  hasStoredGame: boolean;
  storageError: string | null;
  claimPendingGame: (pendingGame: PendingGame) => Promise<boolean>;
  savePendingGame: (snapshot: PendingGameSnapshot) => Promise<boolean>;
  discardPendingGame: (matchId?: string) => Promise<boolean>;
  completePendingGameForMatch: (
    matchId: string,
    recoverySnapshot?: PendingGameSnapshot,
  ) => Promise<void>;
};

const PendingGameContext = createContext<PendingGameContextValue | null>(null);

function enqueue<T>(
  queue: { current: Promise<void> },
  operation: () => Promise<T>,
): Promise<T> {
  const result = queue.current.then(operation, operation);
  queue.current = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function mergeRecoveries(
  current: PendingGameRecovery[],
  incoming: PendingGameRecovery[],
): PendingGameRecovery[] {
  const byId = new Map(current.map((recovery) => [recovery.id, recovery]));
  for (const recovery of incoming) byId.set(recovery.id, recovery);
  return [...byId.values()];
}

function versionFromPending(pendingGame: PendingGame): PendingGameVersion {
  return {
    revision: pendingGame.revision,
    epoch: pendingGame.epoch,
  };
}

export function PendingGameProvider({ children }: PropsWithChildren) {
  const [pendingGame, setPendingGame] = useState<PendingGame | null>(null);
  const [recoveryGames, setRecoveryGames] = useState<PendingGameRecovery[]>([]);
  const [storageStatus, setStorageStatus] =
    useState<PendingGameStorageStatus>("loading");
  const [storageError, setStorageError] = useState<string | null>(null);

  const versionRef = useRef<PendingGameVersion>({
    revision: 0,
    epoch: null,
  });
  const unreadableRawRef = useRef<string | null>(null);
  const activeMatchIdRef = useRef<string | null>(null);
  const conflictRef = useRef(false);
  const lastSnapshotRef = useRef<PendingGameSnapshot | null>(null);
  const recoveryIdRef = useRef<string | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const saveRecoveryCopy = useCallback(
    (
      snapshot: PendingGameSnapshot,
      message: string,
      expectedVersion = versionRef.current,
    ) => {
      conflictRef.current = true;
      const id = recoveryIdRef.current ?? crypto.randomUUID();
      recoveryIdRef.current = id;
      const fallback: PendingGameRecovery = {
        status: "recovery",
        id,
        createdAt: new Date().toISOString(),
        expectedRevision: expectedVersion.revision,
        expectedEpoch: expectedVersion.epoch,
        snapshot,
      };
      let recovery = fallback;
      let saved = false;
      try {
        const result = savePendingGameRecovery(
          window.localStorage,
          id,
          expectedVersion,
          snapshot,
        );
        if (result.ok) {
          recovery = result.result;
          saved = true;
        } else {
          message = `${message} ${result.error.message}`;
        }
      } catch (error) {
        message = `${message} ${
          error instanceof Error
            ? error.message
            : "The recovery copy could not be saved."
        }`;
      }
      setRecoveryGames((current) => mergeRecoveries(current, [recovery]));
      setStorageError(
        saved
          ? `${message} Your in-memory version is saved separately; download the recovery before closing this tab.`
          : `${message} Your in-memory version is still available in this tab. Download the recovery before closing.`,
      );
    },
    [],
  );

  const syncFromStorage = useCallback(() => {
    try {
      const loaded = loadPendingGame(window.localStorage);
      const storedRecoveries = loadPendingGameRecoveries(window.localStorage);
      setRecoveryGames((current) => mergeRecoveries(current, storedRecoveries));

      if (loaded.status === "valid") {
        setPendingGame(loaded.pendingGame);
        setStorageStatus("valid");
        unreadableRawRef.current = null;
        const activeMatchId = activeMatchIdRef.current;
        if (activeMatchId) {
          const changed =
            loaded.pendingGame.snapshot.matchId !== activeMatchId ||
            !samePendingGameVersion(loaded.version, versionRef.current);
          if (changed && !conflictRef.current) {
            const snapshot = lastSnapshotRef.current;
            if (snapshot) {
              saveRecoveryCopy(
                snapshot,
                "Another tab saved a newer game version. The stored version was left untouched.",
              );
            } else {
              conflictRef.current = true;
              setStorageError(
                "Another tab changed the saved game. This tab will not overwrite or clear it; refresh before continuing.",
              );
            }
          }
        } else if (!conflictRef.current) {
          versionRef.current = loaded.version;
        }
        return;
      }

      if (loaded.status === "empty") {
        setPendingGame(null);
        setStorageStatus("empty");
        unreadableRawRef.current = null;
        if (activeMatchIdRef.current) {
          if (
            !samePendingGameVersion(loaded.version, versionRef.current) &&
            !conflictRef.current
          ) {
            const snapshot = lastSnapshotRef.current;
            if (snapshot) {
              saveRecoveryCopy(
                snapshot,
                "Another tab reset or completed the saved game. This tab's version was not restored over it.",
              );
            } else {
              conflictRef.current = true;
              setStorageError(
                "Another tab reset or completed the saved game. This tab will not recreate it; refresh before continuing.",
              );
            }
          }
        } else if (!conflictRef.current) {
          versionRef.current = loaded.version;
        }
        return;
      }

      if (loaded.status === "unreadable") {
        setPendingGame(null);
        setStorageStatus("unreadable");
        unreadableRawRef.current = loaded.raw;
        const snapshot = lastSnapshotRef.current;
        if (activeMatchIdRef.current && snapshot && !conflictRef.current) {
          saveRecoveryCopy(
            snapshot,
            "Saved-game storage became unreadable in another tab. Its bytes were left untouched.",
          );
        } else {
          setStorageError(loaded.error.message);
          if (activeMatchIdRef.current) conflictRef.current = true;
        }
        return;
      }

      setStorageStatus("unavailable");
      if (activeMatchIdRef.current && lastSnapshotRef.current) {
        saveRecoveryCopy(
          lastSnapshotRef.current,
          "Saved-game storage is unavailable. The primary save was not changed.",
        );
      } else {
        setStorageError(loaded.error.message);
      }
    } catch (error) {
      setStorageStatus("unavailable");
      const message =
        error instanceof Error
          ? error.message
          : "Browser storage is unavailable.";
      if (activeMatchIdRef.current && lastSnapshotRef.current) {
        saveRecoveryCopy(lastSnapshotRef.current, message);
      } else {
        setStorageError(message);
      }
    }
  }, [saveRecoveryCopy]);

  useEffect(() => {
    syncFromStorage();
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === PENDING_GAME_STORAGE_KEY ||
        event.key.startsWith(PENDING_GAME_RECOVERY_PREFIX)
      ) {
        syncFromStorage();
      }
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener(LOCAL_DATA_UPDATED_EVENT, syncFromStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(LOCAL_DATA_UPDATED_EVENT, syncFromStorage);
    };
  }, [syncFromStorage]);

  const claimPendingGame = useCallback(
    (requested: PendingGame) =>
      enqueue(queueRef, async () => {
        if (activeMatchIdRef.current || conflictRef.current) {
          setStorageError(
            "This tab already has an active or conflicting match. Resolve or download its recovery before resuming another game.",
          );
          return false;
        }
        try {
          const current = await withPendingGameLock(() =>
            loadPendingGame(window.localStorage),
          );
          if (
            current.status !== "valid" ||
            current.pendingGame.snapshot.matchId !==
              requested.snapshot.matchId ||
            !samePendingGameVersion(
              current.version,
              versionFromPending(requested),
            )
          ) {
            syncFromStorage();
            setStorageError(
              "The saved game changed before it could be resumed. The newer stored version was kept; review it and try again.",
            );
            return false;
          }
          versionRef.current = current.version;
          activeMatchIdRef.current = requested.snapshot.matchId;
          lastSnapshotRef.current = requested.snapshot;
          conflictRef.current = false;
          setStorageError(null);
          return true;
        } catch (error) {
          setStorageError(
            error instanceof Error
              ? error.message
              : "The saved game could not be claimed safely.",
          );
          return false;
        }
      }),
    [syncFromStorage],
  );

  const savePendingGame = useCallback(
    (snapshot: PendingGameSnapshot) =>
      enqueue(queueRef, async () => {
        lastSnapshotRef.current = snapshot;
        if (!activeMatchIdRef.current) {
          activeMatchIdRef.current = snapshot.matchId;
        }
        if (
          activeMatchIdRef.current !== snapshot.matchId ||
          conflictRef.current
        ) {
          saveRecoveryCopy(
            snapshot,
            "This tab no longer owns the current saved-game version. Its data was not written over the stored game.",
          );
          return false;
        }

        try {
          const recoveryId = recoveryIdRef.current ?? crypto.randomUUID();
          recoveryIdRef.current = recoveryId;
          const saved = await savePendingGameSafely(
            window.localStorage,
            snapshot,
            versionRef.current,
            recoveryId,
          );
          if (saved.status !== "saved") {
            saveRecoveryCopy(snapshot, saved.error.message, versionRef.current);
            syncFromStorage();
            return false;
          }

          versionRef.current = versionFromPending(saved.pendingGame);
          setPendingGame(saved.pendingGame);
          setStorageStatus("valid");
          unreadableRawRef.current = null;
          setStorageError(null);
          return true;
        } catch (error) {
          saveRecoveryCopy(
            snapshot,
            error instanceof Error
              ? error.message
              : "The saved game could not be written safely.",
          );
          return false;
        }
      }),
    [saveRecoveryCopy, syncFromStorage],
  );

  const discardPendingGame = useCallback(
    (matchId?: string) =>
      enqueue(queueRef, async () => {
        if (conflictRef.current) {
          const snapshot = lastSnapshotRef.current;
          if (snapshot) {
            saveRecoveryCopy(
              snapshot,
              "The saved game changed in another tab, so reset and discard were blocked.",
            );
          }
          return false;
        }

        const activeMatchId = activeMatchIdRef.current;
        const targetMatchId =
          activeMatchId ?? matchId ?? pendingGame?.snapshot.matchId;
        const expected: PendingGameClearExpectation | null =
          storageStatus === "unreadable" && !activeMatchId
            ? unreadableRawRef.current
              ? { kind: "unreadable", raw: unreadableRawRef.current }
              : null
            : targetMatchId
              ? {
                  kind: "pending",
                  matchId: targetMatchId,
                  version: versionRef.current,
                }
              : null;
        if (!expected) return false;

        try {
          const cleared = await clearPendingGameFromStorage(
            window.localStorage,
            expected,
          );
          if (!cleared.ok) {
            const snapshot = lastSnapshotRef.current;
            if (snapshot && activeMatchId) {
              saveRecoveryCopy(snapshot, cleared.error.message);
            } else {
              setStorageError(cleared.error.message);
            }
            syncFromStorage();
            return false;
          }

          versionRef.current = cleared.result;
          activeMatchIdRef.current = null;
          conflictRef.current = false;
          lastSnapshotRef.current = null;
          unreadableRawRef.current = null;
          setPendingGame(null);
          setStorageStatus("empty");
          setStorageError(null);
          return true;
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "The saved game could not be discarded safely.";
          if (activeMatchId && lastSnapshotRef.current) {
            saveRecoveryCopy(lastSnapshotRef.current, message);
          } else {
            setStorageError(message);
          }
          return false;
        }
      }),
    [pendingGame, saveRecoveryCopy, storageStatus, syncFromStorage],
  );

  const completePendingGameForMatch = useCallback(
    (matchId: string, recoverySnapshot?: PendingGameSnapshot) =>
      enqueue(queueRef, async () => {
        const snapshot =
          recoverySnapshot ?? lastSnapshotRef.current ?? undefined;
        const activeMatchId = activeMatchIdRef.current;
        if (
          conflictRef.current ||
          (activeMatchId !== null && activeMatchId !== matchId)
        ) {
          if (snapshot) {
            saveRecoveryCopy(
              snapshot,
              "The completed match could not safely clear a newer saved version. The stored game was left untouched.",
            );
          }
          return;
        }
        if (activeMatchId === null) return;
        try {
          const cleared = await clearPendingGameForMatchFromStorage(
            window.localStorage,
            matchId,
            versionRef.current,
          );
          if (!cleared.ok) {
            if (snapshot) {
              saveRecoveryCopy(
                snapshot,
                "The completed match could not safely clear a newer saved version. The stored game was left untouched.",
              );
            } else {
              setStorageError(cleared.error.message);
            }
            syncFromStorage();
            return;
          }

          versionRef.current = cleared.result;
          activeMatchIdRef.current = null;
          conflictRef.current = false;
          lastSnapshotRef.current = null;
          setPendingGame(null);
          setStorageStatus("empty");
          setStorageError(null);
        } catch (error) {
          if (snapshot) {
            saveRecoveryCopy(
              snapshot,
              error instanceof Error
                ? error.message
                : "The completed match could not be cleared safely.",
            );
          } else {
            setStorageError(
              error instanceof Error
                ? error.message
                : "The completed match could not be cleared safely.",
            );
          }
        }
      }),
    [saveRecoveryCopy, syncFromStorage],
  );

  const value: PendingGameContextValue = {
    pendingGame,
    recoveryGames,
    storageStatus,
    hasStoredGame: storageStatus === "valid" || storageStatus === "unreadable",
    storageError,
    claimPendingGame,
    savePendingGame,
    discardPendingGame,
    completePendingGameForMatch,
  };

  return (
    <PendingGameContext.Provider value={value}>
      {children}
    </PendingGameContext.Provider>
  );
}

export function usePendingGame(): PendingGameContextValue {
  const context = useContext(PendingGameContext);
  if (!context) {
    throw new Error("usePendingGame must be used within a PendingGameProvider");
  }
  return context;
}
