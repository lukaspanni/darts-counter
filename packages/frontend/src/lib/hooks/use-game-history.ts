import { type GameHistory, gameHistorySchema } from "@/lib/schemas";
import { useStoredHistory } from "@/lib/hooks/use-stored-history";
import { GAME_HISTORY_STORAGE_KEY } from "../storage-keys";

export function useGameHistory() {
  const { history, addItem, removeItem } = useStoredHistory<GameHistory>(
    GAME_HISTORY_STORAGE_KEY,
    gameHistorySchema,
  );

  return {
    gameHistory: history,
    addGame: addItem,
    removeGame: (removeId: string) =>
      removeItem((game) => game.id === removeId),
  };
}
