import type {
  LiveStreamGameMetadata,
  LiveStreamGameSettings,
  ServerEvent,
} from "./live-stream-types";
import type { ScoreModifier } from "@darts-counter/shared";
import type { Player, VisitDart } from "./schemas";

const MULTIPLIER: Record<ScoreModifier, number> = {
  single: 1,
  double: 2,
  triple: 3,
};

export function visitHits(darts: { score: number; modifier: ScoreModifier }[]) {
  return darts.map((dart) => ({
    segment: dart.score / MULTIPLIER[dart.modifier],
    modifier: dart.modifier,
  }));
}

export function createLiveStreamGameMetadata(
  gameId: string,
  state: {
    settings: LiveStreamGameSettings;
    players: Player[];
    currentLeg: number;
    currentVisitDarts: VisitDart[];
    activePlayerId: number;
    gamePhase: LiveStreamGameMetadata["gamePhase"];
    legWinner: number | null;
    matchWinner: number | null;
  },
): LiveStreamGameMetadata {
  return {
    gameId,
    settings: state.settings,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      score: player.score,
      legsWon: player.legsWon,
      dartsThrown: player.dartsThrown,
      totalScore: player.totalScore,
    })),
    currentVisitHits: visitHits(state.currentVisitDarts),
    currentLeg: state.currentLeg,
    activePlayerId: state.activePlayerId,
    gamePhase: state.gamePhase,
    legWinner: state.legWinner,
    matchWinner: state.matchWinner,
  };
}

// Snapshots are authoritative: incremental events may arrive before or after
// a React-rendered snapshot, and must not be applied to it a second time.
export function snapshotFromServerEvent(
  event: ServerEvent,
): LiveStreamGameMetadata | null {
  if (event.type === "sync") return event.metadata;
  if (event.type === "broadcast" && event.event.type === "gameUpdate") {
    return event.event.metadata;
  }
  return null;
}
