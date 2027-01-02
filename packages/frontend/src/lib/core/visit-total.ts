import type { OutMode } from "../schemas";

const LEGAL_DART_SCORES = new Set([
  0,
  ...Array.from({ length: 20 }, (_, index) => index + 1),
  ...Array.from({ length: 20 }, (_, index) => (index + 1) * 2),
  ...Array.from({ length: 20 }, (_, index) => (index + 1) * 3),
  25,
  50,
]);
const LEGAL_DARTS = [
  { score: 0, isDouble: false },
  ...Array.from({ length: 20 }, (_, index) => ({
    score: index + 1,
    isDouble: false,
  })),
  ...Array.from({ length: 20 }, (_, index) => ({
    score: (index + 1) * 2,
    isDouble: true,
  })),
  ...Array.from({ length: 20 }, (_, index) => ({
    score: (index + 1) * 3,
    isDouble: false,
  })),
  { score: 25, isDouble: false },
  { score: 50, isDouble: true },
];

const reachableTotalsByDartCount = new Map<number, Set<number>>();

function getReachableTotals(dartCount: number): Set<number> {
  const cached = reachableTotalsByDartCount.get(dartCount);
  if (cached) return cached;

  let totals = new Set([0]);
  for (let dart = 0; dart < dartCount; dart += 1) {
    const nextTotals = new Set<number>();
    for (const subtotal of totals) {
      for (const score of LEGAL_DART_SCORES) {
        nextTotals.add(subtotal + score);
      }
    }
    totals = nextTotals;
  }

  reachableTotalsByDartCount.set(dartCount, totals);
  return totals;
}

export function isPossibleVisitTotal(
  total: number,
  dartCount: number,
): boolean {
  if (
    !Number.isInteger(total) ||
    !Number.isInteger(dartCount) ||
    dartCount < 1 ||
    dartCount > 3 ||
    total < 0 ||
    total > dartCount * 60
  ) {
    return false;
  }

  return getReachableTotals(dartCount).has(total);
}

function findVisitOutcome(
  playerScore: number,
  total: number,
  dartCount: number,
  outMode: OutMode,
  finishedOnDouble: boolean,
): VisitTotalOutcome | null {
  function search(
    remainingScore: number,
    dartsLeft: number,
    scoredSoFar: number,
  ): VisitTotalOutcome | null {
    for (const dart of LEGAL_DARTS) {
      const nextTotal = scoredSoFar + dart.score;
      if (nextTotal > total) continue;

      const newScore = remainingScore - dart.score;
      const isBust =
        newScore < 0 ||
        (outMode === "double" && newScore === 1) ||
        (newScore === 0 && outMode === "double" && !dart.isDouble);
      const isLegWin =
        newScore === 0 && !isBust && (outMode === "single" || dart.isDouble);
      const isTerminal = isBust || isLegWin;

      if (isTerminal) {
        if (dartsLeft !== 1 || nextTotal !== total) continue;
        if (finishedOnDouble && !isLegWin) continue;
        if (outMode === "double" && !finishedOnDouble && isLegWin) continue;
        return {
          newScore: isBust ? playerScore : 0,
          validatedScore: isBust ? 0 : total,
          isBust,
          isLegWin,
        };
      }

      if (dartsLeft === 1) {
        if (nextTotal !== total || finishedOnDouble) continue;
        return {
          newScore,
          validatedScore: total,
          isBust: false,
          isLegWin: false,
        };
      }

      const laterOutcome = search(newScore, dartsLeft - 1, nextTotal);
      if (laterOutcome) return laterOutcome;
    }
    return null;
  }

  return search(playerScore, dartCount, 0);
}

export type VisitTotalOutcome = {
  newScore: number;
  validatedScore: number;
  isBust: boolean;
  isLegWin: boolean;
};

export type VisitTotalValidation =
  | { valid: true; outcome: VisitTotalOutcome }
  | {
      valid: false;
      reason:
        | "invalid-total"
        | "invalid-dart-count"
        | "unreachable-total"
        | "invalid-checkout-confirmation";
    };

export function validateVisitTotal(
  playerScore: number,
  total: number,
  dartCount: number,
  outMode: OutMode,
  finishedOnDouble = false,
): VisitTotalValidation {
  if (!Number.isInteger(dartCount) || dartCount < 1 || dartCount > 3) {
    return { valid: false, reason: "invalid-dart-count" };
  }
  if (!Number.isInteger(total) || total < 0 || total > 180) {
    return { valid: false, reason: "invalid-total" };
  }
  if (!isPossibleVisitTotal(total, dartCount)) {
    return { valid: false, reason: "unreachable-total" };
  }

  const isExactCheckout = total === playerScore;
  if (finishedOnDouble && (outMode !== "double" || !isExactCheckout)) {
    return { valid: false, reason: "invalid-checkout-confirmation" };
  }
  const outcome = findVisitOutcome(
    playerScore,
    total,
    dartCount,
    outMode,
    finishedOnDouble,
  );
  if (!outcome) {
    return {
      valid: false,
      reason:
        outMode === "double" && isExactCheckout
          ? "invalid-checkout-confirmation"
          : "unreachable-total",
    };
  }

  return {
    valid: true,
    outcome,
  };
}
