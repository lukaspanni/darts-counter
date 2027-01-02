import "client-only";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Dartboard } from "@/components/dartboard";
import { ScoreDisplay } from "@/components/score-display";
import { ScoreKeypad } from "@/components/score-keypad";
import { Input } from "@/components/ui/input";
import { LiveStreamControl } from "@/components/live-stream-control";
import { Button } from "@/components/ui/button";
import { RotateCcw, Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { findCheckout } from "@/lib/core/checkout";
import { subscribeToGameEvents } from "@/lib/game-events";
import { useUiSettings } from "@/lib/hooks/use-ui-settings";
import { usePendingGame } from "@/lib/hooks/use-pending-game";
import type { ScoreModifier } from "@/lib/schemas";
import type { VisitTotalResult } from "@/lib/store";
import { useGameStore } from "@/lib/store-provider";
import { cn } from "@/lib/utils";
import confetti from "canvas-confetti";
import { useEffect, useState } from "react";

const MAX_DARTS_PER_VISIT = 3;

type VisitActionButtonsProps = {
  dartsInVisit: number;
  canThrowMoreDarts: boolean;
  disableUndo: boolean;
  onUndo: () => void;
  onFinishVisit: () => void;
};

function VisitActionButtons({
  dartsInVisit,
  canThrowMoreDarts,
  disableUndo,
  onUndo,
  onFinishVisit,
}: VisitActionButtonsProps) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Button
        variant="outline"
        onClick={onUndo}
        disabled={disableUndo}
        className="h-12"
      >
        <RotateCcw className="mr-2 h-4 w-4" /> Undo
      </Button>
      <Button
        onClick={onFinishVisit}
        disabled={dartsInVisit === 0}
        className="h-12"
        variant={!canThrowMoreDarts ? "default" : "outline"}
      >
        <Check className="mr-2 h-4 w-4" />
        {!canThrowMoreDarts ? "Confirm Visit" : "Finish Visit"}
      </Button>
    </div>
  );
}

