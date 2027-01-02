import { z } from "zod";
import {
  gameTypeSchema as sharedGameTypeSchema,
  outModeSchema,
  scoreModifierSchema,
} from "@darts-counter/shared";

export const playerSchema = z.object({
  id: z.number(),
  name: z.string(),
  score: z.number(),
  legsWon: z.number(),
  dartsThrown: z.number(),
  totalScore: z.number(),
  // Each inner array holds all dart scores for a leg, not a visit.
  // Aggregate visits add no fabricated darts; a leg can exceed three darts.
  scoreHistory: z.array(z.array(z.number())),
});

export type Player = z.infer<typeof playerSchema>;

export const gameTypeSchema = sharedGameTypeSchema;
export type GameType = z.infer<typeof gameTypeSchema>;

const gameSettingsBaseSchema = z.object({
  startingScore: z.number(),
  outMode: outModeSchema,
  checkoutAssist: z.boolean().default(false),
});

const firstToGameSettingsSchema = gameSettingsBaseSchema.extend({
  gameMode: z.literal("firstTo"),
  targetLegs: z.number(),
});

const bestOfGameSettingsSchema = gameSettingsBaseSchema.extend({
  gameMode: z.literal("bestOf"),
  totalLegs: z.number(),
});

export const gameSettingsSchema = z.discriminatedUnion("gameMode", [
  firstToGameSettingsSchema,
  bestOfGameSettingsSchema,
]);

export type GameSettings = z.infer<typeof gameSettingsSchema>;

export function getConfiguredLegCount(settings: GameSettings): number {
  return settings.gameMode === "firstTo"
    ? settings.targetLegs
    : settings.totalLegs;
}

export function getRequiredLegsToWin(settings: GameSettings): number {
  return settings.gameMode === "firstTo"
    ? settings.targetLegs
    : Math.ceil(settings.totalLegs / 2);
}

export function getGameModeLabel(settings: GameSettings): string {
  return settings.gameMode === "firstTo" ? "First to" : "Best of";
}

export const gameHistoryPlayerSchema = z.object({
  id: z.number(),
  name: z.string(),
  legsWon: z.number(),
});

export const visitDartSchema = z.object({
  score: z.number(),
  modifier: scoreModifierSchema,
  validatedScore: z.number(),
  isBust: z.boolean(),
  isCheckoutAttempt: z.boolean(),
  isCheckoutSuccess: z.boolean(),
  isDoubleAttempt: z.boolean(),
  isMissedDouble: z.boolean(),
});

export const visitHistorySchema = z
  .object({
    playerId: z.number(),
    playerName: z.string(),
    legNumber: z.number(),
    darts: z.array(visitDartSchema).max(3),
    // Aggregate visits deliberately keep no fabricated dart-level records.
    entryMode: z.enum(["darts", "aggregate"]).optional(),
    dartCount: z.number().int().min(1).max(3).optional(),
    aggregateScore: z.number().int().min(0).max(180).optional(),
    isBust: z.boolean().optional(),
    totalScore: z.number(),
    startedScore: z.number(),
    endedScore: z.number(),
    timestamp: z.string(),
    visitDurationMs: z.number().optional(),
  })
  .superRefine((visit, context) => {
    if (visit.entryMode !== "aggregate") return;
    if (visit.darts.length !== 0) {
      context.addIssue({
        code: "custom",
        path: ["darts"],
        message: "Aggregate visits cannot contain fabricated dart entries",
      });
    }
    if (visit.dartCount === undefined) {
      context.addIssue({
        code: "custom",
        path: ["dartCount"],
        message: "Aggregate visits require an explicit dart count",
      });
    }
    if (visit.aggregateScore === undefined) {
      context.addIssue({
        code: "custom",
        path: ["aggregateScore"],
        message: "Aggregate visits require the entered total",
      });
    }
    if (visit.isBust === undefined) {
      context.addIssue({
        code: "custom",
        path: ["isBust"],
        message: "Aggregate visits require a bust result",
      });
    }
    if (
      (visit.isBust && visit.totalScore !== 0) ||
      (visit.isBust === false && visit.totalScore !== visit.aggregateScore)
    ) {
      context.addIssue({
        code: "custom",
        path: ["totalScore"],
        message: "Aggregate visit result does not match its bust state",
      });
    }
  });

