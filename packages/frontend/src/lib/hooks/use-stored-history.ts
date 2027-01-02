import { loadFromLocalStorage, saveToLocalStorage } from "@/lib/local-storage";
import { LOCAL_DATA_UPDATED_EVENT } from "../storage-keys";
import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";

type DatedItem = {
  date: string;
};

export function useStoredHistory<TItem extends DatedItem>(
  storageKey: string,
  schema: z.ZodType<TItem[]>,
) {
  const [history, setHistory] = useState<TItem[]>([]);

  const readLatestHistory = useCallback((): TItem[] | null => {
    if (typeof window === "undefined") {
      const { ok, result } = loadFromLocalStorage(storageKey, schema);
      return ok ? result : null;
    }
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return [];
      const parsed = schema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }, [schema, storageKey]);

  const updateHistory = (update: (current: TItem[]) => TItem[]) => {
    const current = readLatestHistory();
    if (current === null) return;
    const nextHistory = update(current);
    setHistory(nextHistory);
    saveToLocalStorage(storageKey, nextHistory);
  };

  const syncHistory = useCallback(() => {
    const latest = readLatestHistory();
    if (latest !== null) setHistory(latest);
  }, [readLatestHistory]);

  useEffect(() => {
    syncHistory();
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) syncHistory();
    };
    window.addEventListener(LOCAL_DATA_UPDATED_EVENT, syncHistory);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(LOCAL_DATA_UPDATED_EVENT, syncHistory);
      window.removeEventListener("storage", handleStorage);
    };
  }, [storageKey, syncHistory]);

  const addItem = (item: TItem) => {
    updateHistory((current) => [...current, item]);
  };

  const removeItem = (predicate: (item: TItem) => boolean) => {
    updateHistory((current) => current.filter((item) => !predicate(item)));
  };

  const sortedHistory = [...history].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );

  return {
    history: sortedHistory,
    addItem,
    removeItem,
  };
}