export function GamePlay() {
  const players = useGameStore((state) => state.players);
  const activePlayerId = useGameStore((state) => state.activePlayerId);
  const gameSettings = useGameStore((state) => state.gameSettings);
  const finishVisit = useGameStore((state) => state.finishVisit);
  const startNextLeg = useGameStore((state) => state.startNextLeg);
  const currentLeg = useGameStore((state) => state.currentLeg);
  const matchId = useGameStore((state) => state.matchId);
  const handleDartThrow = useGameStore((state) => state.handleDartThrow);
  const handleVisitTotal = useGameStore((state) => state.handleVisitTotal);
  const handleUndoThrow = useGameStore((state) => state.handleUndoThrow);
  const resetGame = useGameStore((state) => state.resetGame);
  const legWinner = useGameStore((state) => state.legWinner);
  const matchWinner = useGameStore((state) => state.matchWinner);
  const gamePhase = useGameStore((state) => state.gamePhase);
  const canUndo = useGameStore((state) => state.canUndo());
  const matchStartTime = useGameStore((state) => state.matchStartTime);
  const visitStartTime = useGameStore((state) => state.visitStartTime);
  const matchPausedAt = useGameStore((state) => state.matchPausedAt);
  const dartsInVisit = useGameStore((state) => state.getDartsInVisit());
  const currentScore = useGameStore((state) => state.getCurrentVisitScore());
  const lastThrowBust = useGameStore((state) => state.getIsBust());
  const currentVisitAggregate = useGameStore(
    (state) => state.currentVisitAggregate,
  );
  const isAggregateVisit = Boolean(currentVisitAggregate);

  const { discardPendingGame } = usePendingGame();

  const [showLegWonModal, setShowLegWonModal] = useState(false);
  const [show180, setShow180] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [checkoutSuggestion, setCheckoutSuggestion] = useState<string | null>(
    null,
  );
  const [entryMode, setEntryMode] = useState<"darts" | "total">(() =>
    isAggregateVisit ? "total" : "darts",
  );
  const [totalInput, setTotalInput] = useState(
    () => currentVisitAggregate?.enteredScore.toString() ?? "",
  );
  const [totalDartCount, setTotalDartCount] = useState(
    () => currentVisitAggregate?.dartCount ?? 3,
  );
  const [doubleCheckoutResult, setDoubleCheckoutResult] = useState<
    "yes" | "no" | null
  >(null);
  const [totalEntryError, setTotalEntryError] = useState<string | null>(null);
  const { isLargeScreen, settings } = useUiSettings();

  const activePlayer = players.find((p) => p.id === activePlayerId);
  const canThrowMoreDarts =
    dartsInVisit < MAX_DARTS_PER_VISIT && !lastThrowBust && !isAggregateVisit;
  const canChooseEntryMode =
    gamePhase === "playing" &&
    legWinner === null &&
    matchWinner === null &&
    dartsInVisit === 0 &&
    !isAggregateVisit;
  const needsDoubleCheckoutConfirmation =
    gameSettings.outMode === "double" &&
    totalInput !== "" &&
    Number(totalInput) === activePlayer?.score;
  const disableUndo = !canUndo;
  const showEnhancedView = settings.enhancedView;

  useEffect(() => {
    const unsubscribe = subscribeToGameEvents((event) => {
      if (event.type === "visitCompleted") {
        setShow180(false);
        return;
      }

      if (event.type === "visitMaxScored") {
        setShow180(true);
        if (settings.visualGimmicks) {
          void confetti({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.6 },
          });
        }
        return;
      }

      if (event.type === "legWon") {
        setShowLegWonModal(true);
        if (settings.visualGimmicks) {
          void confetti({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.6 },
          });
        }
      }
    });

    return unsubscribe;
  }, [settings.visualGimmicks]);

  useEffect(() => {
    if (gameSettings.checkoutAssist && activePlayer && !isAggregateVisit) {
      const remainingDarts = 3 - dartsInVisit;
      const checkout = findCheckout(
        activePlayer.score,
        remainingDarts,
        gameSettings.outMode === "double",
      );
      setCheckoutSuggestion(checkout);
    } else {
      setCheckoutSuggestion(null);
    }
  }, [
    activePlayer,
    activePlayer?.score,
    dartsInVisit,
    gameSettings.checkoutAssist,
    gameSettings.outMode,
    isAggregateVisit,
  ]);

  useEffect(() => {
    const abortController = new AbortController();
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    window.addEventListener("beforeunload", handleBeforeUnload, {
      signal: abortController.signal,
    });

    return () => {
      abortController.abort();
    };
  }, []);

  useEffect(() => {
    if (legWinner !== null) setShowLegWonModal(true);
  }, [legWinner]);

  useEffect(() => {
    if (show180) {
      const timer = setTimeout(() => {
        setShow180(false);
      }, 3000);

      return () => clearTimeout(timer);
    }
  }, [show180]);

  // Safety check: if no active player, render fallback
  if (!activePlayer) {
    return (
      <div className="flex h-full items-center justify-center">
        <Card className="w-full lg:mx-auto lg:w-xl">
          <CardHeader>
            <CardTitle className="text-center">Game Error</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-center">
              Unable to find active player. Please restart the game.
            </p>
            <Button
              variant="default"
              className="mt-4 w-full"
              onClick={resetGame}
            >
              Restart Game
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const handleScoreEntry = (
    scoreAfterModifier: number,
    modifier: ScoreModifier,
  ) => {
    handleDartThrow(scoreAfterModifier, modifier);
  };

  const submitVisitTotal = () => {
    if (totalInput.trim() === "") {
      setTotalEntryError("Enter a visit total.");
      return;
    }
    if (needsDoubleCheckoutConfirmation && doubleCheckoutResult === null) {
      setTotalEntryError("Confirm whether the visit finished on a double.");
      return;
    }

    const result: VisitTotalResult = handleVisitTotal(
      Number(totalInput),
      totalDartCount,
      doubleCheckoutResult === "yes",
    );
    if (!result.accepted) {
      const messages: Record<typeof result.reason, string> = {
        "active-player-not-found": "The active player could not be found.",
        "game-not-active": "The current leg is already complete.",
        "visit-already-started":
          "Undo or finish the current dart-level visit before entering a total.",
        "invalid-total": "Enter a whole-number total from 0 to 180.",
        "invalid-dart-count": "Choose between 1 and 3 darts.",
        "unreachable-total":
          "That total and dart count do not form a legal visit under these game rules.",
        "invalid-checkout-confirmation":
          "That total is not possible with the selected final double result.",
      };
      setTotalEntryError(messages[result.reason]);
      return;
    }

    setTotalEntryError(null);
    setDoubleCheckoutResult(null);
  };

  const entryModeControls = (
    <div
      className="mb-3 grid grid-cols-2 gap-2"
      role="group"
      aria-label="Score entry mode"
    >
      <Button
        type="button"
        variant={entryMode === "darts" ? "default" : "outline"}
        disabled={!canChooseEntryMode}
        onClick={() => {
          if (canChooseEntryMode) setEntryMode("darts");
        }}
      >
        Individual darts
      </Button>
      <Button
        type="button"
        variant={entryMode === "total" ? "default" : "outline"}
        disabled={!canChooseEntryMode}
        onClick={() => {
          if (canChooseEntryMode) setEntryMode("total");
        }}
      >
        Fast visit total
      </Button>
    </div>
  );

  const fastVisitEntry = (
    <Card>
      <CardContent className="space-y-3 p-4">
        <label htmlFor="visit-total" className="block text-sm font-medium">
          Total scored this visit
        </label>
        <Input
          id="visit-total"
          type="number"
          min={0}
          max={180}
          step={1}
          inputMode="numeric"
          placeholder="0–180"
          value={totalInput}
          disabled={!canChooseEntryMode}
          onChange={(event) => {
            setTotalInput(event.target.value);
            setTotalEntryError(null);
            setDoubleCheckoutResult(null);
          }}
        />
        <div>
          <p className="mb-2 text-sm font-medium">Darts thrown</p>
          <div
            className="grid grid-cols-3 gap-2"
            role="group"
            aria-label="Darts thrown"
          >
            {[1, 2, 3].map((count) => (
              <Button
                key={count}
                type="button"
                variant={totalDartCount === count ? "default" : "outline"}
                disabled={!canChooseEntryMode}
                aria-pressed={totalDartCount === count}
                onClick={() => setTotalDartCount(count)}
              >
                {count}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          Enter a possible board total and the actual number of darts.
          Individual hit locations and double attempts are not recorded.
        </p>
        {needsDoubleCheckoutConfirmation && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm font-medium">
              Double-out: did the visit finish on a double?
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant={doubleCheckoutResult === "yes" ? "default" : "outline"}
                disabled={!canChooseEntryMode}
                aria-pressed={doubleCheckoutResult === "yes"}
                onClick={() => setDoubleCheckoutResult("yes")}
              >
                Yes, checkout
              </Button>
              <Button
                type="button"
                size="sm"
                variant={doubleCheckoutResult === "no" ? "default" : "outline"}
                disabled={!canChooseEntryMode}
                aria-pressed={doubleCheckoutResult === "no"}
                onClick={() => setDoubleCheckoutResult("no")}
              >
                No, bust
              </Button>
            </div>
          </div>
        )}
        {totalEntryError && (
          <p role="alert" className="text-destructive text-sm">
            {totalEntryError}
          </p>
        )}
        <Button
          type="button"
          className="w-full"
          disabled={!canChooseEntryMode}
          onClick={submitVisitTotal}
        >
          Enter visit total
        </Button>
      </CardContent>
    </Card>
  );

  const scoreEntry =
    entryMode === "darts" ? (
      <>
        {entryModeControls}
        <ScoreKeypad
          onScoreEntry={handleScoreEntry}
          canThrowMoreDarts={canThrowMoreDarts}
        />
      </>
    ) : (
      <>
        {entryModeControls}
        {fastVisitEntry}
      </>
    );

  const endTurn = () => {
    const result = finishVisit();
    if (result.completed) {
      setTotalInput("");
      setDoubleCheckoutResult(null);
      setTotalEntryError(null);
    }
  };

  const handleLegComplete = () => {
    setShowLegWonModal(false);
    startNextLeg();
    setShow180(false);
    setTotalInput("");
    setDoubleCheckoutResult(null);
    setTotalEntryError(null);
  };

  const handleUndo = () => {
    const result = handleUndoThrow();

    if (result.success) {
      setShow180(false);
      setShowLegWonModal(false);
      if (result.wasAggregate) {
        setTotalEntryError(null);
      }
    }
  };

  const dartboardProps = {
    onScoreEntry: handleScoreEntry,
    disabled: !canThrowMoreDarts,
  };

  return (
    <div
      className={cn(
        "flex h-full flex-col",
        showEnhancedView ? "lg:mx-auto lg:max-w-6xl" : "lg:mx-auto lg:w-xl",
      )}
    >
      {/* 180 Celebration */}
      {show180 && settings.visualGimmicks && (
        <>
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="animate-bounce rounded-lg bg-black/70 px-8 py-4 text-4xl font-bold text-white">
              ONE HUNDRED AND EIGHTY!
            </div>
          </div>
        </>
      )}

      <ScoreDisplay
        players={players}
        activePlayerId={activePlayerId}
        currentLeg={currentLeg}
        dartsInVisit={dartsInVisit}
        currentVisitScore={currentScore}
        checkoutSuggestion={checkoutSuggestion}
        bust={lastThrowBust}
        matchStartTime={matchStartTime}
        visitStartTime={visitStartTime}
        matchPausedAt={matchPausedAt}
      />

      {showEnhancedView ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
            <div className="lg:w-1/2">{scoreEntry}</div>
            {!isLargeScreen && <Dartboard {...dartboardProps} />}
            {isLargeScreen && (
              <div className="w-1/2">
                <Dartboard {...dartboardProps} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <VisitActionButtons
              dartsInVisit={dartsInVisit}
              canThrowMoreDarts={canThrowMoreDarts}
              disableUndo={disableUndo}
              onUndo={handleUndo}
              onFinishVisit={endTurn}
            />
          </div>
          <Button
            variant={"destructive"}
            onClick={() => setShowConfirmDialog(true)}
          >
            Reset Match
          </Button>
        </div>
      ) : (
        <>
          {scoreEntry}
          <div className="mt-4">
            <VisitActionButtons
              dartsInVisit={dartsInVisit}
              canThrowMoreDarts={canThrowMoreDarts}
              disableUndo={disableUndo}
              onUndo={handleUndo}
              onFinishVisit={endTurn}
            />
          </div>
          <Button
            variant={"destructive"}
            className="mt-4"
            onClick={() => setShowConfirmDialog(true)}
          >
            Reset Game
          </Button>
        </>
      )}

      {players.length === 1 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">
            Live Stream
          </summary>
          <div className="mt-2">
            <LiveStreamControl />
          </div>
        </details>
      )}

      {/* Leg Won Modal */}
      <Dialog open={showLegWonModal} onOpenChange={setShowLegWonModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-center text-xl">Leg Won!</DialogTitle>
            <DialogDescription className="text-center">
              {players.find((p) => p.id === legWinner)?.name} has won the leg!
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            <div className="flex flex-col items-center space-y-2">
              <h3 className="text-lg font-medium">Current Score</h3>
              <div className="text-3xl font-bold">
                {players.map((player) => (
                  <div key={player.id} className="flex justify-between gap-8">
                    <span>{player.name}:</span>
                    <span>{player.legsWon} legs</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <DialogFooter className="sm:justify-center">
            <Button
              variant="outline"
              onClick={handleUndo}
              disabled={disableUndo}
            >
              <RotateCcw className="mr-2 h-4 w-4" /> Undo Checkout
            </Button>
            <Button onClick={handleLegComplete}>Next Leg</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        isOpen={showConfirmDialog}
        onClose={() => setShowConfirmDialog(false)}
        onConfirm={() => {
          if (!matchId) return;
          void discardPendingGame(matchId).then((discarded) => {
            if (discarded) resetGame();
          });
        }}
        title="Reset Match"
        description="Are you sure you want to reset the match? All progress will be lost."
      />
    </div>
  );
}
