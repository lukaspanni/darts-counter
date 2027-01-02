export const PENDING_GAME_LOCK_NAME = "darts-counter-pending-game-v1";
export const PENDING_GAME_RECOVERY_PREFIX = "pending-game-recovery-v1:";
export const PENDING_GAME_LOCK_UNAVAILABLE_MESSAGE =
  "This browser cannot coordinate saved-game changes across tabs. The saved game was left untouched; use a Web Locks-capable browser and one tab per match.";

export type PendingGameLock = <T>(
  operation: () => T | Promise<T>,
) => Promise<T>;

export const withPendingGameLock: PendingGameLock = <T>(
  operation: () => T | Promise<T>,
) => {
  if (typeof navigator === "undefined" || !navigator.locks) {
    return Promise.reject(new Error(PENDING_GAME_LOCK_UNAVAILABLE_MESSAGE));
  }

  return navigator.locks.request(
    PENDING_GAME_LOCK_NAME,
    { mode: "exclusive" },
    operation,
  );
};
