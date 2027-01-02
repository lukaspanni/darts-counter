"use client";

import { GameSetup } from "@/components/game-setup";
import { PreGameStart } from "@/components/pre-game-start";
import { GamePlay } from "@/components/game-play";
import { GameOver } from "@/components/game-over";
import { useGameEventEffects } from "@/lib/hooks/use-game-event-effects";
import { useGameHistory } from "@/lib/hooks/use-game-history";
import { usePendingGame } from "@/lib/hooks/use-pending-game";
import { useEffect, useRef, type ReactNode } from "react";
import { useGameStore, useGameStoreApi } from "@/lib/store-provider";
import { subscribeToPendingGame } from "@/lib/pending-game-subscription";
import { createPendingGameSnapshot } from "@/lib/pending-game-storage";
import { PendingGameRecoveryNotice } from "@/components/pending-game-recovery-notice";

export function GameController() {
  useGameEventEffects();

  const {
    gameSettings,
    currentLeg,
    gamePhase,
    players,
    matchId,
    historyLegs,
    matchWinner,
    matchStartTime,
    matchPausedAt,
    resetGame,
    handleUndoThrow,
  } = useGameStore((state) => state);
  const store = useGameStoreApi();

  const { gameHistory, addGame, removeGame } = useGameHistory();
  const {
    savePendingGame,
    completePendingGameForMatch,
    recoveryGames,
    storageError,
  } = usePendingGame();
  const recordedMatchId = useRef<string | null>(null);

  useEffect(() => {
    return subscribeToPendingGame(store, savePendingGame);
  }, [store, savePendingGame]);

  useEffect(() => {
    if (
      gamePhase !== "gameOver" ||
      matchWinner === null ||
      matchId === null ||
      recordedMatchId.current === matchId
    ) {
      return;
    }
    recordedMatchId.current = matchId;
    void completePendingGameForMatch(
      matchId,
      createPendingGameSnapshot(store.getState()) ?? undefined,
    );

    const winnerPlayer = players.find((p) => p.id === matchWinner);
    const totalDurationMs = matchStartTime
      ? (matchPausedAt ?? Date.now()) - matchStartTime
      : undefined;
    const newGameHistory = {
      id: matchId,
      date: new Date().toISOString(),
      players: players.map((p) => ({
        id: p.id,
        name: p.name,
        legsWon: p.legsWon,
      })),
      winner: winnerPlayer?.name || "",
      gameMode: `${gameSettings.startingScore} ${gameSettings.outMode} out`,
      legsPlayed: currentLeg,
      settings: gameSettings,
      legs: historyLegs,
      totalDurationMs,
    };
    addGame(newGameHistory);
  }, [
    gamePhase,
    matchWinner,
    completePendingGameForMatch,
    players,
    matchId,
    matchStartTime,
    matchPausedAt,
    gameSettings,
    currentLeg,
    historyLegs,
    addGame,
    store,
  ]);

  const undoWinningDart = () => {
    const result = handleUndoThrow();
    if (!result.success) return;
    if (matchId) removeGame(matchId);
    recordedMatchId.current = null;
  };

  // Render the appropriate component based on game phase
  let content: ReactNode;
  switch (gamePhase) {
    case "setup":
      content = <GameSetup />;
      break;
    case "preGame":
      content = <PreGameStart />;
      break;
    case "playing":
      content = <GamePlay />;
      break;
    case "gameOver":
      if (matchWinner !== null) {
        const winner = players.find((p) => p.id === matchWinner);
        if (winner) {
          content = (
            <GameOver
              winner={winner}
              players={players}
              gameSettings={gameSettings}
              historyLegs={historyLegs}
              gameHistory={gameHistory}
              onNewGame={resetGame}
              onUndoWin={undoWinningDart}
            />
          );
          break;
        }
      }
      // Fallback in case of error
      content = <GameSetup />;
      break;
    default:
      content = <GameSetup />;
  }

  return (
    <>
      <PendingGameRecoveryNotice
        recoveryGames={recoveryGames}
        message={storageError}
      />
      {content}
    </>
  );
}
