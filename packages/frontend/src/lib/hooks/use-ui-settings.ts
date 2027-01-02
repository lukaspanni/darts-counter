import { type UiSettings, uiSettingsSchema } from "@/lib/schemas";
import { loadFromLocalStorage, saveToLocalStorage } from "@/lib/local-storage";
import {
  LOCAL_DATA_UPDATED_EVENT,
  UI_SETTINGS_STORAGE_KEY,
} from "@/lib/storage-keys";
import { useEffect, useState } from "react";

const SETTINGS_UPDATED_EVENT = "ui-settings-updated";
const LARGE_SCREEN_QUERY = "(min-width: 1024px)";

const defaultSettings: UiSettings = {
  enhancedView: true,
  visualGimmicks: false,
};

export function useUiSettings() {
  const [settings, setSettings] = useState<UiSettings>(defaultSettings);
  const [isLargeScreen, setIsLargeScreen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia(LARGE_SCREEN_QUERY);
    const updateMatch = () => setIsLargeScreen(mediaQuery.matches);
    updateMatch();
    mediaQuery.addEventListener("change", updateMatch);
    return () => mediaQuery.removeEventListener("change", updateMatch);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncSettings = () => {
      let rawSettings: string | null;
      try {
        rawSettings = window.localStorage.getItem(UI_SETTINGS_STORAGE_KEY);
      } catch {
        return;
      }
      if (rawSettings === null) {
        saveToLocalStorage(UI_SETTINGS_STORAGE_KEY, defaultSettings);
        setSettings(defaultSettings);
        return;
      }
      const { ok, result } = loadFromLocalStorage(
        UI_SETTINGS_STORAGE_KEY,
        uiSettingsSchema,
      );
      if (ok) {
        setSettings(result);
      } else {
        setSettings(defaultSettings);
      }
    };

    syncSettings();

    const handleUpdate = () => syncSettings();
    window.addEventListener("storage", handleUpdate);
    window.addEventListener(SETTINGS_UPDATED_EVENT, handleUpdate);
    window.addEventListener(LOCAL_DATA_UPDATED_EVENT, handleUpdate);

    return () => {
      window.removeEventListener("storage", handleUpdate);
      window.removeEventListener(SETTINGS_UPDATED_EVENT, handleUpdate);
      window.removeEventListener(LOCAL_DATA_UPDATED_EVENT, handleUpdate);
    };
  }, []);

  const updateSettings = (updates: Partial<UiSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...updates };
      saveToLocalStorage(UI_SETTINGS_STORAGE_KEY, next);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(SETTINGS_UPDATED_EVENT));
      }
      return next;
    });
  };

  return {
    settings,
    updateSettings,
    isLargeScreen,
  };
}
