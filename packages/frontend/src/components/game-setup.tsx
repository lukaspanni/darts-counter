import "client-only";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useGameStore } from "@/lib/store-provider";
import { usePendingGame } from "@/lib/hooks/use-pending-game";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch, Controller } from "react-hook-form";
import posthog from "posthog-js";
import { z } from "zod";
import { ArrowRight, RotateCcw } from "lucide-react";

const gameSetupSchema = z.object({
  startingScore: z.enum(["301", "501"]),
  outMode: z.enum(["single", "double"]),
  gameMode: z.enum(["bestOf", "firstTo"]),
  matchLegs: z.enum(["3", "5", "6", "7", "8", "9"]),
  player1: z.string().min(1, "Player 1 name is required"),
  player2: z.string().optional(),
  checkoutAssist: z.boolean(),
});

type GameSetupFormValues = z.infer<typeof gameSetupSchema>;

const startingScoreOptions = [
  { value: "501", label: "501" },
  { value: "301", label: "301" },
];

const outModeOptions = [
  { value: "single", label: "Single Out" },
  { value: "double", label: "Double Out" },
];

const gameModeOptions = [
  { value: "bestOf", label: "Best of" },
  { value: "firstTo", label: "First to" },
];

const legsOptions = [
  { value: "3", label: "3" },
  { value: "5", label: "5" },
  { value: "6", label: "6" },
  { value: "7", label: "7" },
  { value: "8", label: "8" },
  { value: "9", label: "9" },
];

