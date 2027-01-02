import { expect, test } from "vitest";
import { liveStreamGameMetadataSchema } from "@darts-counter/shared";
import { calculateThreeDartAverage } from "../src/lib/live-stream-utils";
import { visitHits } from "../src/lib/live-stream-snapshot";

test("aggregate live snapshots show count without fabricating board hits", () => {
  const metadata = {
    gameId: "12345678-1234-4123-8123-123456789abc",
    settings: {
      gameMode: "firstTo",
      targetLegs: 2,
      startingScore: 501,
      outMode: "double",
      checkoutAssist: false,
    },
    players: [
      {
        id: 1,
        name: "Player",
        score: 401,
        legsWon: 0,
        dartsThrown: 2,
        totalScore: 100,
      },
    ],
    currentVisitHits: visitHits([]),
    currentVisit: {
      entryMode: "aggregate",
      dartCount: 2,
      score: 100,
      enteredScore: 100,
      isBust: false,
    },
    currentLeg: 1,
    activePlayerId: 1,
    gamePhase: "playing",
    legWinner: null,
    matchWinner: null,
  };

  const parsedMetadata = liveStreamGameMetadataSchema.parse(metadata);
  expect(parsedMetadata).toMatchObject({
    currentVisitHits: [],
    currentVisit: {
      entryMode: "aggregate",
      dartCount: 2,
      score: 100,
      enteredScore: 100,
      isBust: false,
    },
  });
  const player = parsedMetadata.players[0]!;
  expect(calculateThreeDartAverage(player.totalScore, player.dartsThrown)).toBe(
    "150.00",
  );
});
