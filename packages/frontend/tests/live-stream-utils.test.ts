import { describe, expect, it } from "vitest";
import { calculateThreeDartAverage } from "../src/lib/live-stream-utils";

describe("calculateThreeDartAverage", () => {
  it("normalizes a partial visit to a three-dart average", () => {
    expect(calculateThreeDartAverage(60, 1)).toBe("180.00");
    expect(calculateThreeDartAverage(80, 2)).toBe("120.00");
  });

  it("returns zero before any darts are thrown", () => {
    expect(calculateThreeDartAverage(0, 0)).toBe("0.00");
  });
});
