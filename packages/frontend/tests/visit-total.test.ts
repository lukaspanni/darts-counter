import { describe, expect, test } from "vitest";
import {
  isPossibleVisitTotal,
  validateVisitTotal,
} from "../src/lib/core/visit-total";

describe("aggregate visit total validation", () => {
  test("accepts only totals reachable with the selected dart count", () => {
    expect(isPossibleVisitTotal(0, 1)).toBe(true);
    expect(isPossibleVisitTotal(25, 1)).toBe(true);
    expect(isPossibleVisitTotal(60, 1)).toBe(true);
    expect(isPossibleVisitTotal(23, 1)).toBe(false);
    expect(isPossibleVisitTotal(100, 2)).toBe(true);
    expect(isPossibleVisitTotal(180, 3)).toBe(true);
    expect(isPossibleVisitTotal(181, 3)).toBe(false);
    expect(isPossibleVisitTotal(179, 3)).toBe(false);
  });

  test("rejects invalid totals and dart counts", () => {
    expect(validateVisitTotal(501, 20.5, 1, "single")).toMatchObject({
      valid: false,
      reason: "invalid-total",
    });
    expect(validateVisitTotal(501, 20, 0, "single")).toMatchObject({
      valid: false,
      reason: "invalid-dart-count",
    });
    expect(validateVisitTotal(501, 23, 1, "single")).toMatchObject({
      valid: false,
      reason: "unreachable-total",
    });
  });

  test("applies normal scoring and busts totals above the remaining score", () => {
    expect(validateVisitTotal(501, 100, 2, "single")).toMatchObject({
      valid: true,
      outcome: {
        newScore: 401,
        validatedScore: 100,
        isBust: false,
        isLegWin: false,
      },
    });
    expect(validateVisitTotal(50, 60, 1, "single")).toMatchObject({
      valid: true,
      outcome: {
        newScore: 50,
        validatedScore: 0,
        isBust: true,
        isLegWin: false,
      },
    });
  });

  test("requires explicit double-out success and preserves bust behavior", () => {
    expect(validateVisitTotal(40, 40, 1, "double")).toMatchObject({
      valid: false,
      reason: "invalid-checkout-confirmation",
    });
    expect(validateVisitTotal(40, 40, 2, "double")).toMatchObject({
      valid: true,
      outcome: { newScore: 40, validatedScore: 0, isBust: true },
    });
    expect(validateVisitTotal(40, 40, 1, "double", true)).toMatchObject({
      valid: true,
      outcome: {
        newScore: 0,
        validatedScore: 40,
        isBust: false,
        isLegWin: true,
      },
    });
    expect(validateVisitTotal(41, 40, 1, "double", true)).toMatchObject({
      valid: false,
      reason: "invalid-checkout-confirmation",
    });
    expect(validateVisitTotal(25, 25, 1, "double", true)).toMatchObject({
      valid: false,
      reason: "invalid-checkout-confirmation",
    });
    expect(validateVisitTotal(50, 50, 1, "double", true)).toMatchObject({
      valid: true,
      outcome: { isLegWin: true },
    });
    expect(validateVisitTotal(21, 20, 1, "double")).toMatchObject({
      valid: true,
      outcome: { newScore: 21, validatedScore: 0, isBust: true },
    });
    expect(validateVisitTotal(2, 61, 2, "double")).toMatchObject({
      valid: false,
      reason: "unreachable-total",
    });
  });

  test("single-out finishes on an exact aggregate total without a dart guess", () => {
    expect(validateVisitTotal(25, 25, 1, "single")).toMatchObject({
      valid: true,
      outcome: { newScore: 0, validatedScore: 25, isLegWin: true },
    });
  });
});
