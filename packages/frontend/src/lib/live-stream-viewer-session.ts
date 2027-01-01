import {
  LiveStreamManager,
  type ConnectionStateHandler,
  type LiveStreamEventHandler,
} from "./live-stream-manager";

/** Owns exactly one viewer's connection for one effect lifetime. */
export function createViewerSession(
  workerUrl: string,
  gameId: string,
  onState: ConnectionStateHandler,
  onEvent: LiveStreamEventHandler,
) {
  const manager = new LiveStreamManager();
  const unsubscribeState = manager.subscribeToConnectionState(onState);
  const unsubscribeEvent = manager.subscribe(onEvent);
  let closed = false;

  const connect = () =>
    manager.connect(workerUrl, { gameId, hostSecret: "" }, false);
  connect();

  return {
    manager,
    retry(): boolean {
      if (closed) return false;
      const state = manager.getConnectionState();
      if (state === "connecting") return true;
      // A server error can arrive on an otherwise open socket. Reconnect it
      // rather than leaving the error screen's retry button inert.
      if (state === "connected") {
        manager.disconnect();
        connect();
        return true;
      }
      return manager.retryConnection();
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribeEvent();
      unsubscribeState();
      manager.disconnect();
    },
  };
}
