"use client";

import { useEffect, useState } from "react";

export function OfflineSupport() {
  const [isOnline, setIsOnline] = useState<boolean | null>(null);
  const [hasOfflineShell, setHasOfflineShell] = useState(false);
  const [registrationFailed, setRegistrationFailed] = useState(false);

  useEffect(() => {
    const updateOnlineState = () => setIsOnline(navigator.onLine);
    updateOnlineState();
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);

    if (process.env.NODE_ENV !== "production") {
      return () => {
        window.removeEventListener("online", updateOnlineState);
        window.removeEventListener("offline", updateOnlineState);
      };
    }

    if (!("serviceWorker" in navigator)) {
      setRegistrationFailed(true);
      return () => {
        window.removeEventListener("online", updateOnlineState);
        window.removeEventListener("offline", updateOnlineState);
      };
    }

    const updateControlState = () => {
      setHasOfflineShell(navigator.serviceWorker.controller !== null);
    };
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      updateControlState,
    );
    updateControlState();

    void navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then(() => navigator.serviceWorker.ready)
      .then(updateControlState)
      .catch(() => setRegistrationFailed(true));

    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        updateControlState,
      );
    };
  }, []);

  if (isOnline === null || (isOnline && !registrationFailed)) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-muted text-muted-foreground border-b px-4 py-2 text-center text-xs"
    >
      {!isOnline ? (
        hasOfflineShell ? (
          <>
            Offline — scoring and match recovery work on this device; live
            streams need a connection.
          </>
        ) : (
          <>
            Offline — reconnect before reloading. This device has not confirmed
            an offline app shell yet.
          </>
        )
      ) : (
        <>
          Offline reload support could not be enabled. Keep this tab open while
          offline; game saves still use browser storage.
        </>
      )}
    </div>
  );
}
