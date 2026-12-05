import { describe, expect, it } from "vitest";
import type { DiscreteState } from "../types";
import { isUnsafeJump, safetyDecision } from "./safety";

const stable: DiscreteState = {
  headroom: 2, delivery: 3, rtt: 0, loss: 0, jitter: 0, freeze: 0, currentA: 2, currentB: 2, switchAge: 2,
  aggregateHeadroom: 2,
};

describe("isUnsafeJump", () => {
  it("never flags a jump outside a freeze", () => {
    expect(isUnsafeJump([0], [4], false)).toBe(false);
    expect(isUnsafeJump([4, 4], [0, 0], false)).toBe(false);
  });

  it("flags moves of more than two levels in either direction during a freeze", () => {
    expect(isUnsafeJump([0], [3], true)).toBe(true);
    expect(isUnsafeJump([4], [1], true)).toBe(true);
    expect(isUnsafeJump([2], [4], true)).toBe(false);
    expect(isUnsafeJump([4], [2], true)).toBe(false);
  });

  it("flags the decision when any one viewer jumps too far", () => {
    expect(isUnsafeJump([2, 0], [2, 3], true)).toBe(true);
  });

  it("treats a viewer with no previous level as unchanged", () => {
    expect(isUnsafeJump([2], [2, 4], true)).toBe(false);
  });
});

describe("safetyDecision", () => {
  it("steps down during a freeze, further in stall-avoidant mode", () => {
    const state = { ...stable, freeze: 1, currentA: 3 };
    expect(safetyDecision(state, 1, "balanced")).toEqual({ levels: [2], qValue: 0, fallback: true });
    expect(safetyDecision(state, 1, "stall-avoidant").levels).toEqual([1]);
  });

  it("steps down for low headroom, low delivery, or high loss without a freeze", () => {
    for (const patch of [{ headroom: 0 }, { delivery: 0 }, { loss: 3 }]) {
      expect(safetyDecision({ ...stable, ...patch }, 1).levels).toEqual([1]);
    }
  });

  it("probes upward after a stable interval", () => {
    expect(safetyDecision(stable, 2).levels).toEqual([3, 3]);
    expect(safetyDecision({ ...stable, switchAge: 1 }, 1, "balanced").levels).toEqual([2]);
    expect(safetyDecision({ ...stable, switchAge: 1 }, 1, "quality").levels).toEqual([3]);
    expect(safetyDecision(stable, 1, "stall-avoidant").levels).toEqual([2]);
  });

  it("moves each viewer from its own current level", () => {
    const state = { ...stable, currentA: 3, currentB: 1 };
    expect(safetyDecision(state, 2).levels).toEqual([4, 2]);
    expect(safetyDecision({ ...state, freeze: 1 }, 2).levels).toEqual([2, 0]);
  });

  it("keeps each viewer within the ladder independently", () => {
    expect(safetyDecision({ ...stable, freeze: 1, currentA: 4, currentB: 0 }, 2).levels).toEqual([3, 0]);
    expect(safetyDecision({ ...stable, currentA: 0, currentB: 4 }, 2).levels).toEqual([1, 4]);
  });

  it("keeps the level within the ladder", () => {
    expect(safetyDecision({ ...stable, freeze: 1, currentA: 0 }, 1, "stall-avoidant").levels).toEqual([0]);
    expect(safetyDecision({ ...stable, headroom: 4, currentA: 4 }, 1, "quality").levels).toEqual([4]);
  });
});
