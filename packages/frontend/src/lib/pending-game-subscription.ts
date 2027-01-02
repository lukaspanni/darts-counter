import type { PendingGameSnapshot } from "./schemas";
import type { StoreApi } from "zustand/vanilla";
import type { GameStore } from "./store";
import { createPendingGameSnapshot } from "./pending-game-storage";

type GameStoreSubscription = Pick<StoreApi<GameStore>, "subscribe">;

export function subscribeToPendingGame(
  store: GameStoreSubscription,
  save: (snapshot: PendingGameSnapshot) => unknown,
) {
  return store.subscribe((state) => {
    if (state.gamePhase !== "playing") return;

    const snapshot = createPendingGameSnapshot(state);
    if (!snapshot) return;

    save(snapshot);
  });
}
