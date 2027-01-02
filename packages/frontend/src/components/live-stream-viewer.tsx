"use client";

import { useEffect, useState, useRef } from "react";
import { createViewerSession } from "@/lib/live-stream-viewer-session";
import type {
  ServerEvent,
  LiveStreamGameMetadata,
} from "@/lib/live-stream-types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Radio, RefreshCw } from "lucide-react";
import {
  getStatusColor,
  getStatusText,
  calculateThreeDartAverage,
} from "@/lib/live-stream-utils";
import { formatTimeAgo } from "@/lib/debug-utils";
import { useFeatureFlagEnabled } from "posthog-js/react";
import { DartboardViewer } from "@/components/dartboard-viewer";
import { snapshotFromServerEvent } from "@/lib/live-stream-snapshot";

const WORKER_URL =
  process.env.NEXT_PUBLIC_LIVE_STREAM_WORKER_URL || "http://localhost:8787";

interface LiveStreamViewerProps {
  gameId: string;
}

export function LiveStreamViewer({ gameId }: LiveStreamViewerProps) {
  // Reset the whole view immediately when navigating between streams.
  return <LiveStreamViewerSession key={gameId} gameId={gameId} />;
}

function LiveStreamViewerSession({ gameId }: LiveStreamViewerProps) {
  const sessionRef = useRef<ReturnType<typeof createViewerSession> | null>(
    null,
  );
  const [metadata, setMetadata] = useState<LiveStreamGameMetadata | null>(null);
  const [status, setStatus] = useState<
    "connecting" | "connected" | "disconnected" | "error"
  >("connecting");
  const [error, setError] = useState<string | null>(null);
  const [lastEventTime, setLastEventTime] = useState<string | null>(null);

  const debugEnabled = useFeatureFlagEnabled("enableDebugLogs");

  // Update last event time every second when debug is enabled
  useEffect(() => {
    if (!debugEnabled) return;

    const updateLastEventTime = () => {
      const lastReceived = sessionRef.current?.manager.getLastEventReceivedAt();
      if (lastReceived) {
        setLastEventTime(formatTimeAgo(lastReceived));
      } else {
        setLastEventTime(null);
      }
    };

    updateLastEventTime();
    const interval = setInterval(updateLastEventTime, 1000);

    return () => clearInterval(interval);
  }, [debugEnabled]);

  const handleRetry = () => {
    const session = sessionRef.current;
    if (!session) return;
    // Set this first: a synchronous WebSocket failure must win over it.
    setStatus("connecting");
    setError(null);
    if (!session.retry()) {
      setStatus("error");
      setError("Failed to retry connection");
    }
  };

  useEffect(() => {
    const session = createViewerSession(
      WORKER_URL,
      gameId,
      (connState) => {
        if (connState === "connected") {
          setStatus("connected");
        } else if (connState === "connecting" || connState === "reconnecting") {
          // Wait for a fresh snapshot after reconnecting, not the old score.
          setMetadata(null);
          setStatus("connecting");
        }
      },
      (event: ServerEvent) => {
        const snapshot = snapshotFromServerEvent(event);
        if (snapshot) {
          setMetadata(snapshot);
          setStatus("connected");
          setError(null);
        } else if (event.type === "error") {
          setStatus("error");
          setError(event.message);
        }
      },
    );
    sessionRef.current = session;

    return () => {
      session.close();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [gameId]);

  if (status === "error") {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-center text-red-500">
              Connection Error
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-muted-foreground text-center">
              {error || "Failed to connect to live stream"}
            </p>
            <div className="flex justify-center">
              <Button onClick={handleRetry} variant="outline">
                <RefreshCw className="mr-2 h-4 w-4" />
                Retry Connection
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!metadata || status === "connecting") {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-center">
              <div className="flex items-center justify-center gap-2">
                <Radio className="h-5 w-5 animate-pulse text-yellow-500" />
                Connecting to Live Stream...
              </div>
            </CardTitle>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col p-4">
      {/* Status Bar */}
      <div className="bg-card mb-4 flex items-center justify-center gap-2 rounded-lg p-2">
        <Radio className={`h-4 w-4 ${getStatusColor(status)}`} />
        <span className="text-sm font-medium">
          {getStatusText(status, error)}
        </span>
        <span className="text-muted-foreground text-xs">
          · Viewing {metadata.players.map((p) => p.name).join(" vs ")}
        </span>
        {debugEnabled && lastEventTime && (
          <span className="text-muted-foreground text-xs">
            · Last event: {lastEventTime}
          </span>
        )}
      </div>

      {/* Score Display */}
      <div className="mx-auto w-full max-w-2xl space-y-4">
        {/* Game Info */}
        <Card>
          <CardHeader>
            <CardTitle className="text-center">
              Leg {Math.max(1, metadata.currentLeg)} ·{" "}
              {metadata.settings.gameMode === "bestOf" ? "Best of" : "First to"}{" "}
              {metadata.settings.gameMode === "bestOf"
                ? metadata.settings.totalLegs
                : metadata.settings.targetLegs}
            </CardTitle>
          </CardHeader>
        </Card>

        {/* Dartboard */}
        <Card>
          <CardContent className="flex flex-col items-center gap-2 pt-6">
            <DartboardViewer
              hits={(metadata.currentVisitHits ?? []).map((hit, index) => ({
                ...hit,
                dartNumber: index + 1,
              }))}
            />
            {metadata.currentVisit && metadata.currentVisit.dartCount > 0 && (
              <div className="text-center text-sm">
                <p>
                  {metadata.currentVisit.entryMode === "aggregate"
                    ? `Entered total: ${metadata.currentVisit.enteredScore ?? metadata.currentVisit.score}`
                    : `Visit score: ${metadata.currentVisit.score}`}{" "}
                  · {metadata.currentVisit.dartCount}/3 darts
                  {metadata.currentVisit.isBust ? " · Bust" : ""}
                </p>
                {metadata.currentVisit.entryMode === "aggregate" && (
                  <p className="text-muted-foreground text-xs">
                    Total entered; exact hit locations not recorded
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Players */}
        {metadata.players.map((player) => (
          <Card
            key={player.id}
            className={
              player.id === metadata.activePlayerId
                ? "border-primary"
                : undefined
            }
          >
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-2xl font-bold">{player.name}</h3>
                  {player.id === metadata.activePlayerId && (
                    <p className="text-muted-foreground text-sm">
                      Currently throwing
                    </p>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-4xl font-bold">{player.score}</div>
                  <div className="text-muted-foreground text-sm">
                    Legs won: {player.legsWon}
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-muted-foreground flex justify-between text-sm">
                <span>
                  3-dart Average:{" "}
                  {calculateThreeDartAverage(
                    player.totalScore,
                    player.dartsThrown,
                  )}
                </span>
                <span>Darts: {player.dartsThrown}</span>
              </div>
            </CardContent>
          </Card>
        ))}

        {/* Match Over */}
        {metadata.gamePhase === "gameOver" && metadata.matchWinner !== null && (
          <Card className="border-primary bg-primary/5">
            <CardHeader>
              <CardTitle className="text-center text-2xl">
                🎯 Match Over! 🎯
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-center text-xl font-bold">
                {
                  metadata.players.find((p) => p.id === metadata.matchWinner)
                    ?.name
                }{" "}
                wins!
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
