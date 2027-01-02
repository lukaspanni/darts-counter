import { type PracticeSession, practiceHistorySchema } from "@/lib/schemas";
import { useStoredHistory } from "@/lib/hooks/use-stored-history";
import { PRACTICE_HISTORY_STORAGE_KEY } from "../storage-keys";

export function usePracticeHistory() {
  const { history, addItem, removeItem } = useStoredHistory<PracticeSession>(
    PRACTICE_HISTORY_STORAGE_KEY,
    practiceHistorySchema,
  );

  return {
    practiceHistory: history,
    addSession: addItem,
    removeSession: (removeId: string) =>
      removeItem((session) => session.id === removeId),
  };
}