export function GameSetup() {
  const { setGameSettings, setPlayers, setGamePhase, restorePendingGame } =
    useGameStore((state) => state);
  const {
    pendingGame,
    claimPendingGame,
    discardPendingGame,
    storageStatus,
    hasStoredGame,
  } = usePendingGame();

  const resumePendingGame = async (
    savedGame: NonNullable<typeof pendingGame>,
  ) => {
    if (!(await claimPendingGame(savedGame))) return;
    restorePendingGame(savedGame.snapshot);
  };

  const form = useForm<GameSetupFormValues>({
    resolver: zodResolver(gameSetupSchema),
    defaultValues: {
      startingScore: "501",
      outMode: "double",
      gameMode: "bestOf",
      matchLegs: "3",
      player1: "",
      player2: "",
      checkoutAssist: false,
    },
  });

  const gameMode = useWatch({ control: form.control, name: "gameMode" });
  const matchLegs = useWatch({ control: form.control, name: "matchLegs" });

  const getLegsDescription = () => {
    const legs = Number.parseInt(matchLegs || "3");
    if (gameMode === "firstTo") {
      return `First player to win ${legs} legs wins the match`;
    }
    const required = Math.ceil(legs / 2);
    return `Best of ${legs} legs — first to ${required} wins`;
  };

  const onSubmit = (data: GameSetupFormValues) => {
    if (storageStatus === "loading" || hasStoredGame) return;

    const playerCount = data.player2 && data.player2.trim() !== "" ? 2 : 1;
    const matchLegCount = Number.parseInt(data.matchLegs);

    posthog.capture("match_setup_completed", {
      history_event: "match_setup_completed",
      starting_score: Number.parseInt(data.startingScore),
      out_mode: data.outMode,
      game_mode: data.gameMode,
      legs_to_win: matchLegCount,
      checkout_assist: data.checkoutAssist,
      player_count: playerCount,
    });

    setGameSettings(
      data.gameMode === "firstTo"
        ? {
            startingScore: Number.parseInt(data.startingScore),
            outMode: data.outMode,
            gameMode: "firstTo",
            targetLegs: matchLegCount,
            checkoutAssist: data.checkoutAssist,
          }
        : {
            startingScore: Number.parseInt(data.startingScore),
            outMode: data.outMode,
            gameMode: "bestOf",
            totalLegs: matchLegCount,
            checkoutAssist: data.checkoutAssist,
          },
    );

    // Note: UI only supports 1-2 players (enforced by form schema)
    const players: { name: string }[] = [{ name: data.player1 }];

    if (data.player2 && data.player2.trim() !== "") {
      players.push({ name: data.player2 });
    }

    setPlayers(players);
    setGamePhase("preGame");
  };

  const hasPendingGame = pendingGame?.status === "pending";
  const player1Error = form.formState.errors.player1?.message;

  return (
    <div className="w-full lg:mx-auto lg:max-w-xl">
      {hasPendingGame && (
        <div className="border-primary/20 dark:border-primary/30 bg-primary/5 dark:bg-primary/10 mb-6 flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">You have an unfinished game</p>
            <p className="text-muted-foreground text-xs">
              Resume it, or discard it before starting a new match.
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() =>
                void discardPendingGame(pendingGame.snapshot.matchId)
              }
              className="text-muted-foreground"
            >
              Discard saved game
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void resumePendingGame(pendingGame)}
            >
              <RotateCcw className="size-3.5" />
              Resume
            </Button>
          </div>
        </div>
      )}

      {storageStatus === "unreadable" && (
        <div
          role="alert"
          className="border-destructive/30 bg-destructive/10 mb-6 flex items-center justify-between gap-4 rounded-lg border px-4 py-3"
        >
          <p className="text-sm">
            Saved game data can&apos;t be read. It has not been replaced or
            deleted.
          </p>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => void discardPendingGame()}
          >
            Discard unreadable data
          </Button>
        </div>
      )}

      {storageStatus === "loading" && (
        <p className="text-muted-foreground mb-4 text-sm" role="status">
          Checking for a saved game…
        </p>
      )}

      <form onSubmit={form.handleSubmit(onSubmit)}>
        <h2 className="mb-6 text-2xl font-bold tracking-tight">New Match</h2>

        {/* Game Rules */}
        <div className="space-y-5">
          <fieldset>
            <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wider uppercase">
              Starting Score
            </legend>
            <Controller
              control={form.control}
              name="startingScore"
              render={({ field }) => (
                <SegmentedControl
                  options={startingScoreOptions}
                  value={field.value}
                  onValueChange={field.onChange}
                />
              )}
            />
          </fieldset>

          <fieldset>
            <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wider uppercase">
              Out Mode
            </legend>
            <Controller
              control={form.control}
              name="outMode"
              render={({ field }) => (
                <SegmentedControl
                  options={outModeOptions}
                  value={field.value}
                  onValueChange={field.onChange}
                />
              )}
            />
          </fieldset>

          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            <fieldset>
              <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wider uppercase">
                Match Format
              </legend>
              <Controller
                control={form.control}
                name="gameMode"
                render={({ field }) => (
                  <SegmentedControl
                    options={gameModeOptions}
                    value={field.value}
                    onValueChange={field.onChange}
                  />
                )}
              />
            </fieldset>

            <fieldset>
              <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wider uppercase">
                Legs
              </legend>
              <Controller
                control={form.control}
                name="matchLegs"
                render={({ field }) => (
                  <SegmentedControl
                    options={legsOptions}
                    value={field.value}
                    onValueChange={field.onChange}
                  />
                )}
              />
            </fieldset>
          </div>

          <p className="text-muted-foreground text-xs">
            {getLegsDescription()}
          </p>
        </div>

        {/* Divider */}
        <div className="border-border my-6 border-t" />

        {/* Players */}
        <fieldset className="space-y-5">
          <legend className="text-muted-foreground text-xs font-medium tracking-wider uppercase">
            Players
          </legend>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="player1"
                className="mb-1.5 block text-sm font-medium"
              >
                Player 1
              </label>
              <Input
                id="player1"
                placeholder="Name"
                aria-invalid={!!player1Error}
                aria-describedby={player1Error ? "player1-error" : undefined}
                {...form.register("player1")}
              />
              {player1Error && (
                <p id="player1-error" className="text-destructive mt-1 text-xs">
                  {player1Error}
                </p>
              )}
            </div>
            <div>
              <label
                htmlFor="player2"
                className="text-muted-foreground mb-1.5 block text-sm font-medium"
              >
                Player 2<span className="ml-1 font-normal">(optional)</span>
              </label>
              <Input
                id="player2"
                placeholder="Leave empty for solo"
                {...form.register("player2")}
              />
            </div>
          </div>
        </fieldset>

        {/* Divider */}
        <div className="border-border my-6 border-t" />

        {/* Footer: checkout assist + submit */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Controller
            control={form.control}
            name="checkoutAssist"
            render={({ field }) => (
              <label className="flex cursor-pointer items-center gap-2.5">
                <Switch
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
                <span className="text-sm font-medium select-none">
                  Checkout assist
                </span>
              </label>
            )}
          />

          <Button
            type="submit"
            size="lg"
            disabled={storageStatus === "loading" || hasStoredGame}
          >
            Continue
            <ArrowRight className="size-4" />
          </Button>
        </div>
      </form>
    </div>
  );
}