export const legHistorySchema = z.object({
  legNumber: z.number(),
  winnerPlayerId: z.number().nullable(),
  visits: z.array(visitHistorySchema),
});

export const pendingGameSnapshotSchema = z.object({
  matchId: z.string(),
  date: z.string(),
  players: z.array(playerSchema),
  activePlayerId: z.number(),
  gameSettings: gameSettingsSchema,
  currentLeg: z.number(),
  legWinner: z.number().nullable().optional(),
  currentVisitScores: z.array(z.number()),
  currentVisitDarts: z.array(visitDartSchema),
  currentVisitAggregate: z
    .object({
      enteredScore: z.number().int().min(0).max(180),
      dartCount: z.number().int().min(1).max(3),
      validatedScore: z.number().int().min(0).max(180),
      isBust: z.boolean(),
    })
    .nullable()
    .optional(),
  historyLegs: z.array(legHistorySchema),
  matchStartTime: z.number().nullable().optional(),
  visitStartTime: z.number().nullable().optional(),
  matchPausedAt: z.number().nullable().optional(),
});

export const pendingGameSchema = z.object({
  status: z.literal("pending"),
  snapshot: pendingGameSnapshotSchema,
  revision: z.number().int().nonnegative().default(0),
  epoch: z.string().nullable().default(null),
});

export const pendingGameTombstoneSchema = z.object({
  status: z.literal("empty"),
  revision: z.number().int().nonnegative(),
  epoch: z.string(),
});

export const pendingGameRecordSchema = z.discriminatedUnion("status", [
  pendingGameSchema,
  pendingGameTombstoneSchema,
]);

export const pendingGameRecoverySchema = z.object({
  status: z.literal("recovery"),
  id: z.string(),
  createdAt: z.string(),
  expectedRevision: z.number().int().nonnegative(),
  expectedEpoch: z.string().nullable(),
  snapshot: pendingGameSnapshotSchema,
});

export const gameHistorySchema = z.array(
  z.object({
    id: z.uuid(),
    date: z.string(),
    players: z.array(gameHistoryPlayerSchema),
    winner: z.string(),
    gameMode: z.string(),
    legsPlayed: z.number(),
    settings: gameSettingsSchema,
    legs: z.array(legHistorySchema),
    totalDurationMs: z.number().optional(),
  }),
);

export type GameHistory = z.infer<typeof gameHistorySchema>[number];
export type VisitDart = z.infer<typeof visitDartSchema>;
export type VisitHistory = z.infer<typeof visitHistorySchema>;
export type CurrentVisitAggregate = NonNullable<
  PendingGameSnapshot["currentVisitAggregate"]
>;
export type LegHistory = z.infer<typeof legHistorySchema>;
export type PendingGame = z.infer<typeof pendingGameSchema>;
export type PendingGameRecord = z.infer<typeof pendingGameRecordSchema>;
export type PendingGameRecovery = z.infer<typeof pendingGameRecoverySchema>;
export type PendingGameSnapshot = z.infer<typeof pendingGameSnapshotSchema>;
export const uiSettingsSchema = z.object({
  enhancedView: z.boolean(),
  visualGimmicks: z.boolean().default(false),
});

export type UiSettings = z.infer<typeof uiSettingsSchema>;
export type Dart = string;
export type Checkout = Dart[];
export type { ScoreModifier, OutMode } from "@darts-counter/shared";

export const practiceSessionSchema = z.object({
  id: z.string().uuid(),
  date: z.string(),
  playerName: z.string(),
  mode: z.enum(["aroundTheClock", "checkoutPractice", "cricket"]),
  durationMs: z.number(),
  dartsThrown: z.number(),
  result: z.record(z.string(), z.unknown()),
});

export const practiceHistorySchema = z.array(practiceSessionSchema);
export type PracticeSession = z.infer<typeof practiceSessionSchema>;
export type PracticeHistory = z.infer<typeof practiceHistorySchema>;
