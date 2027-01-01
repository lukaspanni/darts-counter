import type { LiveStreamGameMetadata, ServerEvent } from "./live-stream-types";
import type { ScoreModifier } from "@darts-counter/shared";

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
